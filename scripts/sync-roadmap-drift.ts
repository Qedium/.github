#!/usr/bin/env node
/**
 * Qedium 路线图防漂移审计与可选自动勾选工具（零外部依赖，Node 24+ 原生运行）：
 * 扫描路线图 Discussion（如 `Qedium/lean-init-ide#74`）中仍为 `- [ ]` 的条目，
 * 提取显式关联的 Issue / PR 编号（`#N`、`PR #M`、`repo#N` 或完整 GitHub URL），
 * 核验对应 Issue 是否已关闭（completed）或 PR 是否已合并（MERGED）；
 * 默认以只读审计模式输出清晰报告与 GitHub Actions `::warning` 注解。
 */
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const ORG = 'Qedium';
export const DEFAULT_DISCUSSION_TARGETS: readonly {
  readonly repo: string;
  readonly number: number;
}[] = [{ repo: 'lean-init-ide', number: 74 }];

const CODE_FENCE_RE = /^\s*```/;
const UNCHECKED_LINE_RE = /^(\s*[-*]\s+)\[ \](\s+.*)$/;
const FULL_URL_REF_RE = /https:\/\/github\.com\/Qedium\/([A-Za-z0-9_.-]+)\/(issues|pull)\/(\d+)/g;
const CROSS_REPO_REF_RE = /(?:^|[\s([,;])([A-Za-z0-9_.-]+)#(\d+)\b/g;
const PR_SHORT_REF_RE = /\bPR\s*#(\d+)\b/gi;
const ISSUE_SHORT_REF_RE = /(?<![A-Za-z0-9_/-])#(\d+)\b/g;

export type RefKind = 'issue' | 'pull';

export interface RefTarget {
  readonly repo: string;
  readonly kind: RefKind;
  readonly number: number;
}

export interface RefState {
  readonly closedCompleted: boolean;
  readonly label: string;
}

export interface DriftItem {
  readonly lineIndex: number;
  readonly lineText: string;
  readonly refs: readonly RefTarget[];
  readonly resolvedLabels: readonly string[];
}

export interface DriftScanResult {
  readonly updatedBody: string;
  readonly drifted: readonly DriftItem[];
}

export type RefResolver = (ref: RefTarget) => Promise<RefState>;

/**
 * 从单行清单文本中提取显式 Issue 与 PR 引用。
 */
export function extractLineRefs(lineRest: string, defaultRepo: string): RefTarget[] {
  const refs: RefTarget[] = [];
  const seen = new Set<string>();

  const addRef = (repo: string, kind: RefKind, number: number): void => {
    if (!repo || !Number.isSafeInteger(number) || number <= 0) return;
    const key = `${repo}/${kind}/${number}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ repo, kind, number });
  };

  FULL_URL_REF_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FULL_URL_REF_RE.exec(lineRest)) !== null) {
    const repo = match[1] ?? '';
    const kind: RefKind = match[2] === 'pull' ? 'pull' : 'issue';
    const num = Number.parseInt(match[3] ?? '', 10);
    addRef(repo, kind, num);
  }

  CROSS_REPO_REF_RE.lastIndex = 0;
  while ((match = CROSS_REPO_REF_RE.exec(lineRest)) !== null) {
    const repo = match[1] ?? '';
    const num = Number.parseInt(match[2] ?? '', 10);
    if (repo.toLowerCase() === 'pr') continue;
    addRef(repo, 'issue', num);
  }

  const prNumbers = new Set<number>();
  PR_SHORT_REF_RE.lastIndex = 0;
  while ((match = PR_SHORT_REF_RE.exec(lineRest)) !== null) {
    const num = Number.parseInt(match[1] ?? '', 10);
    if (Number.isSafeInteger(num) && num > 0) {
      prNumbers.add(num);
      addRef(defaultRepo, 'pull', num);
    }
  }

  ISSUE_SHORT_REF_RE.lastIndex = 0;
  while ((match = ISSUE_SHORT_REF_RE.exec(lineRest)) !== null) {
    const num = Number.parseInt(match[1] ?? '', 10);
    if (prNumbers.has(num)) continue;
    addRef(defaultRepo, 'issue', num);
  }

  return refs;
}

/**
 * 扫描 Markdown 正文中的 `- [ ]` 清单项，检测对应 Issue/PR 已全部完成但仍未勾选的漂移条目。
 */
