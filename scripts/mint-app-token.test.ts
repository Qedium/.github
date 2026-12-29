import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAppJwt, formatBotGitConfig, mintInstallationToken } from './mint-app-token.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

describe('mint-app-token', () => {
  it('signs a valid RS256 GitHub App JWT with expected claims', () => {
    const jwt = createAppJwt({
      appId: '123456',
      privateKeyPem: privateKey,
      nowSeconds: 1_700_000_000,
    });
    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);
    const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg: string;
      typ: string;
    };
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      iat: number;
      exp: number;
      iss: string;
    };
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(payload).toEqual({ iat: 1_699_999_940, exp: 1_700_000_540, iss: '123456' });
    const ok = verify(
      'RSA-SHA256',
      Buffer.from(`${headerB64}.${payloadB64}`),
      publicKey,
      Buffer.from(sigB64, 'base64url'),
    );
    expect(ok).toBe(true);
  });

  it('formats standard GitHub App bot git identity', () => {
    expect(formatBotGitConfig({ appId: '98765' })).toEqual({
      name: 'qedium-agent[bot]',
      email: '98765+qedium-agent[bot]@users.noreply.github.com',
    });
    expect(formatBotGitConfig({ appId: '98765', appSlug: 'my-bot[bot]' })).toEqual({
      name: 'my-bot[bot]',
      email: '98765+my-bot[bot]@users.noreply.github.com',
    });
    expect(() => formatBotGitConfig({ appId: 'abc' })).toThrow(/Invalid QEDIUM_APP_ID/);
  });

  it('exchanges JWT for an installation access token and rejects error responses', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          token: 'ghs_test_token',
          expires_at: '2026-12-29T15:00:00Z',
          permissions: { contents: 'write', pull_requests: 'write', issues: 'write' },
        }),
        { status: 201 },
      ),
    );
    const result = await mintInstallationToken({
      appId: '123456',
      installationId: '789012',
      privateKeyPem: privateKey,
      fetchImpl: fetchMock,
    });
    expect(result).toEqual({
      token: 'ghs_test_token',
      expiresAt: '2026-12-29T15:00:00Z',
      permissions: { contents: 'write', pull_requests: 'write', issues: 'write' },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/app/installations/789012/access_tokens',
      expect.objectContaining({ method: 'POST' }),
    );

    const failFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
    await expect(
      mintInstallationToken({
        appId: '123456',
        installationId: '789012',
        privateKeyPem: privateKey,
        fetchImpl: failFetch,
      }),
    ).rejects.toThrow(/HTTP 401/);
  });
});
