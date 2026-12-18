import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendEvent, readStore, type StoredKofiEvent } from './kofi-append.ts';
import worker from '../infra/kofi-relay/worker.js';

const TEST_PEPPER = 'test-pepper-do-not-use-in-prod';
const tempDirs: string[] = [];

async function makeTempStore(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'qedium-kofi-'));
  tempDirs.push(dir);
  return join(dir, 'kofi-events.json');
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('kofi-append', () => {
  it('stores normalised worker events, deduplicates by messageId, and sorts chronologically', async () => {
    const storePath = await makeTempStore();
    const newer: StoredKofiEvent = {
      messageId: 'msg-2',
      sponsorKey: 'key-2',
      timestamp: '2026-12-01T12:00:00.000Z',
      type: 'Donation',
      isPublic: true,
      fromName: 'Bob',
      amount: 10,
      currency: 'USD',
      isSubscriptionPayment: false,
      isFirstSubscriptionPayment: false,
    };
    const older: StoredKofiEvent = {
      ...newer,
      messageId: 'msg-1',
      sponsorKey: 'key-1',
      timestamp: '2026-11-30T12:00:00.000Z',
      fromName: 'Alice',
      amount: 5,
    };

    await appendEvent(JSON.stringify(newer), undefined, storePath);
    await appendEvent(JSON.stringify(older), undefined, storePath);
    await appendEvent(JSON.stringify(newer), undefined, storePath);

    const store = await readStore(storePath);
    expect(store.events.map((e) => e.messageId)).toEqual(['msg-1', 'msg-2']);
  });

  it('parses form-urlencoded raw Ko-fi payloads and hashes sponsorKey with HMAC-SHA256', async () => {
    const storePath = await makeTempStore();
    const rawPayload = {
      verification_token: 'secret-tok',
      message_id: 'msg-form-1',
      timestamp: '2026-12-01T08:30:00Z',
      type: 'Subscription',
      is_public: false,
      from_name: 'ShouldNotLeak',
      email: 'Donor@Example.com',
      amount: 5,
      currency: 'eur',
      is_subscription_payment: true,
      is_first_subscription_payment: true,
      tier_name: 'Supporter',
      kofi_transaction_id: 'tx-99',
    };
    const body = new URLSearchParams({ data: JSON.stringify(rawPayload) }).toString();

    await appendEvent(body, 'secret-tok', storePath, TEST_PEPPER);

    const store = await readStore(storePath);
    expect(store.events).toHaveLength(1);
    const saved = store.events[0]!;
    expect(saved.amount).toBe(5);
    expect(saved.currency).toBe('EUR');
    expect(saved.fromName).toBe('Private Sponsor');
    expect(saved.isPublic).toBe(false);
    expect(saved.isSubscriptionPayment).toBe(true);
    expect(saved.tierName).toBe('Supporter');
    const expectedKey = createHmac('sha256', TEST_PEPPER)
      .update('private:email:donor@example.com')
      .digest('hex');
    expect(saved.sponsorKey).toBe(expectedKey);
  });

  it('rejects raw payloads when verification token or pepper is missing or mismatched', async () => {
    const storePath = await makeTempStore();
    const raw = JSON.stringify({
      verification_token: 'tok-a',
      message_id: 'msg-bad',
      timestamp: '2026-12-01T08:30:00Z',
      amount: '3.00',
    });

    await expect(appendEvent(raw, undefined, storePath, TEST_PEPPER)).rejects.toThrow(
      /KOFI_VERIFICATION_TOKEN is required/,
    );
    await expect(appendEvent(raw, 'tok-a', storePath, '')).rejects.toThrow(
      /SPONSOR_KEY_PEPPER is required/,
    );
    await expect(appendEvent(raw, 'tok-b', storePath, TEST_PEPPER)).rejects.toThrow(
      /token mismatch/,
    );
  });
});

describe('kofi-relay worker', () => {
  const validEnv = {
    KOFI_VERIFICATION_TOKEN: 'verify-123',
    SPONSOR_KEY_PEPPER: TEST_PEPPER,
    GITHUB_TOKEN: 'ghp-secret',
    GITHUB_OWNER: 'Qedium',
    GITHUB_REPO: '.github',
  };

  it('responds 200 to GET health checks with security headers', async () => {
    const res = await worker.fetch(new Request('https://relay.example.com/', { method: 'GET' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({ ok: true, service: 'qedium-kofi-relay' });
  });

  it('returns sanitized 500 when required worker bindings are missing', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await worker.fetch(
      new Request('https://relay.example.com/', { method: 'POST', body: '{}' }),
      { KOFI_VERIFICATION_TOKEN: 'verify-123' },
    );
    expect(res.status).toBe(500);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Relay misconfigured');
    expect(body.error).not.toContain('GITHUB_TOKEN');
    expect(body.error).not.toContain('SPONSOR_KEY_PEPPER');
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('returns 413 when request body exceeds 64 KiB', async () => {
    const largeBody = 'a'.repeat(64 * 1024 + 1);
    const res = await worker.fetch(
      new Request('https://relay.example.com/', {
        method: 'POST',
        body: largeBody,
      }),
      validEnv,
    );
    expect(res.status).toBe(413);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({ error: 'Request body too large' });
  });

  it('returns 401 when Ko-fi verification token does not match', async () => {
    const res = await worker.fetch(
      new Request('https://relay.example.com/', {
        method: 'POST',
        body: JSON.stringify({
          verification_token: 'wrong',
          message_id: 'm1',
          timestamp: '2026-12-01T00:00:00Z',
        }),
      }),
      validEnv,
    );
    expect(res.status).toBe(401);
  });

  it('normalises valid webhooks with HMAC-SHA256 sponsorKey and dispatches to GitHub', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    const kofiData = {
      verification_token: 'verify-123',
      message_id: 'm-ok',
      timestamp: '2026-12-01T06:00:00Z',
      type: 'Donation',
      is_public: false,
      from_name: 'Ada',
      email: 'ada@example.com',
      amount: 15,
      currency: 'usd',
      is_subscription_payment: false,
      is_first_subscription_payment: false,
    };
    const res = await worker.fetch(
      new Request('https://relay.example.com/', {
        method: 'POST',
        body: new URLSearchParams({ data: JSON.stringify(kofiData) }).toString(),
      }),
      validEnv,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.github.com/repos/Qedium/.github/dispatches');
    const dispatched = JSON.parse(String(init.body)) as {
      event_type: string;
      client_payload: { event: StoredKofiEvent };
    };
    expect(dispatched.event_type).toBe('kofi');
    expect(dispatched.client_payload.event.amount).toBe(15);
    expect(dispatched.client_payload.event.fromName).toBe('Private Sponsor');
    expect(dispatched.client_payload.event.sponsorKey).toBe(
      createHmac('sha256', TEST_PEPPER).update('private:email:ada@example.com').digest('hex'),
    );
  });

  it('returns sanitized 502 when GitHub dispatch API fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('Bad credentials', { status: 401 })),
    );

    const res = await worker.fetch(
      new Request('https://relay.example.com/', {
        method: 'POST',
        body: JSON.stringify({
          verification_token: 'verify-123',
          message_id: 'm-fail',
          timestamp: '2026-12-01T06:00:00Z',
          amount: '5.00',
        }),
      }),
      validEnv,
    );
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string; detail?: string };
    expect(body).toEqual({ error: 'Upstream dispatch failed' });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