export async function scanAndFixDrift(
  body: string,
  defaultRepo: string,
  resolver: RefResolver,
): Promise<DriftScanResult> {
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  let inCodeFence = false;
  const drifted: DriftItem[] = [];
  const nextLines: string[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? '';
    if (CODE_FENCE_RE.test(line)) {
      inCodeFence = !inCodeFence;
      nextLines.push(line);
      continue;
    }
    if (inCodeFence) {
      nextLines.push(line);
      continue;
    }

    const match = UNCHECKED_LINE_RE.exec(line);
    if (!match) {
      nextLines.push(line);
      continue;
    }

    const prefix = match[1] ?? '';
    const rest = match[2] ?? '';
    const refs = extractLineRefs(rest, defaultRepo);
    if (refs.length === 0) {
      nextLines.push(line);
      continue;
    }

    const states = await Promise.all(refs.map((ref) => resolver(ref)));
    if (states.every((state) => state.closedCompleted)) {
      drifted.push({
        lineIndex: idx,
        lineText: line.trim(),
        refs,
        resolvedLabels: states.map((state) => state.label),
      });
      nextLines.push(`${prefix}[x]${rest}`);
    } else {
      nextLines.push(line);
    }
  }

  return {
    updatedBody: nextLines.join(eol),
    drifted,
  };
}

async function githubJson<T>(
  url: string,
  token: string,
  fetchImpl: typeof fetch,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Qedium-roadmap-drift-audit',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetchImpl(url, { ...init, headers });
  if (!response.ok) {
    return { ok: false, status: response.status, data: null };
  }
  const data = (await response.json()) as T;
  return { ok: true, status: response.status, data };
}

export function buildLiveResolver(token: string, fetchImpl: typeof fetch = fetch): RefResolver {
  const cache = new Map<string, Promise<RefState>>();

  const resolveUncached = async (ref: RefTarget): Promise<RefState> => {
    if (ref.kind === 'pull') {
      const url = `https://api.github.com/repos/${ORG}/${ref.repo}/pulls/${ref.number}`;
      const res = await githubJson<{ merged_at?: string | null; state?: string }>(
        url,
        token,
        fetchImpl,
      );
      if (!res.ok || !res.data) {
        return { closedCompleted: false, label: `${ref.repo} PR #${ref.number} (unreachable)` };
      }
      const merged = Boolean(res.data.merged_at);
      return {
        closedCompleted: merged,
        label: `${ref.repo} PR #${ref.number} (${merged ? 'MERGED' : (res.data.state ?? 'open')})`,
      };
    }

    const url = `https://api.github.com/repos/${ORG}/${ref.repo}/issues/${ref.number}`;
    const res = await githubJson<{
      state?: string;
      state_reason?: string | null;
      pull_request?: { merged_at?: string | null } | null;
    }>(url, token, fetchImpl);
    if (!res.ok || !res.data) {
      return { closedCompleted: false, label: `${ref.repo}#${ref.number} (unreachable)` };
    }

    if (res.data.pull_request) {
      const merged = Boolean(res.data.pull_request.merged_at);
      return {
        closedCompleted: merged,
        label: `${ref.repo}#${ref.number} (${merged ? 'MERGED' : (res.data.state ?? 'open')})`,
      };
    }

    const closed = res.data.state === 'closed';
    const reason = String(res.data.state_reason ?? 'completed');
    const completed = closed && reason !== 'not_planned';
    return {
      closedCompleted: completed,
      label: `${ref.repo}#${ref.number} (${res.data.state ?? 'unknown'}/${reason})`,
    };
  };

  return (ref: RefTarget): Promise<RefState> => {
    const key = `${ref.repo}/${ref.kind}/${ref.number}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const promise = resolveUncached(ref);
    cache.set(key, promise);
    return promise;
  };
}

interface DiscussionQueryResponse {
  readonly data?: {
    readonly repository?: {
      readonly discussion?: {
        readonly id?: string;
        readonly title?: string;
        readonly body?: string;
      } | null;
    } | null;
  };
}

export interface CheckDiscussionDriftParams {
  readonly repo: string;
  readonly number: number;
  readonly token: string;
  readonly apply?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly logger?: Pick<Console, 'log' | 'warn'>;
}

export async function checkDiscussionDrift({
  repo,
  number,
  token,
  apply = false,
  fetchImpl = fetch,
  logger = console,
}: CheckDiscussionDriftParams): Promise<number> {
  const query = `
    query($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        discussion(number: $number) {
          id
          title
          body
        }
      }
    }
  `;

  const resp = await githubJson<DiscussionQueryResponse>(
    'https://api.github.com/graphql',
    token,
    fetchImpl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { owner: ORG, repo, number } }),
    },
  );

  const disc = resp.data?.data?.repository?.discussion;
  if (!resp.ok || !disc) {
    logger.log(`[roadmap-drift] Could not load ${repo} Discussion #${number}; skipping.`);
    return 0;
  }

  const body = String(disc.body ?? '');
  const discId = String(disc.id ?? '');
  const resolver = buildLiveResolver(token, fetchImpl);
  const result = await scanAndFixDrift(body, repo, resolver);

  if (result.drifted.length === 0) {
    logger.log(`[roadmap-drift] ${repo} Discussion #${number}: clean (0 drifted items).`);
    return 0;
  }

  for (const item of result.drifted) {
    const joined = item.resolvedLabels.join(', ');
    logger.log(
      `::warning title=Roadmap Drift (${repo} Discussion #${number})::Unchecked item references completed work (${joined}): ${item.lineText}`,
    );
  }

  if (apply && discId && result.updatedBody !== body) {
    const mutation = `
      mutation($id: ID!, $body: String!) {
        updateDiscussion(input: { discussionId: $id, body: $body }) {
          discussion { url }
        }
      }
    `;
    const mutRes = await githubJson<unknown>('https://api.github.com/graphql', token, fetchImpl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: mutation,
        variables: { id: discId, body: result.updatedBody },
      }),
    });
    if (mutRes.ok) {
      logger.log(
        `[roadmap-drift] Auto-ticked ${result.drifted.length} item(s) on ${repo} Discussion #${number}.`,
      );
    } else {
      logger.warn(
        `[roadmap-drift] Unable to auto-update ${repo} Discussion #${number} (HTTP ${mutRes.status}); warning emitted.`,
      );
    }
  }

  return result.drifted.length;
}

