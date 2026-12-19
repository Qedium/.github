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

export const BLOCKER_LABELS: readonly string[] = [
  'review:deep',
  'impact:tcb',
  'human:architecture',
  'status:blocked',
  'do-not-merge',
];

export const READY_ISSUE_EXEMPT_BRANCHES: ReadonlySet<string> = new Set([
  'chore/sync-cross-repo-pins',
]);

export const PIN_SYNC_EXEMPT_PR_LABELS: ReadonlySet<string> = new Set([
  'review:deep',
  'impact:tcb',
]);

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
  readonly headRefName?: string;
  readonly baseRefName?: string;
  readonly defaultBranch?: string;
}

export function findBlockingLabels(
  labels: readonly string[],
  headRefName?: string,
  baseRefName?: string,
  defaultBranch?: string,
): string[] {
  const head = (headRefName ?? '').trim();
  const base = baseRefName?.trim();
  const defBranch = (defaultBranch ?? '').trim() || 'main';
  const targetsDefaultBranch = base === undefined || base === '' || base === defBranch;
  const isPinSyncExempt = READY_ISSUE_EXEMPT_BRANCHES.has(head) && targetsDefaultBranch;

  const matched: string[] = [];
  for (const label of labels) {
    const normalized = label.trim().toLowerCase();
    if (!normalized) continue;
    if (!BLOCKER_LABEL_SET.has(normalized)) continue;
    if (isPinSyncExempt && PIN_SYNC_EXEMPT_PR_LABELS.has(normalized)) continue;
    matched.push(normalized);
  }
  return matched;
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
  headRefName,
  baseRefName,
  defaultBranch,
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
  if (findBlockingLabels(labels, headRefName, baseRefName, defaultBranch).length > 0) {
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

// =============================================================================
// Domino v2 Deterministic Concurrent Scheduler
// =============================================================================

export type DominoTier = 'docs_only' | 'leaf' | 'root';
export type LaneTier = 'root' | 'leaf';
export type CiRunState =
  'IN_PROGRESS' | 'QUEUED' | 'PENDING' | 'SUCCESS' | 'FAILURE' | 'UNKNOWN' | 'NONE';

const DOMINO_TIER_RANK: Readonly<Record<DominoTier, number>> = {
  docs_only: 0,
  leaf: 1,
  root: 2,
};

export interface CiRoutesLaneDef {
  readonly paths: readonly string[];
  readonly tier: LaneTier;
  readonly always: boolean;
}

export interface ParsedCiRoutes {
  readonly alwaysFullPaths: readonly string[];
  readonly knownTopLevelPaths: readonly string[];
  readonly lanes: Readonly<Record<string, CiRoutesLaneDef>>;
  readonly valid: boolean;
}

export interface DominoPrClassification {
  readonly tier: DominoTier;
  readonly lanes: readonly string[];
  readonly isDocsOnly: boolean;
  readonly reason: string;
}

export interface DominoPrCandidate {
  readonly number: number;
  readonly headRefName: string;
  readonly headRefOid?: string;
  readonly baseRefName?: string;
  readonly defaultBranch?: string;
  readonly isCrossRepository?: boolean;
  readonly isDraft?: boolean;
  readonly mergeable?: string;
  readonly labels?: readonly string[];
  readonly changedFiles: readonly string[];
  readonly isBehind: boolean;
  readonly ciState?: CiRunState;
  readonly inDependencyCycle?: boolean;
}

export interface DominoSelectedPr {
  readonly number: number;
  readonly headRefName: string;
  readonly headRefOid?: string;
  readonly tier: DominoTier;
  readonly lanes: readonly string[];
}

export interface DominoSkippedPr {
  readonly number: number;
  readonly reason: string;
  readonly tier?: DominoTier;
}

export interface DominoScheduleResult {
  readonly action: 'select' | 'root_in_flight_pause' | 'idle';
  readonly reason: string;
  readonly rootInFlightPrNumbers: readonly number[];
  readonly failoverIgnoredPrNumbers: readonly number[];
  readonly selected: readonly DominoSelectedPr[];
  readonly skipped: readonly DominoSkippedPr[];
}

function normalizePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
}

function globToRegExp(pattern: string): RegExp {
  const normalized = normalizePath(pattern);
  let regex = '^';
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i] ?? '';
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.+/)?';
          i += 3;
          continue;
        }
        regex += '.*';
        i += 2;
        continue;
      }
      regex += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      regex += '[^/]';
      i += 1;
      continue;
    }
    if (/[.+^${}()|[\]\\]/.test(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
    i += 1;
  }

  regex += '$';
  return new RegExp(regex);
}

