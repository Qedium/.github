#!/usr/bin/env node
/**
 * Qedium organization profile sync engine.
 *
 * Zero runtime dependencies; executed directly by Node's native type stripping
 * (`node scripts/sync-org-profile.ts`, Node >= 24, CI runs Node 26).
 *
 * Dynamically discovers all public non-archived Qedium repositories (excluding `.github`),
 * pulls open community Discussions from `Qedium/lean-init-ide` and open
 * `help wanted` / `i18n` Issues across discovered repositories, then refreshes
 * only the regions between `<!-- AUTO:START -->` and `<!-- AUTO:END -->` in
 * profile/README.md and profile/README.zh-CN.md.
 * Manual prose outside the markers is never touched, and files are only
 * written when the rendered block actually changes (no empty commits).
 *
 * Usage:
 *   node scripts/sync-org-profile.ts            # fetch and write changed files
 *   node scripts/sync-org-profile.ts --dry-run  # fetch, render, print, never write
 *   node scripts/sync-org-profile.ts --offline  # render deterministic sample data
 * Environment:
 *   GITHUB_TOKEN  required in live mode for GitHub GraphQL Discussions queries.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const ORG = 'Qedium';
export const DEFAULT_REPOS = ['lean-init-ide', 'lean4-wasm', 'lean-techcore'] as const;
export const EXCLUDED_ORG_REPOS = new Set<string>(['.github']);
export const DISCUSSION_REPO = 'lean-init-ide' as const;
export const LABELS = ['help wanted', 'i18n'] as const;
export const MAX_ITEMS = 6;
export const MAX_DISCUSSIONS = 6;
export const CORE_DISCUSSION_NUMBERS = [74, 75, 154, 155] as const;
const CORE_DISCUSSION_SET = new Set<number>(CORE_DISCUSSION_NUMBERS);
export const EXCLUDED_DISCUSSION_NUMBERS = new Set<number>([3]);
export const DOC_TAVERN_ARCHIVE_URL =
  'https://github.com/Qedium/lean-init-ide/blob/main/docs/governance/doc-tavern/INDEX.md';
const ARCHIVE_CATEGORY_RE = /doc\s*tavern/i;
const ARCHIVE_TITLE_RE = /\bnightly\s+(?:tavern\s+|engineering\s+)?relay\b/i;
export const START = '<!-- AUTO:START -->';
export const END = '<!-- AUTO:END -->';
export const MAX_TITLE_LENGTH = 110;

export type Repo = string;
export type Label = (typeof LABELS)[number];
export type Lang = 'en' | 'zh';

export interface Target {
  readonly file: string;
  readonly lang: Lang;
}

export interface OrgIssue {
  repo: Repo;
  number: number;
  title: string;
  html_url: string;
  labels: Label[];
  updated_at: string;
}

export interface OrgDiscussion {
  repo: typeof DISCUSSION_REPO;
  number: number;
  title: string;
  url: string;
  category: string;
  updated_at: string;
  pinned?: boolean;
  locked?: boolean;
}

interface GhIssue {
  number: number;
  title: string;
  html_url: string;
  updated_at: string;
  pull_request?: unknown;
  labels?: Array<string | { name?: string }>;
}

interface GhOrgRepo {
  name?: unknown;
  private?: unknown;
  archived?: unknown;
  disabled?: unknown;
}

interface GhGraphQlDiscussionNode {
  number: number;
  title: string;
  url: string;
  closed: boolean;
  locked?: boolean;
  updatedAt: string;
  category?: { name?: string } | null;
}

interface GhDiscussionsGraphQlResponse {
  data?: {
    repository?: {
      discussions?: { nodes?: GhGraphQlDiscussionNode[] };
      pinnedDiscussions?: { nodes?: Array<{ discussion?: { number?: number } | null }> };
      [key: string]: unknown;
    };
  };
  errors?: Array<{ message?: string }>;
}

export const TARGETS: readonly Target[] = [
  { file: 'profile/README.md', lang: 'en' },
  { file: 'profile/README.zh-CN.md', lang: 'zh' },
];

export const SAMPLE_ISSUES: readonly OrgIssue[] = [
  {
    repo: 'lean4-wasm',
    number: 6,
    title: '[Help Wanted] Stabilize wasm64 Memory Management & Web Worker LSP Performance',
    html_url: 'https://github.com/Qedium/lean4-wasm/issues/6',
    labels: ['help wanted'],
    updated_at: '2026-12-01T00:00:00Z',
  },
];

export const SAMPLE_DISCUSSIONS: readonly OrgDiscussion[] = [
  {
    repo: 'lean-init-ide',
    number: 74,
    title: 'Roadmap & Public TODO · 项目路线图与公开待办',
    url: 'https://github.com/Qedium/lean-init-ide/discussions/74',
    category: 'Announcements',
    updated_at: '2026-12-06T00:00:00Z',
    pinned: true,
  },
  {
    repo: 'lean-init-ide',
    number: 154,
    title:
      '[i18n] Community Internationalization: Translate UI, Lessons & Games / 社区多语言翻译征集',
    url: 'https://github.com/Qedium/lean-init-ide/discussions/154',
    category: 'General',
    updated_at: '2026-12-06T02:09:31Z',
  },
  {
    repo: 'lean-init-ide',
    number: 155,
    title: '[Feedback] Lesson Testing & Formal Math Pedagogy Review / 课程体检与教学法反馈',
    url: 'https://github.com/Qedium/lean-init-ide/discussions/155',
    category: 'General',
    updated_at: '2026-12-06T02:09:35Z',
  },
  {
    repo: 'lean-init-ide',
    number: 75,
    title: 'Proof Arcade 题库共创 / 社区挑战征集 · Community Challenges',
    url: 'https://github.com/Qedium/lean-init-ide/discussions/75',
    category: 'Ideas',
    updated_at: '2026-11-25T05:32:37Z',
  },
];

export function log(message: string): void {
  console.log(`[org-sync] ${message}`);
}

export function sanitize(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[[\]]/g, (ch) => (ch === '[' ? '\\[' : '\\]'))
    .trim()
    .slice(0, MAX_TITLE_LENGTH);
}

function normalizeLabels(labels: readonly Label[]): Label[] {
  const unique = new Set(labels);
  return LABELS.filter((label) => unique.has(label));
}

/**
 * Filter `/orgs/:org/repos` API payload to public, non-archived, non-disabled
 * business repositories (excluding control-plane `.github`).
 */
