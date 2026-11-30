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

export default {
  async fetch(request, env) {
    if (request.method === 'GET') {
      return json({ ok: true, service: 'qedium-kofi-relay' });
    }
    if (request.method !== 'POST') {
      return json({ error: 'Method not allowed' }, 405);
    }

    const payload = parsePayload(await request.text());
    if (!payload) {
      return json({ error: 'Missing or invalid `data` payload' }, 400);
    }

    if (
      !env.KOFI_VERIFICATION_TOKEN ||
      payload.verification_token !== env.KOFI_VERIFICATION_TOKEN
    ) {
      return json({ error: 'Invalid Ko-fi verification token' }, 401);
    }

    if (
      typeof payload.message_id !== 'string' ||
      !payload.message_id ||
      typeof payload.timestamp !== 'string' ||
      !Number.isFinite(Date.parse(payload.timestamp))
    ) {
      return json({ error: 'Invalid payload: missing message_id or timestamp' }, 400);
    }

    const event = await toStoredEvent(payload);

    const response = await fetch(
      `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/dispatches`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.GITHUB_TOKEN}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'user-agent': 'qedium-kofi-relay',
          'x-github-api-version': '2022-11-28',
        },
        body: JSON.stringify({ event_type: 'kofi', client_payload: { event } }),
      },
    );

    if (!response.ok) {
      return json(
        { error: `GitHub dispatch failed (${response.status})`, detail: await response.text() },
        502,
      );
    }

    return json({ ok: true, messageId: event.messageId });
  },
};

function parsePayload(rawBody) {
  const data = new URLSearchParams(rawBody).get('data');
  if (data) {
    try {
      return JSON.parse(data);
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

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function toStoredEvent(payload) {
  const isPublic = toBoolean(payload.is_public);
  const fromName = isPublic ? text(payload.from_name) || 'Anonymous' : 'Private Sponsor';
  const email = text(payload.email).toLowerCase();
  const identity = email ? `email:${email}` : `event:${payload.message_id}`;
  return {
    messageId: payload.message_id,
    sponsorKey: await sha256(`${isPublic ? 'public' : 'private'}:${identity}`),
    timestamp: new Date(payload.timestamp).toISOString(),
    type: text(payload.type) || 'Tip',
    isPublic,
    fromName,
    amount: Number.parseFloat(payload.amount || '0') || 0,
    currency: text(payload.currency).toUpperCase() || 'USD',
    isSubscriptionPayment:
      toBoolean(payload.is_subscription_payment) || payload.type === 'Subscription',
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
