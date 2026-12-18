#!/usr/bin/env node
/**
 * Persist a Ko-fi payment event into `sponsorkit/kofi-events.json`.
 *
 * Two entry points feed this script:
 * - `repository_dispatch` (event_type: kofi) from `infra/kofi-relay/worker.js`,
 *   which already validated the Ko-fi token and normalised the payload;
 * - an optional manual `workflow_dispatch` input carrying a raw Ko-fi payload,
 *   which is validated here against `KOFI_VERIFICATION_TOKEN` and hashed with
 *   `HMAC-SHA256(SPONSOR_KEY_PEPPER, ...)`.
 *
 * Migration note (unsalted SHA-256 → HMAC-SHA256):
 *   Previously `sponsorKey` used unsalted `SHA-256("private:email:" + email)`,
 *   which could be reversed by dictionary lookup in a public repository.
 *   `sponsorkit/kofi-events.json` contained zero events at migration time, so
 *   no historical key migration was needed. Configure `SPONSOR_KEY_PEPPER`
 *   with the same random secret in both Cloudflare Worker secrets and GitHub
 *   Actions repository secrets.
 *
 * Events are de-duplicated by `message_id`, so retries are safe.
 *
 * Zero dependencies; executed by Node's native TypeScript strip in CI.
 *
 * Usage:
 *   KOFI_EVENT='...' [KOFI_VERIFICATION_TOKEN='...' SPONSOR_KEY_PEPPER='...'] node scripts/kofi-append.ts
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { mkdir } from 'node:fs/promises';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export interface StoredKofiEvent {
  messageId: string;
  sponsorKey: string;
  timestamp: string;
  type: string;
  isPublic: boolean;
  fromName: string;
  amount: number;
  currency: string;
  isSubscriptionPayment: boolean;
  isFirstSubscriptionPayment: boolean;
  tierName?: string;
  transactionId?: string;
}

export interface KofiEventStore {
  version: 1;
  events: StoredKofiEvent[];
}

interface KofiWebhookPayload {
  verification_token?: unknown;
  message_id?: unknown;
  timestamp?: unknown;
  type?: unknown;
  is_public?: unknown;
  from_name?: unknown;
  amount?: unknown;
  currency?: unknown;
  is_subscription_payment?: unknown;
  is_first_subscription_payment?: unknown;
  tier_name?: unknown;
  kofi_transaction_id?: unknown;
  email?: unknown;
}

const DEFAULT_DATA_FILE = new URL('../sponsorkit/kofi-events.json', import.meta.url);

export function isStoredKofiEvent(value: unknown): value is StoredKofiEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Record<string, unknown>;
  return (
    typeof event.messageId === 'string' &&
    typeof event.sponsorKey === 'string' &&
    typeof event.timestamp === 'string' &&
    Number.isFinite(Date.parse(event.timestamp)) &&
    typeof event.type === 'string' &&
    typeof event.isPublic === 'boolean' &&
    typeof event.fromName === 'string' &&
    typeof event.amount === 'number' &&
    typeof event.currency === 'string' &&
    typeof event.isSubscriptionPayment === 'boolean' &&
    typeof event.isFirstSubscriptionPayment === 'boolean'
  );
}

export async function readStore(
  dataFile: URL | string = DEFAULT_DATA_FILE,
): Promise<KofiEventStore> {
  try {
    const parsed = JSON.parse(await readFile(dataFile, 'utf8')) as Partial<KofiEventStore>;
    if (parsed.version !== 1 || !Array.isArray(parsed.events)) {
      throw new Error('sponsorkit/kofi-events.json has an unexpected shape');
    }
    return { version: 1, events: parsed.events as StoredKofiEvent[] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, events: [] };
    }
    throw error;
  }
}

function tryJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/**
 * Accept the shapes a bridge may forward: a normalised event, the raw Ko-fi
 * object, a `{ data }` form body (object or JSON string), or a form-urlencoded
 * string.
 */
function unwrap(payload: unknown): unknown {
  if (typeof payload === 'string') {
    const asJson = tryJson(payload);
    if (asJson !== undefined) return unwrap(asJson);
    const data = new URLSearchParams(payload).get('data');
    return data ? (tryJson(data) ?? null) : null;
  }
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    if (typeof record.data === 'string') return tryJson(record.data) ?? null;
    if (typeof record.raw === 'string') return tryJson(record.raw) ?? null;
    return record;
  }
  return null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function toBoolean(value: unknown): boolean {
  return value === true || value === 'true';
}