export function filterOrgRepos(payload: unknown): string[] {
  if (!Array.isArray(payload)) {
    throw new Error(`/orgs/${ORG}/repos: expected an array response`);
  }
  const seen = new Set<string>();
  const repos: string[] = [];
  for (const item of payload as GhOrgRepo[]) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.name !== 'string') continue;
    const name = item.name.trim();
    if (!name || EXCLUDED_ORG_REPOS.has(name) || seen.has(name)) continue;
    if (item.private === true || item.archived === true || item.disabled === true) continue;
    seen.add(name);
    repos.push(name);
  }
  return repos;
}

/**
 * Merge per-request results, union labels for duplicated issues, order by most
 * recently updated and cap the rendered list.
 */
export function mergeIssues(
  groups: readonly (readonly OrgIssue[])[],
  limit = MAX_ITEMS,
): OrgIssue[] {
  const byKey = new Map<string, OrgIssue>();

  for (const group of groups) {
    for (const issue of group) {
      const key = `${issue.repo}#${issue.number}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.labels = normalizeLabels([...existing.labels, ...issue.labels]);
        continue;
      }
      byKey.set(key, { ...issue, labels: normalizeLabels(issue.labels) });
    }
  }

  return [...byKey.values()]
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    .slice(0, limit);
}

/**
 * Filter excluded/archive discussions (including Doc Tavern and nightly relay transcripts)
 * and always prioritize core community discussions, then pinned, then most recently updated
 * (tie-breaking by discussion number).
 */
export function isArchiveDiscussion(
  discussion: Pick<OrgDiscussion, 'category' | 'locked'> & { title?: string },
): boolean {
  if (discussion.locked) return true;
  if (ARCHIVE_CATEGORY_RE.test(discussion.category ?? '')) return true;
  if (discussion.title && ARCHIVE_TITLE_RE.test(discussion.title)) return true;
  return false;
}

export function canonicalDiscussionUrl(number: number): string {
  return `https://github.com/${ORG}/${DISCUSSION_REPO}/discussions/${number}`;
}

export function selectDiscussions(
  discussions: readonly OrgDiscussion[],
  limit = MAX_DISCUSSIONS,
): OrgDiscussion[] {
  const byNumber = new Map<number, OrgDiscussion>();
  for (const discussion of discussions) {
    if (EXCLUDED_DISCUSSION_NUMBERS.has(discussion.number)) continue;
    if (!CORE_DISCUSSION_SET.has(discussion.number) && isArchiveDiscussion(discussion)) continue;
    byNumber.set(discussion.number, discussion);
  }

  return [...byNumber.values()]
    .sort((a, b) => {
      const coreDelta =
        Number(CORE_DISCUSSION_SET.has(b.number)) - Number(CORE_DISCUSSION_SET.has(a.number));
      if (coreDelta !== 0) return coreDelta;
      const pinnedDelta = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pinnedDelta !== 0) return pinnedDelta;
      const updatedDelta = Date.parse(b.updated_at) - Date.parse(a.updated_at);
      if (updatedDelta !== 0) return updatedDelta;
      return a.number - b.number;
    })
    .slice(0, Math.max(limit, CORE_DISCUSSION_NUMBERS.length));
}

export function renderBlock(
  lang: Lang,
  issues: readonly OrgIssue[],
  discussions: readonly OrgDiscussion[] = [],
): string {
  const lines: string[] = [];
  const emptyIssuesText =
    lang === 'en'
      ? '- No open `help wanted` or `i18n` issues right now — check Discussions above or open a new proposal.'
      : '- 当前暂无开放的 `help wanted` 或 `i18n` Issue，欢迎直接参与上方 Discussions。';
  const emptyDiscussionsText =
    lang === 'en' ? '- No open community discussions right now.' : '- 当前暂无开放中的社区讨论帖。';

  lines.push(START);
  lines.push(
    lang === 'en'
      ? '<!-- Generated by scripts/sync-org-profile.ts — do not edit inside the markers. -->'
      : '<!-- 由 scripts/sync-org-profile.ts 自动生成，请勿修改标记内部内容。 -->',
  );
  lines.push('');
  lines.push(
    lang === 'en' ? '### Live Signals · Open Community Work' : '### 实时动态 · 开放中的社区协作',
  );
  lines.push('');
  lines.push(lang === 'en' ? '#### Community Discussions' : '#### 开放中的社区讨论（Discussions）');
  lines.push('');

  if (discussions.length === 0) {
    lines.push(emptyDiscussionsText);
  } else {
    for (const discussion of discussions) {
      const categoryBadge = discussion.category ? ` · \`${sanitize(discussion.category)}\`` : '';
      lines.push(
        `- [${discussion.repo}#${discussion.number} — ${sanitize(discussion.title)}](${discussion.url})${categoryBadge}`,
      );
    }
  }
  lines.push('');
  lines.push(
    lang === 'en'
      ? `> Audit archive: [Doc Tavern Local Archive](${DOC_TAVERN_ARCHIVE_URL}) (read-only Markdown archive; Discussions are reserved for human threads)`
      : `> 审计归档：[Doc Tavern 本地归档](${DOC_TAVERN_ARCHIVE_URL})（只读 Markdown 归档；Discussions 仅保留给人类社区交流）`,
  );

  lines.push('');
  lines.push(
    lang === 'en' ? '#### Open Help-Wanted Issues' : '#### 开放中的工程悬赏（Help Wanted Issues）',
  );
  lines.push('');

  if (issues.length === 0) {
    lines.push(emptyIssuesText);
  } else {
    for (const issue of issues) {
      const tags = issue.labels.map((label) => `\`${label}\``).join(' ');
      const suffix = tags ? ` · ${tags}` : '';
      lines.push(
        `- [${issue.repo}#${issue.number} — ${sanitize(issue.title)}](${issue.html_url})${suffix}`,
      );
    }
  }

  lines.push('');
  lines.push(
    lang === 'en'
      ? '_Refreshed automatically from GitHub Discussions & Issues across public Qedium repositories; use Discussions for Q&A, ideas, i18n & pedagogy, and Issues for actionable engineering work._'
      : '_本区块由 Qedium 各公开仓库 Discussions 与 Issues 自动刷新；问答、提案、翻译认领与教学反馈请走 Discussions，可由 PR 关闭的工程任务与缺陷走 Issues。_',
  );
  lines.push(END);
  return lines.join('\n');
}

export function replaceBlock(source: string, block: string, file: string): string {
  const start = source.indexOf(START);
  const end = source.indexOf(END);
  if (start === -1 || end === -1) {
    throw new Error(`${file}: missing ${START} / ${END} markers`);
  }
  if (
    source.indexOf(START, start + START.length) !== -1 ||
    source.indexOf(END, end + END.length) !== -1
  ) {
    throw new Error(`${file}: duplicate AUTO markers; exactly one block is supported`);
  }
  if (end < start) {
    throw new Error(`${file}: AUTO markers are out of order`);
  }
  return `${source.slice(0, start)}${block}${source.slice(end + END.length)}`;
}

function toLabel(value: string | { name?: string }): string {
  return typeof value === 'string' ? value : (value.name ?? '');
}

function isLabel(value: string): value is Label {
  return (LABELS as readonly string[]).includes(value);
}

async function github(path: string): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Qedium-org-sync',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(`https://api.github.com${path}`, { headers });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `GET ${path} -> ${response.status} ${response.statusText} ${body.slice(0, 200)}`,
    );
  }
  return response.json();
}