function matchesAnyGlob(filePath: string, patterns: readonly string[]): boolean {
  const normalized = normalizePath(filePath);
  if (!normalized) return false;
  return patterns.some((pattern) => globToRegExp(pattern).test(normalized));
}

function topLevelSegment(filePath: string): string {
  const normalized = normalizePath(filePath);
  const slashIndex = normalized.indexOf('/');
  return slashIndex === -1 ? normalized : normalized.slice(0, slashIndex);
}

const INVALID_CI_ROUTES: ParsedCiRoutes = Object.freeze({
  alwaysFullPaths: [],
  knownTopLevelPaths: [],
  lanes: {},
  valid: false,
});

/**
 * 解析 `.github/ci-routes.json` 并执行 lane 硬分层：缺失/非法/不可读一律 fail-closed 为 `root`。
 */
export function parseCiRoutesManifest(raw: string | unknown | null | undefined): ParsedCiRoutes {
  if (raw === null || raw === undefined) return INVALID_CI_ROUTES;
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return INVALID_CI_ROUTES;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return INVALID_CI_ROUTES;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return INVALID_CI_ROUTES;
  const record = obj as Record<string, unknown>;
  const rawLanes = record.lanes;
  if (!rawLanes || typeof rawLanes !== 'object' || Array.isArray(rawLanes)) {
    return INVALID_CI_ROUTES;
  }

  const readStringArray = (value: unknown): string[] => {
    if (!Array.isArray(value)) return [];
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((s) => s.trim())
      .filter(Boolean);
  };

  const lanes: Record<string, CiRoutesLaneDef> = {};
  for (const [laneName, config] of Object.entries(rawLanes as Record<string, unknown>)) {
    if (Array.isArray(config) && config.every((item) => typeof item === 'string')) {
      lanes[laneName] = {
        paths: config.map((s) => s.trim()).filter(Boolean),
        tier: 'root',
        always: false,
      };
    } else if (
      config &&
      typeof config === 'object' &&
      !Array.isArray(config) &&
      'paths' in config &&
      Array.isArray((config as { readonly paths?: unknown }).paths) &&
      (config as { readonly paths: unknown[] }).paths.every((item) => typeof item === 'string')
    ) {
      const typed = config as {
        readonly paths: string[];
        readonly tier?: unknown;
        readonly always?: unknown;
      };
      const tier: LaneTier = typed.tier === 'leaf' ? 'leaf' : 'root';
      lanes[laneName] = {
        paths: typed.paths.map((s) => s.trim()).filter(Boolean),
        tier,
        always: Boolean(typed.always),
      };
    } else {
      return INVALID_CI_ROUTES;
    }
  }

  return {
    alwaysFullPaths: readStringArray(record.always_full_paths),
    knownTopLevelPaths: readStringArray(record.known_top_level_paths),
    lanes,
    valid: true,
  };
}

/**
 * 将单个 PR 变更文件集分类为 Domino v2 层级（`docs_only | leaf | root`）及命中的非全局 lanes。
 * `.github/**`、`ci-routes.json` 以及任何缺失/异常/未匹配情形一律 fail-closed 为 `root`。
 */