function parseAmount(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  const parsed = Number.parseFloat(text(value) || '0');
  return Number.isFinite(parsed) ? parsed : 0;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hmacSha256Hex(pepper: string, value: string): string {
  return createHmac('sha256', pepper).update(value).digest('hex');
}

function tokensEqual(actual: string, expected: string): boolean {
  return timingSafeEqual(
    Buffer.from(sha256Hex(actual), 'utf8'),
    Buffer.from(sha256Hex(expected), 'utf8'),
  );
}

function normalise(raw: KofiWebhookPayload, sponsorKeyPepper: string): StoredKofiEvent {
  const type = text(raw.type) || 'Tip';
  const isPublic = toBoolean(raw.is_public);
  const messageId = text(raw.message_id);
  const email = text(raw.email).toLowerCase();
  const identity = email ? `email:${email}` : `event:${messageId}`;
  return {
    messageId,
    sponsorKey: hmacSha256Hex(sponsorKeyPepper, `${isPublic ? 'public' : 'private'}:${identity}`),
    timestamp: new Date(text(raw.timestamp)).toISOString(),
    type,
    isPublic,
    fromName: isPublic ? text(raw.from_name) || 'Anonymous' : 'Private Sponsor',
    amount: parseAmount(raw.amount),
    currency: text(raw.currency).toUpperCase() || 'USD',
    isSubscriptionPayment: toBoolean(raw.is_subscription_payment) || type === 'Subscription',
    isFirstSubscriptionPayment: toBoolean(raw.is_first_subscription_payment),
    tierName: text(raw.tier_name) || undefined,
    transactionId: text(raw.kofi_transaction_id) || undefined,
  };
}

export async function appendEvent(
  rawEnv: string | undefined,
  verificationToken: string | undefined,
  dataFile: URL | string = DEFAULT_DATA_FILE,
  sponsorKeyPepper: string | undefined = process.env.SPONSOR_KEY_PEPPER,
): Promise<void> {
  if (!rawEnv || !rawEnv.trim()) {
    console.log('[kofi] no event payload; skipping');
    return;
  }

  const payload = unwrap(rawEnv);
  if (!payload || typeof payload !== 'object') {
    throw new Error('Ko-fi event payload could not be parsed as JSON or form data');
  }

  let event: StoredKofiEvent;
  if (isStoredKofiEvent(payload)) {
    // Already normalised and token-checked by the Worker relay.
    event = payload;
  } else {
    const record = payload as KofiWebhookPayload;
    const expectedToken = verificationToken?.trim();
    if (!expectedToken) {
      throw new Error('KOFI_VERIFICATION_TOKEN is required to verify raw Ko-fi payloads');
    }
    const pepper = sponsorKeyPepper?.trim();
    if (!pepper) {
      throw new Error('SPONSOR_KEY_PEPPER is required to hash raw Ko-fi sponsor keys');
    }
    const actualToken = text(record.verification_token);
    if (!actualToken || !tokensEqual(actualToken, expectedToken)) {
      throw new Error('Ko-fi verification token mismatch');
    }
    if (!text(record.message_id) || !Number.isFinite(Date.parse(text(record.timestamp)))) {
      throw new Error('Ko-fi payload is missing message_id or has an invalid timestamp');
    }
    event = normalise(record, pepper);
    if (!isStoredKofiEvent(event)) throw new Error('Ko-fi payload could not be normalised');
  }

  const store = await readStore(dataFile);
  if (store.events.some((item) => item.messageId === event.messageId)) {
    console.log(`[kofi] duplicate event ${event.messageId}; skipping`);
    return;
  }

  store.events.push(event);
  store.events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  if (typeof dataFile === 'string') {
    await mkdir(dirname(dataFile), { recursive: true });
  }
  await writeFile(dataFile, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  console.log(`[kofi] stored event ${event.messageId}`);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  appendEvent(
    process.env.KOFI_EVENT,
    process.env.KOFI_VERIFICATION_TOKEN,
    DEFAULT_DATA_FILE,
    process.env.SPONSOR_KEY_PEPPER,
  ).catch((error: unknown) => {
    console.error(`[kofi] failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