async function githubGraphQl<T>(
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error('GITHUB_TOKEN is required to query GitHub Discussions via GraphQL API');
  }

  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'Qedium-org-sync',
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `POST /graphql -> ${response.status} ${response.statusText} ${body.slice(0, 200)}`,
    );
  }
  return (await response.json()) as T;
}

export async function discoverOrgRepos(
  offline: boolean,
  fetchReposPayload: () => Promise<unknown> = () =>
    github(`/orgs/${ORG}/repos?type=public&per_page=100&sort=updated`),
): Promise<string[]> {
  if (offline) {
    return [...DEFAULT_REPOS];
  }
  const payload = await fetchReposPayload();
  const discovered = filterOrgRepos(payload);
  if (discovered.length === 0) {
    log('no public non-archived repos returned by GitHub API; falling back to DEFAULT_REPOS');
    return [...DEFAULT_REPOS];
  }
  log(`discovered ${discovered.length} public repo(s): ${discovered.join(', ')}`);
  return discovered;
}

export async function fetchIssues(
  offline: boolean,
  repos?: readonly string[],
): Promise<OrgIssue[]> {
  if (offline) {
    log('offline mode: using deterministic sample issues');
    return [...SAMPLE_ISSUES];
  }

  const targetRepos = repos ?? (await discoverOrgRepos(false));
  const groups: OrgIssue[][] = [];
  for (const repo of targetRepos) {
    for (const label of LABELS) {
      const query = new URLSearchParams({
        state: 'open',
        labels: label,
        per_page: '20',
        sort: 'updated',
        direction: 'desc',
      });
      const payload = await github(`/repos/${ORG}/${repo}/issues?${query.toString()}`);
      if (!Array.isArray(payload)) {
        throw new Error(`/repos/${ORG}/${repo}/issues: expected an array response`);
      }

      const issues: OrgIssue[] = [];
      for (const item of payload as GhIssue[]) {
        if (item.pull_request) continue;
        const labels = (item.labels ?? []).map(toLabel).filter(isLabel);
        if (labels.length === 0) continue;
        issues.push({
          repo,
          number: item.number,
          title: item.title,
          html_url: item.html_url,
          labels,
          updated_at: item.updated_at,
        });
      }
      groups.push(issues);
    }
  }

  return mergeIssues(groups);
}