export function classifyPrDomino(
  prFiles: readonly string[],
  ciRoutes?: ParsedCiRoutes | null,
): DominoPrClassification {
  const cleanFiles = [...new Set(prFiles.map(normalizePath).filter(Boolean))].sort();
  if (cleanFiles.length === 0) {
    return { tier: 'root', lanes: [], isDocsOnly: false, reason: 'empty-files-fail-closed' };
  }

  const isRootControlPath = (file: string): boolean =>
    file.startsWith('.github/') || file === 'ci-routes.json' || file.endsWith('/ci-routes.json');

  const docsOnly = cleanFiles.every((file) => !isRootControlPath(file) && isDocFile(file));
  if (docsOnly) {
    return { tier: 'docs_only', lanes: [], isDocsOnly: true, reason: 'docs-only' };
  }

  if (cleanFiles.some(isRootControlPath)) {
    return {
      tier: 'root',
      lanes: [],
      isDocsOnly: false,
      reason: 'control-plane-root-path',
    };
  }

  if (!ciRoutes || !ciRoutes.valid) {
    return {
      tier: 'root',
      lanes: [],
      isDocsOnly: false,
      reason: 'ci-routes-missing-or-invalid-fail-closed',
    };
  }

  const matchedNonGlobalLanes: string[] = [];
  let hasRootLane = false;

  for (const [laneName, laneDef] of Object.entries(ciRoutes.lanes)) {
    if (laneDef.always) continue;
    const hit = cleanFiles.some((file) => matchesAnyGlob(file, laneDef.paths));
    if (!hit) continue;
    matchedNonGlobalLanes.push(laneName);
    if (laneDef.tier !== 'leaf') {
      hasRootLane = true;
    }
  }
  matchedNonGlobalLanes.sort();

  if (
    ciRoutes.alwaysFullPaths.length > 0 &&
    cleanFiles.some((file) => matchesAnyGlob(file, ciRoutes.alwaysFullPaths))
  ) {
    return {
      tier: 'root',
      lanes: matchedNonGlobalLanes,
      isDocsOnly: false,
      reason: 'always-full-path',
    };
  }

  if (ciRoutes.knownTopLevelPaths.length > 0) {
    const knownTop = new Set(
      ciRoutes.knownTopLevelPaths.map((entry) => normalizePath(entry).replace(/\/+$/, '')),
    );
    const hasUnknownTop = cleanFiles.some((file) => !knownTop.has(topLevelSegment(file)));
    if (hasUnknownTop) {
      return {
        tier: 'root',
        lanes: matchedNonGlobalLanes,
        isDocsOnly: false,
        reason: 'unknown-top-level-path',
      };
    }
  }

  if (hasRootLane) {
    return {
      tier: 'root',
      lanes: matchedNonGlobalLanes,
      isDocsOnly: false,
      reason: 'root-lane-matched',
    };
  }

  if (matchedNonGlobalLanes.length === 0) {
    return {
      tier: 'root',
      lanes: [],
      isDocsOnly: false,
      reason: 'no-lane-matched-fail-closed',
    };
  }

  return {
    tier: 'leaf',
    lanes: matchedNonGlobalLanes,
    isDocsOnly: false,
    reason: 'leaf-lanes-matched',
  };
}

/**
 * 将 GitHub `statusCheckRollup` 归一化为 Domino v2 所需的单一 CI 状态。
 */
