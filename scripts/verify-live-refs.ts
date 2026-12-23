#!/usr/bin/env node
/**
 * Qedium 跨仓实时 README ↔ Discussions / Issues 联动核验门禁（零外部依赖，Node 24+ 原生运行）：
 *
 * 检查全部四仓公开入口文档（本地 Qedium/.github + 远端 Qedium/lean-init-ide@main +
 * 远端 Qedium/lean4-wasm@main + 远端 Qedium/lean-techcore@main）：
 * 1. 文档中引用的每一条 `github.com/Qedium/<repo>/(issues|discussions)/<N>` 链接必须真实存在且处于 OPEN 状态；
 * 2. `lean-init-ide/.github/ISSUE_TEMPLATE/config.yml` 登记的编号 Discussions + 路线图 #74 必须全部 OPEN，
 *    且在主仓双语 README / CONTRIBUTING 以及组织双语主页 `profile/README*.md` 均有对应入口；
 * 3. 线上开放中的 Discussions 正文不得残留旧组织名 `lean-online`；
 * 4. 所有核心/置顶 Discussions（`#3`/`#74`/`#75`/`#154`/`#155`、所有 `pinnedDiscussions` 与 `config.yml` 登记帖）
 *    必须遵循国际社区友好的「顶部纯英文正文 + `<details><summary>简体中文</summary>...</details>` 折叠多语种块」规范。
 *
 * Usage:
 *   GITHUB_TOKEN=<token> node scripts/verify-live-refs.ts
 */

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const ORG = 'Qedium';
export const LEGACY_ORG_NAME = 'lean-online';
export const ROADMAP_DISCUSSION_NUMBER = 74;
export const CORE_BILINGUAL_DISCUSSIONS: ReadonlySet<number> = new Set([3, 74, 75, 154, 155]);

const ZH_DETAILS_RE = /<details>\s*<summary>\s*简体中文\s*<\/summary>([\s\S]*?)<\/details>/i;
const CJK_RE = /[\u4e00-\u9fff]/;
const ENGLISH_WORD_RE = /[A-Za-z]{4,}/;
const MIN_LEAD_LENGTH = 40;
const MIN_ZH_CHARS = 10;

export type RefKind = 'issues' | 'discussions';

export interface GitHubRef {
  readonly repo: string;
  readonly kind: RefKind;
  readonly number: number;
  readonly url: string;
}

export interface AuditedDocument {
  readonly id: string;
  readonly content: string;
}

export interface LiveRefState {
  readonly exists: boolean;
  readonly open: boolean;
  readonly title?: string;
}

export interface LiveDiscussionSummary {
  readonly number: number;
  readonly title: string;
  readonly closed: boolean;
  readonly body: string;
  readonly pinned?: boolean;
}

export interface RemoteDocSpec {
  readonly repo: string;
  readonly ref: string;
  readonly path: string;
}

export const LOCAL_AUDIT_DOCS = [
  'profile/README.md',
  'profile/README.zh-CN.md',
  'SUPPORT.md',
] as const;

export const REMOTE_AUDIT_DOCS: readonly RemoteDocSpec[] = [
  { repo: 'lean-init-ide', ref: 'main', path: 'README.md' },
  { repo: 'lean-init-ide', ref: 'main', path: 'README.zh-CN.md' },
  { repo: 'lean-init-ide', ref: 'main', path: 'CONTRIBUTING.md' },
  { repo: 'lean-init-ide', ref: 'main', path: 'CONTRIBUTING.en.md' },
  { repo: 'lean-init-ide', ref: 'main', path: 'AGENTS.md' },
  { repo: 'lean-init-ide', ref: 'main', path: '.github/ISSUE_TEMPLATE/config.yml' },
  { repo: 'lean4-wasm', ref: 'main', path: 'README.md' },
  { repo: 'lean4-wasm', ref: 'main', path: '.github/ISSUE_TEMPLATE/config.yml' },
  { repo: 'lean-techcore', ref: 'main', path: 'README.md' },
];

