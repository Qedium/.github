#!/usr/bin/env node
/**
 * Append a Ko-fi event forwarded by the webhook relay.
 *
 * The relay in `infra/kofi-relay/worker.js` validates the Ko-fi webhook and
 * fires a GitHub `repository_dispatch` (event_type: kofi) carrying the already
 * normalised event in `client_payload.event`. This script persists it into
 * `sponsorkit/kofi-events.json`, the file SponsorKit's Ko-fi provider reads.
 *
 * Zero dependencies; executed by Node's native TypeScript strip in CI.
 *
 * Usage:
 *   KOFI_EVENT='{"messageId":"...", ...}' node scripts/kofi-append.ts
 */

import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';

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

const DATA_FILE = new URL('../sponsorkit/kofi-events.json', import.meta.url);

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

export async function readStore(): Promise<KofiEventStore> {
  try {
    const parsed = JSON.parse(await readFile(DATA_FILE, 'utf8')) as Partial<KofiEventStore>;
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

export async function appendEvent(raw: string | undefined): Promise<void> {
  if (!raw) {
    console.log('[kofi] KOFI_EVENT is empty; skipping');
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('KOFI_EVENT is not valid JSON');
  }
  if (parsed == null) {
    console.log('[kofi] KOFI_EVENT is null; skipping');
    return;
  }
  if (!isStoredKofiEvent(parsed)) {
    throw new Error('KOFI_EVENT does not match the stored Ko-fi event shape');
  }

  const store = await readStore();
  if (store.events.some((event) => event.messageId === parsed.messageId)) {
    console.log(`[kofi] duplicate event ${parsed.messageId}; skipping`);
    return;
  }

  store.events.push(parsed);
  store.events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  await writeFile(DATA_FILE, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  console.log(`[kofi] stored event ${parsed.messageId}`);
}

appendEvent(process.env.KOFI_EVENT).catch((error: unknown) => {
  console.error(`[kofi] failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
