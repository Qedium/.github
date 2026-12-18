#!/usr/bin/env node
/**
 * Qedium 组织级 CI 门禁分级刷新与新鲜度单源策略（零外部依赖，Node 24+ 原生运行）：
 * - 被可复用工作流 `.github/workflows/ci-refresh-open-prs.yml` 与各仓 PR 门禁共用；
 * - 只有当 base 分支上改动了 PR 实际会触发的 CI/CD 门禁，且在途 PR 属于受影响的分类、
 *   非草稿、非跨仓 fork、无合并冲突、未打阻塞标签（`status:blocked` / `do-not-merge`）
 *   且未处于 `Blocked by` / `Depends on` 循环依赖中时，才触发刷新或提醒。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export type GateScope = 'all' | 'docs' | 'code';

export const GATE_SCOPE_ORDER: readonly GateScope[] = ['all', 'docs', 'code'];

export const BLOCKER_LABELS: readonly string[] = ['status:blocked', 'do-not-merge'];

const BLOCKER_LABEL_SET = new Set(BLOCKER_LABELS.map((label) => label.toLowerCase()));

const ZERO_SHA_RE = /^0+$/;

const FENCED_CODE_BLOCK_RE =
  /(^|\r?\n)[ \t]*(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?(?:\r?\n[ \t]*\2[ \t]*(?=\r?\n|$)|$)/g;
const BLOCKING_CLAUSE_RE =
  /\b(?:blocked\s+by|depends\s+on)\b\s*:?\s*((?:#[0-9]+(?:\s*(?:,|&|\band\b)\s*#[0-9]+)*))/gi;
const ISSUE_NUMBER_RE = /#([0-9]+)\b/g;

const ALL_SCOPE_EXACT = new Set([
  '.github/workflows/ci.yml',
  '.github/workflows/codeql.yml',
  '.github/workflows/pr-governance.yml',
  'scripts/pr-refresh-policy.ts',
  'scripts/pr-refresh-policy.mjs',
  'scripts/check-pr-body.ts',
  'scripts/check-pr-body.mjs',
  'scripts/check-actions-runtime.ts',
  'scripts/check-actions-runtime.mjs',
  'scripts/detect-changes.mjs',
]);

const DOCS_SCOPE_EXACT = new Set(['scripts/verify-docs.ts', 'scripts/verify-docs.mjs']);

const CODE_SCOPE_EXACT = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'tsconfig.json',
  'eslint.config.mjs',
  'eslint.config.js',
  'vitest.config.ts',
  'lakefile.lean',
  'lakefile.toml',
  'lean-toolchain',
  'Cargo.toml',
  'Makefile',
]);

export interface GateClassification {
  readonly scopes: readonly GateScope[];
  readonly gateFiles: readonly string[];
}

export interface PrClassification {
  readonly category: string;
  readonly scopes: readonly GateScope[];
}

export interface RefreshDecision {
  readonly shouldRefresh: boolean;
  readonly reason: string;
  readonly category: string;
  readonly matchedScopes: readonly GateScope[];
  readonly gateScopes: readonly GateScope[];
  readonly matchedGateFiles: readonly string[];
}

export interface DependencyPrInput {
  readonly number: number;
  readonly body?: string | null;
  readonly isDraft?: boolean;
}

export interface DependencyCycle {
  readonly nodes: readonly number[];
  readonly display: string;
  readonly key: string;
}

export interface CycleAffectedPr {
  readonly number: number;
  readonly isDraft: boolean;
  readonly cycles: readonly string[];
  readonly marker: string;
}

export interface DependencyCycleReport {
  readonly cycles: readonly DependencyCycle[];
  readonly affectedPrs: readonly CycleAffectedPr[];
}

/**
 * 解析 PR 正文中的 `Blocked by #N` / `Depends on #N` 依赖编号（大小写不敏感、支持多行、忽略 Markdown 围栏代码块）。
 */