export async function runOfflineSelfTest(): Promise<number> {
  const sample = ['## Roadmap', '- [ ] Finish task — #29 (PR #28)', '- [ ] Open task — #30'].join(
    '\n',
  );

  const mockResolver: RefResolver = async (ref) => {
    if (ref.number === 28 || ref.number === 29) {
      return { closedCompleted: true, label: `${ref.repo}#${ref.number} (closed/completed)` };
    }
    return { closedCompleted: false, label: `${ref.repo}#${ref.number} (open)` };
  };

  const result = await scanAndFixDrift(sample, 'lean-init-ide', mockResolver);
  if (
    result.drifted.length !== 1 ||
    !result.updatedBody.includes('- [x] Finish task — #29 (PR #28)')
  ) {
    console.error('[roadmap-drift] Offline self-test FAILED.');
    return 1;
  }
  console.log('[roadmap-drift] Offline dry-run PASSED (1 simulated drift detected & resolved).');
  return 0;
}

function parseFlags(argv: readonly string[]): {
  offline: boolean;
  dryRun: boolean;
  apply: boolean;
  failOnDrift: boolean;
} {
  const args = new Set(argv);
  return {
    offline: args.has('--offline'),
    dryRun: args.has('--dry-run'),
    apply: args.has('--apply'),
    failOnDrift: args.has('--fail-on-drift'),
  };
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.offline) {
    const code = await runOfflineSelfTest();
    process.exitCode = code;
    return;
  }

  const token = (process.env.GITHUB_TOKEN ?? '').trim();
  if (!token) {
    console.log('[roadmap-drift] GITHUB_TOKEN not set; skipping live drift check.');
    return;
  }

  let totalDrift = 0;
  for (const target of DEFAULT_DISCUSSION_TARGETS) {
    totalDrift += await checkDiscussionDrift({
      repo: target.repo,
      number: target.number,
      token,
      apply: flags.apply && !flags.dryRun,
    });
  }

  if (flags.failOnDrift && totalDrift > 0) {
    process.exitCode = 1;
  }
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main().catch((error: unknown) => {
    console.error(
      `[roadmap-drift] failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