const CORE_DISCUSSION_FIELDS = CORE_DISCUSSION_NUMBERS.map(
  (num) => `core_${num}: discussion(number: ${num}) {
        number
        title
        url
        closed
        locked
        updatedAt
        category { name }
      }`,
).join('\n      ');

const DISCUSSIONS_QUERY = `
  query($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      discussions(first: 50, states: [OPEN], orderBy: { field: UPDATED_AT, direction: DESC }) {
        nodes {
          number
          title
          url
          closed
          locked
          updatedAt
          category { name }
        }
      }
      pinnedDiscussions(first: 10) {
        nodes {
          discussion { number }
        }
      }
      ${CORE_DISCUSSION_FIELDS}
    }
  }
`;

export function collectDiscussionNodesFromGraphQl(
  repoData: NonNullable<NonNullable<GhDiscussionsGraphQlResponse['data']>['repository']>,
): OrgDiscussion[] {
  const pinnedSet = new Set<number>(
    (repoData.pinnedDiscussions?.nodes ?? [])
      .map((node) => node.discussion?.number)
      .filter((num): num is number => typeof num === 'number'),
  );

  const candidates: GhGraphQlDiscussionNode[] = [...(repoData.discussions?.nodes ?? [])];
  for (const num of CORE_DISCUSSION_NUMBERS) {
    const coreNode = repoData[`core_${num}`] as GhGraphQlDiscussionNode | null | undefined;
    if (coreNode && typeof coreNode.number === 'number') {
      candidates.push(coreNode);
    }
  }

  const openDiscussions: OrgDiscussion[] = [];
  for (const node of candidates) {
    if (node.closed) continue;
    openDiscussions.push({
      repo: DISCUSSION_REPO,
      number: node.number,
      title: node.title,
      url: canonicalDiscussionUrl(node.number),
      category: node.category?.name ?? '',
      updated_at: node.updatedAt,
      pinned: pinnedSet.has(node.number),
      locked: Boolean(node.locked),
    });
  }

  return selectDiscussions(openDiscussions);
}