const COVERAGE_DOC_IDS = [
  'lean-init-ide:README.md',
  'lean-init-ide:README.zh-CN.md',
  'lean-init-ide:CONTRIBUTING.md',
  'lean-init-ide:CONTRIBUTING.en.md',
  '.github:profile/README.md',
  '.github:profile/README.zh-CN.md',
] as const;

const stripCodeFences = (text: string): string => text.replace(/```[\s\S]*?```/g, '');

export function refKey(ref: Pick<GitHubRef, 'repo' | 'kind' | 'number'>): string {
  return `${ref.repo}/${ref.kind}/${ref.number}`;
}

export function extractGitHubRefs(content: string): GitHubRef[] {
  const prose = stripCodeFences(content);
  const seen = new Map<string, GitHubRef>();
  const re = /https:\/\/github\.com\/Qedium\/([A-Za-z0-9_.-]+)\/(issues|discussions)\/(\d+)\b/g;

  for (const match of prose.matchAll(re)) {
    const repo = match[1] ?? '';
    const kind = (match[2] ?? 'issues') as RefKind;
    const number = Number(match[3]);
    if (!repo || !Number.isInteger(number)) continue;
    const url = `https://github.com/${ORG}/${repo}/${kind}/${number}`;
    const ref: GitHubRef = { repo, kind, number, url };
    seen.set(refKey(ref), ref);
  }

  return [...seen.values()].sort((a, b) => refKey(a).localeCompare(refKey(b)));
}

export function validateBilingualDiscussionBody(discussion: LiveDiscussionSummary): string[] {
  const errors: string[] = [];
  const label = `Discussion #${discussion.number} (${discussion.title})`;
  const match = ZH_DETAILS_RE.exec(discussion.body);

  if (!match) {
    errors.push(`${label}: 缺少 <details><summary>简体中文</summary>...</details> 折叠多语种块`);
    return errors;
  }

  const firstDetailsIdx = discussion.body.search(/<details>/i);
  const lead = (firstDetailsIdx >= 0 ? discussion.body.slice(0, firstDetailsIdx) : '').trim();
  const leadProse = stripCodeFences(lead);

  if (leadProse.length < MIN_LEAD_LENGTH || !ENGLISH_WORD_RE.test(leadProse)) {
    errors.push(`${label}: 顶部缺少面向国际社区的完整英文正文`);
  }
  if (CJK_RE.test(leadProse)) {
    errors.push(
      `${label}: <details> 折叠块之前的顶部英文正文混入了中文字符，请将中文统一放入 <details><summary>简体中文</summary> 折叠块`,
    );
  }

  const zhInner = match[1] ?? '';
  const zhChars = zhInner.match(/[\u4e00-\u9fff]/g) ?? [];
  if (zhChars.length < MIN_ZH_CHARS) {
    errors.push(`${label}: <details><summary>简体中文</summary> 折叠块内容为空或过短`);
  }

  return errors;
}

