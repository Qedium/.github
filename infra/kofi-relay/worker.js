/**
 * Ko-fi → GitHub relay (Cloudflare Worker).
 *
 * Ko-fi has no pull API, only payment webhooks, and it cannot call the GitHub
 * API directly (no auth headers). This Worker receives the Ko-fi webhook,
 * validates the verification token, normalises the payment into the event shape
 * consumed by SponsorKit's Ko-fi provider, and fires a `repository_dispatch`
 * (`event_type: kofi`) so `.github/workflows/sponsors.yml` can persist it and
 * re-render the sponsor wall.
 *
 * Required environment (Worker → Settings → Variables and Secrets):
 *   KOFI_VERIFICATION_TOKEN  Ko-fi → Settings → API/Webhooks → Verification token
 *   SPONSOR_KEY_PEPPER       Random high-entropy secret used for HMAC-SHA256 sponsor keys
 *   GITHUB_TOKEN             fine-grained PAT, Qedium/.github, Contents: write
 *   GITHUB_OWNER             Qedium
 *   GITHUB_REPO              .github
 *
 * Migration note (unsalted SHA-256 → HMAC-SHA256):
 *   Previously `sponsorKey` used unsalted `SHA-256("private:email:" + email)`,
 *   which was vulnerable to dictionary reversal in a public repo. It now uses
 *   `HMAC-SHA256(SPONSOR_KEY_PEPPER, "<visibility>:<identity>")`.
 *   `sponsorkit/kofi-events.json` contained zero events at migration time, so
 *   no historical key re-hashing was required. Configure `SPONSOR_KEY_PEPPER`
 *   in both Cloudflare Worker secrets and GitHub Actions repository secrets
 *   with the same high-entropy value.
 */

const REQUIRED_ENV_KEYS = [
  'KOFI_VERIFICATION_TOKEN',
  'SPONSOR_KEY_PEPPER',
  'GITHUB_TOKEN',
  'GITHUB_OWNER',
  'GITHUB_REPO',
];

const MAX_BODY_BYTES = 64 * 1024; // 64 KiB

export default {
  async fetch(request, env) {
    if (request.method === 'GET') {
      return json({ ok: true, service: 'qedium-kofi-relay' });
    }
    if (request.method !== 'POST') {
      return json({ error: 'Method not allowed' }, 405);
    }

    const missing = REQUIRED_ENV_KEYS.filter((key) => !text(env?.[key]));
    if (missing.length > 0) {
      console.error('[kofi-relay] 500 missing env:', missing.join(', '));
      return json({ error: 'Relay misconfigured' }, 500);
    }

    const bodyResult = await readBodyWithLimit(request, MAX_BODY_BYTES);
    if (bodyResult.tooLarge) {
      console.warn('[kofi-relay] 413 payload exceeds limit:', MAX_BODY_BYTES);
      return json({ error: 'Request body too large' }, 413);
    }

    const payload = parsePayload(bodyResult.text);
    if (!payload) {
      console.warn(
        '[kofi-relay] 400 invalid payload, content-type:',
        request.headers.get('content-type') || 'none',
      );
      return json({ error: 'Missing or invalid `data` payload' }, 400);
    }

    const actualToken = text(payload.verification_token);
    const expectedToken = text(env.KOFI_VERIFICATION_TOKEN);
    if (!actualToken || !(await tokensEqual(actualToken, expectedToken))) {
      console.warn('[kofi-relay] 401 verification token mismatch');
      return json({ error: 'Invalid Ko-fi verification token' }, 401);
    }

    if (
      typeof payload.message_id !== 'string' ||
      !payload.message_id.trim() ||
      typeof payload.timestamp !== 'string' ||
      !Number.isFinite(Date.parse(payload.timestamp))
    ) {
      console.warn('[kofi-relay] 400 missing message_id or invalid timestamp');
      return json({ error: 'Invalid payload: missing message_id or timestamp' }, 400);
    }

    const event = await toStoredEvent(payload, text(env.SPONSOR_KEY_PEPPER));
    const owner = text(env.GITHUB_OWNER);
    const repo = text(env.GITHUB_REPO);

    const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/dispatches`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${text(env.GITHUB_TOKEN)}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': 'qedium-kofi-relay',
        'x-github-api-version': '2022-11-28',
      },
      body: JSON.stringify({ event_type: 'kofi', client_payload: { event } }),
    });

    if (!response.ok) {
      const detail = await response.text();
      console.error(
        '[kofi-relay] 502 GitHub dispatch failed:',
        response.status,
        detail.slice(0, 300),
      );
      return json({ error: 'Upstream dispatch failed' }, 502);
    }

    console.log('[kofi-relay] 200 dispatched messageId:', event.messageId);
    return json({ ok: true, messageId: event.messageId });
  },
};

async function readBodyWithLimit(request, maxBytes) {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { tooLarge: true, text: '' };
    }
  }

  if (!request.body) {
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      return { tooLarge: true, text: '' };
    }
    return { tooLarge: false, text: new TextDecoder().decode(buffer) };
  }

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { tooLarge: true, text: '' };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { tooLarge: false, text: new TextDecoder().decode(combined) };
}

export function parsePayload(rawBody) {
  const data = new URLSearchParams(rawBody).get('data');
  if (data) {
    try {
      const parsed = JSON.parse(data);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  try {
    const parsed = JSON.parse(rawBody);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function toBoolean(value) {
  return value === true || value === 'true';
}

function parseAmount(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  const parsed = Number.parseFloat(text(value) || '0');
  return Number.isFinite(parsed) ? parsed : 0;
}

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hmacSha256Hex(pepper, value) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function tokensEqual(actual, expected) {
  const [a, b] = await Promise.all([sha256(actual), sha256(expected)]);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function toStoredEvent(payload, sponsorKeyPepper) {
  const pepper = text(sponsorKeyPepper);
  if (!pepper) {
    throw new Error('SPONSOR_KEY_PEPPER is required to hash sponsor keys');
  }
  const isPublic = toBoolean(payload.is_public);
  const fromName = isPublic ? text(payload.from_name) || 'Anonymous' : 'Private Sponsor';
  const email = text(payload.email).toLowerCase();
  const messageId = text(payload.message_id);
  const identity = email ? `email:${email}` : `event:${messageId}`;
  const type = text(payload.type) || 'Tip';
  return {
    messageId,
    sponsorKey: await hmacSha256Hex(pepper, `${isPublic ? 'public' : 'private'}:${identity}`),
    timestamp: new Date(text(payload.timestamp)).toISOString(),
    type,
    isPublic,
    fromName,
    amount: parseAmount(payload.amount),
    currency: text(payload.currency).toUpperCase() || 'USD',
    isSubscriptionPayment: toBoolean(payload.is_subscription_payment) || type === 'Subscription',
    isFirstSubscriptionPayment: toBoolean(payload.is_first_subscription_payment),
    tierName: text(payload.tier_name) || undefined,
    transactionId: text(payload.kofi_transaction_id) || undefined,
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
  });
}