export function parseBlockedByRefs(body: string): number[] {
  const cleaned = body.replace(FENCED_CODE_BLOCK_RE, '$1');
  const nums = new Set<number>();
  for (const clauseMatch of cleaned.matchAll(BLOCKING_CLAUSE_RE)) {
    const refList = clauseMatch[1] ?? '';
    for (const numMatch of refList.matchAll(ISSUE_NUMBER_RE)) {
      const n = Number.parseInt(numMatch[1] ?? '', 10);
      if (Number.isSafeInteger(n) && n > 0) nums.add(n);
    }
  }
  return [...nums].sort((a, b) => a - b);
}

/**
 * 在开放 PR 集合中构建有向依赖图并执行对称 DFS 环检测（含自环、二元环与多元环）。
 * 每个环按最小 PR 编号旋转归一化并去重；所有参与任意环的 PR 均被对称收录并生成确定性去重标记。
 */
export function detectDependencyCycles(prs: readonly DependencyPrInput[]): DependencyCycleReport {
  const openPrMap = new Map<number, { readonly number: number; readonly isDraft: boolean }>();
  const rawBodies = new Map<number, string>();

  for (const pr of prs) {
    if (!Number.isSafeInteger(pr.number) || pr.number <= 0) continue;
    openPrMap.set(pr.number, {
      number: pr.number,
      isDraft: Boolean(pr.isDraft),
    });
    rawBodies.set(pr.number, typeof pr.body === 'string' ? pr.body : '');
  }

  const openPrNumbers = [...openPrMap.keys()].sort((a, b) => a - b);
  const adj = new Map<number, readonly number[]>();
  const revAdj = new Map<number, number[]>();

  for (const num of openPrNumbers) {
    revAdj.set(num, []);
  }

  for (const num of openPrNumbers) {
    const targets = parseBlockedByRefs(rawBodies.get(num) ?? '').filter((target) =>
      openPrMap.has(target),
    );
    adj.set(num, targets);
    for (const target of targets) {
      revAdj.get(target)?.push(num);
    }
  }

  const cycleMap = new Map<string, DependencyCycle>();

  const recordCycle = (nodes: readonly number[]): void => {
    if (nodes.length === 0) return;
    let minIdx = 0;
    for (let i = 1; i < nodes.length; i += 1) {
      if ((nodes[i] ?? 0) < (nodes[minIdx] ?? 0)) {
        minIdx = i;
      }
    }
    const rotated = [...nodes.slice(minIdx), ...nodes.slice(0, minIdx)];
    const key = rotated.join('-');
    if (cycleMap.has(key)) return;
    const first = rotated[0];
    if (first === undefined) return;
    const display = [...rotated, first].map((n) => `#${n}`).join(' -> ');
    cycleMap.set(key, { nodes: rotated, display, key });
  };

  for (const start of openPrNumbers) {
    // Reverse BFS restricted to nodes >= start to prune branches that cannot return to start.
    const canReachStart = new Set<number>([start]);
    const queue: number[] = [start];
    for (let qi = 0; qi < queue.length; qi += 1) {
      const curr = queue[qi];
      if (curr === undefined) continue;
      for (const prev of revAdj.get(curr) ?? []) {
        if (prev >= start && !canReachStart.has(prev)) {
          canReachStart.add(prev);
          queue.push(prev);
        }
      }
    }

    const startTargets = adj.get(start) ?? [];
    if (
      !startTargets.some(
        (target) => target === start || (target > start && canReachStart.has(target)),
      )
    ) {
      continue;
    }

    const path: number[] = [start];
    const inPath = new Set<number>([start]);

    const dfs = (curr: number): void => {
      for (const next of adj.get(curr) ?? []) {
        if (next === start) {
          recordCycle(path);
        } else if (next > start && canReachStart.has(next) && !inPath.has(next)) {
          inPath.add(next);
          path.push(next);
          dfs(next);
          path.pop();
          inPath.delete(next);
        }
      }
    };

    dfs(start);
  }

  const cycles = [...cycleMap.values()].sort((a, b) => {
    const len = Math.min(a.nodes.length, b.nodes.length);
    for (let i = 0; i < len; i += 1) {
      const diff = (a.nodes[i] ?? 0) - (b.nodes[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return a.nodes.length - b.nodes.length;
  });

  const prCyclesMap = new Map<number, DependencyCycle[]>();
  for (const cycle of cycles) {
    for (const num of cycle.nodes) {
      const list = prCyclesMap.get(num);
      if (list) {
        list.push(cycle);
      } else {
        prCyclesMap.set(num, [cycle]);
      }
    }
  }

  const affectedPrs: CycleAffectedPr[] = [...prCyclesMap.keys()]
    .sort((a, b) => a - b)
    .map((num) => {
      const prCycles = prCyclesMap.get(num) ?? [];
      const keys = prCycles.map((c) => c.key).sort();
      return {
        number: num,
        isDraft: openPrMap.get(num)?.isDraft ?? false,
        cycles: prCycles.map((c) => c.display),
        marker: `<!-- dep-cycle:${keys.join(',')} -->`,
      };
    });

  return { cycles, affectedPrs };
}

/**
 * 返回某个 base 分支变更文件路径影响的 PR 门禁作用域；返回 null 表示不属于 PR 级门禁。
 */
export function scopeForGateFile(filePath: string): GateScope | null {
  const clean = filePath.trim();
  if (!clean) return null;
  if (ALL_SCOPE_EXACT.has(clean) || clean.startsWith('.github/actions/')) {
    return 'all';
  }
  if (DOCS_SCOPE_EXACT.has(clean)) {
    return 'docs';
  }
  if (
    CODE_SCOPE_EXACT.has(clean) ||
    (clean.startsWith('scripts/verify-') && (clean.endsWith('.ts') || clean.endsWith('.mjs')))
  ) {
    return 'code';
  }
  return null;
}

/**
 * 归纳本次 base 提交中真正影响 PR 门禁的文件与作用域集合。
 */
export function classifyGateFiles(files: readonly string[]): GateClassification {
  const scopes = new Set<GateScope>();
  const gateFiles: string[] = [];
  const unique = [...new Set(files.map((f) => f.trim()).filter(Boolean))].sort();
  for (const file of unique) {
    const scope = scopeForGateFile(file);
    if (!scope) continue;
    scopes.add(scope);
    gateFiles.push(file);
  }
  return {
    scopes: GATE_SCOPE_ORDER.filter((s) => scopes.has(s)),
    gateFiles,
  };
}

const isDocFile = (filePath: string): boolean =>
  filePath.endsWith('.md') || filePath.startsWith('docs/') || filePath.startsWith('profile/');

const isWorkflowFile = (filePath: string): boolean => filePath.startsWith('.github/');

/**
 * 按 PR 修改的文件分类，并计算该 PR 订阅了哪些门禁作用域。
 */
export function classifyPrForRefresh(prFiles: readonly string[]): PrClassification {
  const cleanFiles = [...new Set(prFiles.map((f) => f.trim()).filter(Boolean))].sort();
  if (cleanFiles.length === 0) {
    return { category: 'empty', scopes: ['all'] };
  }

  const docsOnly = cleanFiles.every(isDocFile);
  const workflowsOnly = cleanFiles.every(isWorkflowFile);

  let category = 'code';
  if (docsOnly) category = 'docs-only';
  else if (workflowsOnly) category = 'workflows-only';

  const scopes = new Set<GateScope>(['all']);
  if (
    docsOnly ||
    workflowsOnly ||
    cleanFiles.some((f) => isDocFile(f) || isWorkflowFile(f) || f.startsWith('scripts/'))
  ) {
    scopes.add('docs');
  }
  if (!docsOnly) {
    scopes.add('code');
  }

  return {
    category,
    scopes: GATE_SCOPE_ORDER.filter((s) => scopes.has(s)),
  };
}

/**
 * 解析命令行传入的 `--labels`（逗号分隔）与 `--labels-json`（字符串数组或 `{name}` 对象数组）。
 */
export function parseLabelsArg(labelsCsv?: string, labelsJson?: string): string[] {
  const result = new Set<string>();
  if (labelsCsv) {
    for (const part of labelsCsv.split(',')) {
      const clean = part.trim();
      if (clean) result.add(clean);
    }
  }
  if (labelsJson) {
    try {
      const parsed: unknown = JSON.parse(labelsJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') {
            const clean = item.trim();
            if (clean) result.add(clean);
          } else if (
            item !== null &&
            typeof item === 'object' &&
            'name' in item &&
            typeof (item as { name?: unknown }).name === 'string'
          ) {
            const clean = (item as { name: string }).name.trim();
            if (clean) result.add(clean);
          }
        }
      }
    } catch {
      // Ignore malformed JSON labels input rather than crashing evaluation.
    }
  }
  return [...result];
}

export interface EvaluatePrRefreshParams {
  readonly gateFiles: readonly string[];
  readonly prFiles: readonly string[];
  readonly isDraft?: boolean;
  readonly isCrossRepository?: boolean;
  readonly mergeable?: string;
  readonly labels?: readonly string[];
}

/**
 * 综合 PR 状态（跨仓 / 草稿 / 冲突 / 阻塞标签）与门禁作用域交集，判定是否需要同步并重跑。
 */
export function evaluatePrRefresh({
  gateFiles,
  prFiles,
  isDraft = false,
  isCrossRepository = false,
  mergeable = 'MERGEABLE',
  labels = [],
}: EvaluatePrRefreshParams): RefreshDecision {
  const pr = classifyPrForRefresh(prFiles);
  const gate = classifyGateFiles(gateFiles);

  if (isCrossRepository) {
    return {
      shouldRefresh: false,
      reason: 'cross-repo',
      category: pr.category,
      matchedScopes: [],
      gateScopes: gate.scopes,
      matchedGateFiles: [],
    };
  }
  if (isDraft) {
    return {
      shouldRefresh: false,
      reason: 'draft',
      category: pr.category,
      matchedScopes: [],
      gateScopes: gate.scopes,
      matchedGateFiles: [],
    };
  }
  if (mergeable.toUpperCase() === 'CONFLICTING') {
    return {
      shouldRefresh: false,
      reason: 'conflicting',
      category: pr.category,
      matchedScopes: [],
      gateScopes: gate.scopes,
      matchedGateFiles: [],
    };
  }
  if (labels.some((label) => BLOCKER_LABEL_SET.has(label.trim().toLowerCase()))) {
    return {
      shouldRefresh: false,
      reason: 'blocked-label',
      category: pr.category,
      matchedScopes: [],
      gateScopes: gate.scopes,
      matchedGateFiles: [],
    };
  }
  if (gate.scopes.length === 0) {
    return {
      shouldRefresh: false,
      reason: 'no-pr-gate-change',
      category: pr.category,
      matchedScopes: [],
      gateScopes: [],
      matchedGateFiles: [],
    };
  }

  const prScopeSet = new Set(pr.scopes);
  const matchedScopes = gate.scopes.filter((s) => prScopeSet.has(s));
  const matchedGateFiles = gate.gateFiles.filter((f) => {
    const scope = scopeForGateFile(f);
    return scope !== null && prScopeSet.has(scope);
  });

  if (matchedScopes.length === 0) {
    return {
      shouldRefresh: false,
      reason: 'category-unaffected',
      category: pr.category,
      matchedScopes: [],
      gateScopes: gate.scopes,
      matchedGateFiles: [],
    };
  }

  return {
    shouldRefresh: true,
    reason: 'gate-upgrade-matches-pr',
    category: pr.category,
    matchedScopes,
    gateScopes: gate.scopes,
    matchedGateFiles,
  };
}

function gitLines(args: readonly string[], cwd: string): string[] {
  try {
    const out = execFileSync('git', [...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return out ? out.split(/\r?\n/).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function parseFlags(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (!arg.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(arg, next);
      i += 1;
    } else {
      flags.set(arg, 'true');
    }
  }
  return flags;
}

function runCheckFreshness(flags: ReadonlyMap<string, string>, cwd: string): void {
  const head = flags.get('--head') ?? 'HEAD';
  const base = flags.get('--base') ?? 'origin/main';
  const mergeBaseLines = gitLines(['merge-base', base, head], cwd);
  const mergeBase = mergeBaseLines[0];
  if (!mergeBase) {
    console.log('门禁新鲜度检查：无法确定 merge-base，跳过。');
    return;
  }
  const mainChanged = gitLines(['diff', '--name-only', `${mergeBase}..${base}`], cwd);
  const prFiles = gitLines(['diff', '--name-only', `${mergeBase}..${head}`], cwd);

  const verdict = evaluatePrRefresh({ gateFiles: mainChanged, prFiles });
  if (verdict.shouldRefresh) {
    console.error(
      `::error::${base} 上升级了影响本 PR（分类: ${verdict.category}）的 CI/CD 门禁（${verdict.matchedScopes.join(', ')}：${verdict.matchedGateFiles.join(', ')}），请先合并或 rebase ${base}。`,
    );
    process.exit(1);
  }
  console.log(
    `门禁新鲜度通过（PR 分类: ${verdict.category}；未包含 ${verdict.gateScopes.join(', ') || 'none'} 中与之交叉的门禁变更）。`,
  );
}

function runShouldRefresh(flags: ReadonlyMap<string, string>, cwd: string): void {
  const gateBase = flags.get('--gate-base') ?? '';
  const gateHead = flags.get('--gate-head') ?? 'HEAD';
  const prHead = flags.get('--pr-head') ?? 'HEAD';
  const baseRef = flags.get('--base-ref') ?? 'origin/main';
  const isDraft = flags.get('--draft') === 'true';
  const isCrossRepository = flags.get('--cross-repo') === 'true';
  const mergeable = flags.get('--mergeable') ?? 'MERGEABLE';
  const labels = parseLabelsArg(flags.get('--labels'), flags.get('--labels-json'));

  const gateFiles =
    gateBase && !ZERO_SHA_RE.test(gateBase)
      ? gitLines(['diff', '--name-only', `${gateBase}..${gateHead}`], cwd)
      : gitLines(['show', '--pretty=', '--name-only', gateHead], cwd);

  const mergeBaseLines = gitLines(['merge-base', baseRef, prHead], cwd);
  const prFiles = mergeBaseLines[0]
    ? gitLines(['diff', '--name-only', `${mergeBaseLines[0]}..${prHead}`], cwd)
    : [];

  const verdict = evaluatePrRefresh({
    gateFiles,
    prFiles,
    isDraft,
    isCrossRepository,
    mergeable,
    labels,
  });
  console.log(JSON.stringify(verdict));
}

function runDetectCycles(flags: ReadonlyMap<string, string>): void {
  const raw = flags.get('--prs-json') ?? readFileSync(0, 'utf8');
  const trimmed = raw.trim();
  if (!trimmed) {
    console.log(JSON.stringify({ cycles: [], affectedPrs: [] }));
    return;
  }
  const parsed: unknown = JSON.parse(trimmed);
  if (!Array.isArray(parsed)) {
    throw new Error('Expected JSON array of PR objects for --detect-cycles');
  }
  const prs: DependencyPrInput[] = [];
  for (const item of parsed) {
    if (item === null || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.number !== 'number') continue;
    prs.push({
      number: record.number,
      body: typeof record.body === 'string' ? record.body : undefined,
      isDraft: Boolean(record.isDraft),
    });
  }
  console.log(JSON.stringify(detectDependencyCycles(prs)));
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  const flags = parseFlags(process.argv.slice(2));
  const cwd = process.cwd();
  if (flags.has('--check-freshness')) {
    runCheckFreshness(flags, cwd);
  } else if (flags.has('--should-refresh')) {
    runShouldRefresh(flags, cwd);
  } else if (flags.has('--detect-cycles')) {
    runDetectCycles(flags);
  } else {
    console.error(
      'Usage: pr-refresh-policy.ts --check-freshness | --should-refresh | --detect-cycles',
    );
    process.exit(2);
  }
}