export function normalizeCiStatusRollup(rollup: unknown): CiRunState {
  if (!Array.isArray(rollup) || rollup.length === 0) return 'NONE';

  let hasInProgress = false;
  let hasQueued = false;
  let hasPending = false;
  let allTerminalOk = true;

  for (const item of rollup) {
    if (!item || typeof item !== 'object') {
      allTerminalOk = false;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const status = String(rec.status ?? '')
      .trim()
      .toUpperCase();
    const conclusion = String(rec.conclusion ?? rec.state ?? '')
      .trim()
      .toUpperCase();

    if (
      conclusion === 'FAILURE' ||
      conclusion === 'ERROR' ||
      conclusion === 'TIMED_OUT' ||
      conclusion === 'CANCELLED' ||
      conclusion === 'ACTION_REQUIRED' ||
      conclusion === 'STARTUP_FAILURE'
    ) {
      return 'FAILURE';
    }

    if (status === 'IN_PROGRESS') {
      hasInProgress = true;
      allTerminalOk = false;
    } else if (status === 'QUEUED') {
      hasQueued = true;
      allTerminalOk = false;
    } else if (
      status === 'PENDING' ||
      status === 'WAITING' ||
      status === 'REQUESTED' ||
      conclusion === 'PENDING' ||
      conclusion === 'EXPECTED'
    ) {
      hasPending = true;
      allTerminalOk = false;
    } else if (conclusion !== 'SUCCESS' && conclusion !== 'NEUTRAL' && conclusion !== 'SKIPPED') {
      allTerminalOk = false;
    }
  }

  if (hasInProgress) return 'IN_PROGRESS';
  if (hasQueued) return 'QUEUED';
  if (hasPending) return 'PENDING';
  if (allTerminalOk) return 'SUCCESS';
  return 'UNKNOWN';
}

function isActiveCiState(state: CiRunState | undefined): boolean {
  return state === 'IN_PROGRESS' || state === 'QUEUED' || state === 'PENDING';
}

/**
 * Hand-Built Domino v2 Deterministic Concurrent Scheduler:
 * 1. Fast-first ordering: `(tierRank, prNumber)` with `docs_only=0 < leaf=1 < root=2`.
 * 2. Root in-flight protection: healthy `root` PR on latest base with active CI pauses refreshes.
 * 3. Head failure failover: failed/conflicting/draft/blocked/cycle PRs never stall the queue.
 * 4. Orthogonal leaf deterministic batching: greedily batch up to `maxLeafBatch` (default 3)
 *    `docs_only`/`leaf` PRs with pairwise disjoint files AND pairwise disjoint non-global lanes.
 *    `root` PRs strictly run with `batchSize = 1`.
 */
export function scheduleDominoBatch(options: {
  readonly prs: readonly DominoPrCandidate[];
  readonly ciRoutes?: ParsedCiRoutes | null;
  readonly maxLeafBatch?: number;
  readonly defaultBranch?: string;
}): DominoScheduleResult {
  const { prs, ciRoutes, defaultBranch } = options;
  const maxLeafBatch = Math.max(1, Math.floor(options.maxLeafBatch ?? 3));

  const rootInFlightPrNumbers: number[] = [];
  const failoverIgnoredPrNumbers: number[] = [];
  const skipped: DominoSkippedPr[] = [];
  const eligibleBehind: {
    readonly pr: DominoPrCandidate;
    readonly classification: DominoPrClassification;
    readonly cleanFiles: readonly string[];
  }[] = [];

  for (const pr of prs) {
    if (pr.isCrossRepository) {
      if (pr.isBehind) skipped.push({ number: pr.number, reason: 'cross-repo' });
      continue;
    }

    const blockedLabels = findBlockingLabels(
      pr.labels ?? [],
      pr.headRefName,
      pr.baseRefName,
      pr.defaultBranch ?? defaultBranch,
    );
    const isConflicting = (pr.mergeable ?? 'MERGEABLE').toUpperCase() === 'CONFLICTING';
    const isUnhealthy =
      Boolean(pr.isDraft) ||
      isConflicting ||
      Boolean(pr.inDependencyCycle) ||
      blockedLabels.length > 0;

    if (!pr.isBehind) {
      const classification = classifyPrDomino(pr.changedFiles, ciRoutes);
      if (isUnhealthy || pr.ciState === 'FAILURE') {
        failoverIgnoredPrNumbers.push(pr.number);
      } else if (classification.tier === 'root' && isActiveCiState(pr.ciState)) {
        rootInFlightPrNumbers.push(pr.number);
      }
      continue;
    }

    if (pr.isDraft) {
      skipped.push({ number: pr.number, reason: 'draft' });
      continue;
    }
    if (isConflicting) {
      skipped.push({ number: pr.number, reason: 'conflicting' });
      continue;
    }
    if (pr.inDependencyCycle) {
      skipped.push({ number: pr.number, reason: 'dependency-cycle' });
      continue;
    }
    if (blockedLabels.length > 0) {
      skipped.push({ number: pr.number, reason: 'blocked-label' });
      continue;
    }

    const cleanFiles = [...new Set(pr.changedFiles.map(normalizePath).filter(Boolean))].sort();
    const classification = classifyPrDomino(cleanFiles, ciRoutes);
    eligibleBehind.push({ pr, classification, cleanFiles });
  }

  rootInFlightPrNumbers.sort((a, b) => a - b);
  failoverIgnoredPrNumbers.sort((a, b) => a - b);

  if (rootInFlightPrNumbers.length > 0) {
    for (const item of eligibleBehind) {
      skipped.push({
        number: item.pr.number,
        reason: 'root_in_flight_pause',
        tier: item.classification.tier,
      });
    }
    return {
      action: 'root_in_flight_pause',
      reason: 'root_in_flight_pause',
      rootInFlightPrNumbers,
      failoverIgnoredPrNumbers,
      selected: [],
      skipped,
    };
  }

  if (eligibleBehind.length === 0) {
    return {
      action: 'idle',
      reason: 'no-eligible-behind-prs',
      rootInFlightPrNumbers,
      failoverIgnoredPrNumbers,
      selected: [],
      skipped,
    };
  }

  eligibleBehind.sort((a, b) => {
    const rankDiff =
      DOMINO_TIER_RANK[a.classification.tier] - DOMINO_TIER_RANK[b.classification.tier];
    if (rankDiff !== 0) return rankDiff;
    return a.pr.number - b.pr.number;
  });

  const first = eligibleBehind[0];
  if (!first) {
    return {
      action: 'idle',
      reason: 'no-eligible-behind-prs',
      rootInFlightPrNumbers,
      failoverIgnoredPrNumbers,
      selected: [],
      skipped,
    };
  }

  if (first.classification.tier === 'root') {
    for (const item of eligibleBehind.slice(1)) {
      skipped.push({
        number: item.pr.number,
        reason: 'root-single-batch',
        tier: item.classification.tier,
      });
    }
    return {
      action: 'select',
      reason: 'root-single-selected',
      rootInFlightPrNumbers,
      failoverIgnoredPrNumbers,
      selected: [
        {
          number: first.pr.number,
          headRefName: first.pr.headRefName,
          headRefOid: first.pr.headRefOid,
          tier: first.classification.tier,
          lanes: first.classification.lanes,
        },
      ],
      skipped,
    };
  }

  const selected: DominoSelectedPr[] = [];
  const usedFiles = new Set<string>();
  const usedLanes = new Set<string>();

  for (const item of eligibleBehind) {
    if (selected.length >= maxLeafBatch) {
      skipped.push({
        number: item.pr.number,
        reason: 'max-leaf-batch-reached',
        tier: item.classification.tier,
      });
      continue;
    }
    if (item.classification.tier === 'root') {
      skipped.push({
        number: item.pr.number,
        reason: 'deferred-root-behind-leaf-batch',
        tier: item.classification.tier,
      });
      continue;
    }
    if (item.cleanFiles.length === 0) {
      skipped.push({
        number: item.pr.number,
        reason: 'empty-changed-files',
        tier: item.classification.tier,
      });
      continue;
    }
    if (item.cleanFiles.some((f) => usedFiles.has(f))) {
      skipped.push({
        number: item.pr.number,
        reason: 'overlapping-files',
        tier: item.classification.tier,
      });
      continue;
    }
    if (item.classification.lanes.some((lane) => usedLanes.has(lane))) {
      skipped.push({
        number: item.pr.number,
        reason: 'overlapping-lanes',
        tier: item.classification.tier,
      });
      continue;
    }

    selected.push({
      number: item.pr.number,
      headRefName: item.pr.headRefName,
      headRefOid: item.pr.headRefOid,
      tier: item.classification.tier,
      lanes: item.classification.lanes,
    });
    for (const f of item.cleanFiles) usedFiles.add(f);
    for (const lane of item.classification.lanes) usedLanes.add(lane);
  }

  return {
    action: selected.length > 0 ? 'select' : 'idle',
    reason: selected.length > 0 ? 'orthogonal-leaf-batch-selected' : 'no-selectable-candidates',
    rootInFlightPrNumbers,
    failoverIgnoredPrNumbers,
    selected,
    skipped,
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
  const headRefName = flags.get('--head-ref');
  const defaultBranch = flags.get('--default-branch');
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
    headRefName,
    baseRefName: baseRef.replace(/^origin\//, ''),
    defaultBranch,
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

function readCiRoutesFile(filePath: string | undefined): ParsedCiRoutes {
  if (!filePath || !filePath.trim()) return INVALID_CI_ROUTES;
  try {
    return parseCiRoutesManifest(readFileSync(filePath.trim(), 'utf8'));
  } catch {
    return INVALID_CI_ROUTES;
  }
}

function runScheduleDomino(flags: ReadonlyMap<string, string>): void {
  const raw = flags.get('--prs-json') ?? readFileSync(0, 'utf8');
  const trimmed = raw.trim();
  const ciRoutes = readCiRoutesFile(flags.get('--ci-routes'));
  const maxLeafBatchRaw = Number.parseInt(flags.get('--max-leaf-batch') ?? '3', 10);
  const maxLeafBatch =
    Number.isFinite(maxLeafBatchRaw) && maxLeafBatchRaw > 0 ? maxLeafBatchRaw : 3;
  const defaultBranch = flags.get('--default-branch') ?? 'main';

  if (!trimmed) {
    console.log(
      JSON.stringify(scheduleDominoBatch({ prs: [], ciRoutes, maxLeafBatch, defaultBranch })),
    );
    return;
  }

  const parsed: unknown = JSON.parse(trimmed);
  if (!Array.isArray(parsed)) {
    throw new Error('Expected JSON array of PR candidate objects for --schedule-domino');
  }

  const prs: DominoPrCandidate[] = [];
  for (const item of parsed) {
    if (item === null || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.number !== 'number' || typeof rec.headRefName !== 'string') continue;

    const labels = Array.isArray(rec.labels)
      ? rec.labels
          .map((l) =>
            typeof l === 'string'
              ? l
              : l &&
                  typeof l === 'object' &&
                  'name' in l &&
                  typeof (l as { name?: unknown }).name === 'string'
                ? (l as { name: string }).name
                : '',
          )
          .filter(Boolean)
      : [];

    const changedFiles = Array.isArray(rec.changedFiles)
      ? rec.changedFiles.filter((f): f is string => typeof f === 'string')
      : [];

    const ciState: CiRunState =
      typeof rec.ciState === 'string'
        ? (rec.ciState.toUpperCase() as CiRunState)
        : normalizeCiStatusRollup(rec.statusCheckRollup);

    prs.push({
      number: rec.number,
      headRefName: rec.headRefName,
      headRefOid: typeof rec.headRefOid === 'string' ? rec.headRefOid : undefined,
      baseRefName: typeof rec.baseRefName === 'string' ? rec.baseRefName : undefined,
      defaultBranch: typeof rec.defaultBranch === 'string' ? rec.defaultBranch : defaultBranch,
      isCrossRepository: Boolean(rec.isCrossRepository),
      isDraft: Boolean(rec.isDraft),
      mergeable: typeof rec.mergeable === 'string' ? rec.mergeable : 'MERGEABLE',
      labels,
      changedFiles,
      isBehind: Boolean(rec.isBehind),
      ciState,
      inDependencyCycle: Boolean(rec.inDependencyCycle),
    });
  }

  console.log(JSON.stringify(scheduleDominoBatch({ prs, ciRoutes, maxLeafBatch, defaultBranch })));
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
  } else if (flags.has('--schedule-domino')) {
    runScheduleDomino(flags);
  } else {
    console.error(
      'Usage: pr-refresh-policy.ts --check-freshness | --should-refresh | --detect-cycles | --schedule-domino',
    );
    process.exit(2);
  }
}
