#!/usr/bin/env node
/**
 * 零依赖 GitHub App 短期 Installation Token 签发脚本（Node 24+ 原生 TypeScript）。
 * 用于让本地/云端 Agent 以 `qedium-agent[bot]` 身份推送分支和创建 PR，
 * 避免复用维护者个人账号或长期有效 PAT。
 *
 * 必需环境变量：
 * - QEDIUM_APP_ID: GitHub App ID（数字）
 * - QEDIUM_APP_INSTALLATION_ID: 安装在 Qedium 目标子仓的 Installation ID（数字）
 * - QEDIUM_APP_PRIVATE_KEY_PATH: 本地 .pem 私钥文件路径（或直接提供 QEDIUM_APP_PRIVATE_KEY_PEM）
 *
 * 可选参数：
 * - --format token | env | json（默认 token）
 * - --print-git-config（打印对应机器人 git user.name / user.email，不请求网络）
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const base64Url = (input: string | Buffer): string =>
  Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

export interface AppJwtOptions {
  readonly appId: string;
  readonly privateKeyPem: string;
  readonly nowSeconds?: number;
}

export function createAppJwt(options: AppJwtOptions): string {
  const appId = options.appId.trim();
  if (!/^\d+$/.test(appId)) {
    throw new Error(`Invalid QEDIUM_APP_ID: expected digits, got "${appId}"`);
  }
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(
    JSON.stringify({
      iat: now - 60,
      exp: now + 540,
      iss: appId,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(options.privateKeyPem));
  return `${signingInput}.${signature}`;
}

export interface BotGitIdentity {
  readonly name: string;
  readonly email: string;
}

export function formatBotGitConfig(options: {
  readonly appId: string;
  readonly appSlug?: string;
}): BotGitIdentity {
  const appId = options.appId.trim();
  const slug = (options.appSlug ?? 'qedium-agent').trim().replace(/\[bot\]$/i, '');
  if (!/^\d+$/.test(appId)) {
    throw new Error(`Invalid QEDIUM_APP_ID: expected digits, got "${appId}"`);
  }
  if (!/^[a-z0-9-]+$/i.test(slug)) {
    throw new Error(`Invalid appSlug: "${slug}"`);
  }
  return {
    name: `${slug}[bot]`,
    email: `${appId}+${slug}[bot]@users.noreply.github.com`,
  };
}

export interface MintedToken {
  readonly token: string;
  readonly expiresAt: string;
  readonly permissions: Readonly<Record<string, string>>;
}

export async function mintInstallationToken(options: {
  readonly appId: string;
  readonly installationId: string;
  readonly privateKeyPem: string;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<MintedToken> {
  const installationId = options.installationId.trim();
  if (!/^\d+$/.test(installationId)) {
    throw new Error(`Invalid QEDIUM_APP_INSTALLATION_ID: expected digits, got "${installationId}"`);
  }
  const jwt = createAppJwt({
    appId: options.appId,
    privateKeyPem: options.privateKeyPem,
  });
  const baseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? fetch;
  const response = await fetchFn(`${baseUrl}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'qedium-agent-token-minter',
    },
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `GitHub App token mint failed (HTTP ${response.status}): ${body.slice(0, 300)}`,
    );
  }
  const data = (await response.json()) as {
    readonly token?: string;
    readonly expires_at?: string;
    readonly permissions?: Record<string, string>;
  };
  if (!data.token || !data.expires_at) {
    throw new Error('GitHub App token response missing token or expires_at');
  }
  return {
    token: data.token,
    expiresAt: data.expires_at,
    permissions: data.permissions ?? {},
  };
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  const args = process.argv.slice(2);
  let format: 'token' | 'env' | 'json' = 'token';
  let printGitConfig = false;
  let appSlug = process.env.QEDIUM_APP_SLUG ?? 'qedium-agent';

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--format' && args[i + 1]) {
      const next = args[++i];
      if (next === 'token' || next === 'env' || next === 'json') {
        format = next;
      } else {
        throw new Error(`Unsupported --format "${next}" (expected token, env, or json)`);
      }
    } else if (arg === '--print-git-config') {
      printGitConfig = true;
    } else if (arg === '--slug' && args[i + 1]) {
      appSlug = args[++i] ?? appSlug;
    }
  }

  const appId = process.env.QEDIUM_APP_ID ?? '';
  if (printGitConfig) {
    const identity = formatBotGitConfig({ appId, appSlug });
    process.stdout.write(`user.name=${identity.name}\nuser.email=${identity.email}\n`);
    process.exit(0);
  }

  const installationId = process.env.QEDIUM_APP_INSTALLATION_ID ?? '';
  const pemPath = (process.env.QEDIUM_APP_PRIVATE_KEY_PATH ?? '').trim();
  const privateKeyPem =
    process.env.QEDIUM_APP_PRIVATE_KEY_PEM?.replace(/\\n/g, '\n') ??
    (pemPath ? readFileSync(pemPath, 'utf8') : '');
  if (!privateKeyPem) {
    throw new Error('Set QEDIUM_APP_PRIVATE_KEY_PATH or QEDIUM_APP_PRIVATE_KEY_PEM');
  }

  const minted = await mintInstallationToken({ appId, installationId, privateKeyPem });
  if (format === 'json') {
    process.stdout.write(`${JSON.stringify(minted)}\n`);
  } else if (format === 'env') {
    const identity = formatBotGitConfig({ appId, appSlug });
    process.stdout.write(
      [
        `GH_TOKEN=${minted.token}`,
        `GIT_AUTHOR_NAME=${identity.name}`,
        `GIT_AUTHOR_EMAIL=${identity.email}`,
        `GIT_COMMITTER_NAME=${identity.name}`,
        `GIT_COMMITTER_EMAIL=${identity.email}`,
        '',
      ].join('\n'),
    );
  } else {
    process.stdout.write(`${minted.token}\n`);
  }
}