export function evaluateLiveAudit(
  docs: readonly AuditedDocument[],
  states: ReadonlyMap<string, LiveRefState>,
  liveDiscussions: readonly LiveDiscussionSummary[],
): string[] {
  const errors: string[] = [];
  const docById = new Map(docs.map((doc) => [doc.id, doc]));
  const bilingualRequired = new Set<number>(CORE_BILINGUAL_DISCUSSIONS);

  for (const doc of docs) {
    for (const ref of extractGitHubRefs(doc.content)) {
      const key = refKey(ref);
      const state = states.get(key);
      if (!state || !state.exists) {
        errors.push(`${doc.id}: 引用了不存在的链接 ${ref.url}`);
      } else if (!state.open) {
        const label = state.title ? ` (${state.title})` : '';
        errors.push(`${doc.id}: 引用了已关闭的 ${ref.kind} ${ref.url}${label}`);
      }
    }
  }

  const issueConfig = docById.get('lean-init-ide:.github/ISSUE_TEMPLATE/config.yml');
  if (issueConfig) {
    const requiredDiscussions = new Set<number>([ROADMAP_DISCUSSION_NUMBER]);
    for (const ref of extractGitHubRefs(issueConfig.content)) {
      if (ref.repo === 'lean-init-ide' && ref.kind === 'discussions') {
        requiredDiscussions.add(ref.number);
        bilingualRequired.add(ref.number);
      }
    }

    for (const number of [...requiredDiscussions].sort((a, b) => a - b)) {
      const url = `https://github.com/${ORG}/lean-init-ide/discussions/${number}`;
      const state = states.get(`lean-init-ide/discussions/${number}`);
      if (!state || !state.exists || !state.open) {
        errors.push(`SSOT Discussion #${number} (${url}) 未处于 OPEN 状态`);
      }
      for (const docId of COVERAGE_DOC_IDS) {
        const doc = docById.get(docId);
        if (!doc) continue;
        const refs = new Set(extractGitHubRefs(doc.content).map((entry) => entry.url));
        if (!refs.has(url)) {
          errors.push(`${docId}: 缺少核心开放 Discussion 入口 ${url}`);
        }
      }
    }
  }

  for (const discussion of liveDiscussions) {
    if (discussion.closed) continue;
    if (discussion.body.includes(LEGACY_ORG_NAME) || discussion.title.includes(LEGACY_ORG_NAME)) {
      errors.push(
        `Discussion #${discussion.number} (${discussion.title}): 线上正文或标题残留旧组织名 \`${LEGACY_ORG_NAME}\``,
      );
    }
    if (discussion.pinned || bilingualRequired.has(discussion.number)) {
      errors.push(...validateBilingualDiscussionBody(discussion));
    }
  }

  return errors;
}

async function fetchGithubJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const token = process.env.GITHUB_TOKEN?.trim();
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Qedium-live-ref-audit',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`${url} -> ${response.status} ${response.statusText} ${body.slice(0, 200)}`);
  }
  return (await response.json()) as T;
}

async function fetchRemoteText(spec: RemoteDocSpec): Promise<AuditedDocument> {
  const apiUrl = `https://api.github.com/repos/${ORG}/${spec.repo}/contents/${spec.path}?ref=${encodeURIComponent(spec.ref)}`;
  const payload = await fetchGithubJson<{ content?: string; encoding?: string }>(apiUrl);
  if (typeof payload.content !== 'string' || payload.encoding !== 'base64') {
    throw new Error(`${spec.repo}:${spec.path}: unexpected GitHub contents response`);
  }
  return {
    id: `${spec.repo}:${spec.path}`,
    content: Buffer.from(payload.content, 'base64').toString('utf8'),
  };
}

interface BatchGraphQlResponse {
  data?: Record<
    string,
    | {
        discussions?: {
          nodes?: Array<{
            number: number;
            title: string;
            closed: boolean;
            body: string;
          }>;
        };
        pinnedDiscussions?: {
          nodes?: Array<{ discussion?: { number?: number } | null }>;
        };
        [alias: string]: unknown;
      }
    | undefined
  >;
  errors?: Array<{ message?: string }>;
}

