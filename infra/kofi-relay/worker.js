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
 *   GITHUB_TOKEN             fine-grained PAT, Qedium/.github, Contents: write
 *   GITHUB_OWNER             Qedium
 *   GITHUB_REPO              .github
 */

const REQUIRED_ENV_KEYS = [
  'KOFI_VERIFICATION_TOKEN',
  'GITHUB_TOKEN',
  'GITHUB_OWNER',
  'GITHUB_REPO',
];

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
      return json({ error: `Relay misconfigured: missing ${missing.join(', ')}` }, 500);
    }

    const payload = parsePayload(await request.text());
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

    const event = await toStoredEvent(payload);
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
      return json({ error: `GitHub dispatch failed (${response.status})`, detail }, 502);
    }

    console.log('[kofi-relay] 200 dispatched messageId:', event.messageId);
    return json({ ok: true, messageId: event.messageId });
  },
};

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

async function tokensEqual(actual, expected) {
  const [a, b] = await Promise.all([sha256(actual), sha256(expected)]);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function toStoredEvent(payload) {
  const isPublic = toBoolean(payload.is_public);
  const fromName = isPublic ? text(payload.from_name) || 'Anonymous' : 'Private Sponsor';
  const email = text(payload.email).toLowerCase();
  const messageId = text(payload.message_id);
  const identity = email ? `email:${email}` : `event:${messageId}`;
  const type = text(payload.type) || 'Tip';
  return {
    messageId,
    sponsorKey: await sha256(`${isPublic ? 'public' : 'private'}:${identity}`),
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
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