export async function fetchDiscussions(offline: boolean): Promise<OrgDiscussion[]> {
  if (offline) {
    log('offline mode: using deterministic sample discussions');
    return selectDiscussions(SAMPLE_DISCUSSIONS);
  }

  const payload = await githubGraphQl<GhDiscussionsGraphQlResponse>(DISCUSSIONS_QUERY, {
    owner: ORG,
    name: DISCUSSION_REPO,
  });

  if (payload.errors && payload.errors.length > 0) {
    const messages = payload.errors.map((err) => err.message ?? 'unknown GraphQL error').join('; ');
    throw new Error(`GraphQL discussions query failed: ${messages}`);
  }

  const repoData = payload.data?.repository;
  if (!repoData) {
    return [];
  }

  return collectDiscussionNodesFromGraphQl(repoData);
}

export interface SyncOptions {
  dryRun: boolean;
  offline: boolean;
  root: string;
}

export async function syncProfile(options: SyncOptions): Promise<void> {
  const [issues, discussions] = await Promise.all([
    fetchIssues(options.offline),
    fetchDiscussions(options.offline),
  ]);
  log(`fetched ${discussions.length} open discussion(s) and ${issues.length} open issue(s)`);

  for (const target of TARGETS) {
    const file = resolve(options.root, target.file);
    const original = await readFile(file, 'utf8');
    const block = renderBlock(target.lang, issues, discussions);
    const updated = replaceBlock(original, block, target.file);

    if (options.dryRun) {
      console.log(`\n===== ${target.file} (dry-run) =====\n${block}\n`);
      continue;
    }

    if (updated === original) {
      log(`${target.file}: unchanged, skipped`);
      continue;
    }
    await writeFile(file, updated, 'utf8');
    log(`${target.file}: updated`);
  }
}

function parseArgs(argv: readonly string[]): { dryRun: boolean; offline: boolean } {
  const args = new Set(argv);
  return { dryRun: args.has('--dry-run'), offline: args.has('--offline') };
}

async function main(): Promise<void> {
  const { dryRun, offline } = parseArgs(process.argv.slice(2));
  await syncProfile({ dryRun, offline, root: ROOT });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    console.error(`[org-sync] failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