async function queryLiveStates(refs: readonly GitHubRef[]): Promise<{
  states: Map<string, LiveRefState>;
  liveDiscussions: LiveDiscussionSummary[];
}> {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error('GITHUB_TOKEN is required to run live Discussions/Issues verification');
  }

  const byRepo = new Map<string, GitHubRef[]>();
  for (const ref of refs) {
    const list = byRepo.get(ref.repo) ?? [];
    list.push(ref);
    byRepo.set(ref.repo, list);
  }
  if (!byRepo.has('lean-init-ide')) {
    byRepo.set('lean-init-ide', []);
  }

  const repoFragments: string[] = [];
  const aliasMap = new Map<string, { repoAlias: string; ref: GitHubRef }>();

  let repoIndex = 0;
  for (const [repo, repoRefs] of byRepo.entries()) {
    const repoAlias = `r${repoIndex++}`;
    const fields: string[] = [];
    if (repo === 'lean-init-ide') {
      fields.push(
        'discussions(first: 30, states: [OPEN]) { nodes { number title closed body } }',
        'pinnedDiscussions(first: 10) { nodes { discussion { number } } }',
      );
    }
    repoRefs.forEach((ref, idx) => {
      const alias = `f${idx}`;
      aliasMap.set(`${repoAlias}:${alias}`, { repoAlias, ref });
      if (ref.kind === 'issues') {
        fields.push(`${alias}: issue(number: ${ref.number}) { state title }`);
      } else {
        fields.push(`${alias}: discussion(number: ${ref.number}) { closed title }`);
      }
    });
    repoFragments.push(
      `${repoAlias}: repository(owner: "${ORG}", name: "${repo}") { ${fields.join(' ')} }`,
    );
  }

  const query = `query { ${repoFragments.join('\n')} }`;
  const response = await fetchGithubJson<BatchGraphQlResponse>('https://api.github.com/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });

  if (!response.data) {
    const msg = (response.errors ?? []).map((e) => e.message ?? 'unknown').join('; ');
    throw new Error(`GraphQL batch query failed: ${msg}`);
  }

  const states = new Map<string, LiveRefState>();
  const liveDiscussions: LiveDiscussionSummary[] = [];

  for (const repoNode of Object.values(response.data)) {
    const pinnedNumbers = new Set<number>(
      (repoNode?.pinnedDiscussions?.nodes ?? [])
        .map((node) => node.discussion?.number)
        .filter((num): num is number => typeof num === 'number'),
    );
    if (repoNode?.discussions?.nodes) {
      for (const d of repoNode.discussions.nodes) {
        liveDiscussions.push({
          number: d.number,
          title: d.title,
          closed: d.closed,
          body: d.body,
          pinned: pinnedNumbers.has(d.number),
        });
      }
    }
  }

  for (const [compound, { repoAlias, ref }] of aliasMap.entries()) {
    const alias = compound.split(':')[1] ?? '';
    const repoNode = response.data[repoAlias];
    const item = repoNode?.[alias] as
      { state?: string; closed?: boolean; title?: string } | null | undefined;

    if (!item) {
      states.set(refKey(ref), { exists: false, open: false });
    } else if (ref.kind === 'issues') {
      states.set(refKey(ref), {
        exists: true,
        open: item.state === 'OPEN',
        title: item.title,
      });
    } else {
      states.set(refKey(ref), {
        exists: true,
        open: item.closed === false,
        title: item.title,
      });
    }
  }

  return { states, liveDiscussions };
}

export async function runLiveVerification(rootDir: string): Promise<string[]> {
  const localDocs: AuditedDocument[] = await Promise.all(
    LOCAL_AUDIT_DOCS.map(async (relPath) => ({
      id: `.github:${relPath}`,
      content: await readFile(resolve(rootDir, relPath), 'utf8'),
    })),
  );
  const remoteDocs = await Promise.all(REMOTE_AUDIT_DOCS.map(fetchRemoteText));
  const allDocs = [...localDocs, ...remoteDocs];

  const uniqueRefs = new Map<string, GitHubRef>();
  for (const doc of allDocs) {
    for (const ref of extractGitHubRefs(doc.content)) {
      uniqueRefs.set(refKey(ref), ref);
    }
  }
  const roadmapRef: GitHubRef = {
    repo: 'lean-init-ide',
    kind: 'discussions',
    number: ROADMAP_DISCUSSION_NUMBER,
    url: `https://github.com/${ORG}/lean-init-ide/discussions/${ROADMAP_DISCUSSION_NUMBER}`,
  };
  uniqueRefs.set(refKey(roadmapRef), roadmapRef);

  const { states, liveDiscussions } = await queryLiveStates([...uniqueRefs.values()]);
  return evaluateLiveAudit(allDocs, states, liveDiscussions);
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  runLiveVerification(ROOT)
    .then((errors) => {
      if (errors.length > 0) {
        console.error(`verify-live-refs: 发现 ${errors.length} 处跨仓实时漂移`);
        for (const error of errors) console.error(`  - ${error}`);
        process.exit(1);
      }
      console.log('verify-live-refs: 跨仓 README ↔ Discussions / Issues 实时联动校验通过');
    })
    .catch((error: unknown) => {
      console.error(
        `verify-live-refs: 执行失败: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exit(1);
    });
}
