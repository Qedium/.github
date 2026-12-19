#!/usr/bin/env node
/**
 * Fail-closed eligibility policy for automatically enabling (or revoking) GitHub squash
 * auto-merge on low-risk, same-repo agent PRs (Node 24+ native TypeScript, zero external dependencies).
 *
 * Security & governance invariants:
 * 1. Never auto-merge fork/cross-repository PRs or draft PRs.
 * 2. Require head branch to match an explicit safe prefix allowlist (never `main` or `exp/*`).
 * 3. Hard-block when the PR carries `review:deep`, `impact:tcb`, `human:architecture`,
 *    `status:blocked`, or `do-not-merge`.
 * 4. Hard-block when the PR body declares `Blocked by #N` or `Depends on #N` (outside
 *    Markdown fenced code blocks) and any referenced Issue/PR has `state !== 'closed'`.
 * 5. When `requireReadyIssue` is enabled (default), require at least one closing issue
 *    (`Closes #N` / `Fixes #N` / `Resolves #N`) carrying `agent:ready` (unless the PR
 *    explicitly carries `human:fast-track` or is an exact `chore/sync-cross-repo-pins`
 *    PR targeting the default branch), and block if any closing issue carries
 *    `human:architecture` or `status:blocked`.
 * 6. If auto-merge is already enabled when a PR becomes ineligible (for example, after
 *    `pr-diff-comment.yml` applies `review:deep` / `impact:tcb` or an open `Blocked by #N`
 *    reference is added), return `action: 'disable'` so the workflow revokes auto-merge immediately.
 */
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const DEFAULT_ALLOWED_BRANCH_PREFIXES: readonly string[] = Object.freeze([
  'feat/',
  'fix/',
  'chore/',
  'refactor/',
  'docs/',
  'ci/',
  'perf/',
  'test/',
  'security/',
]);

export const READY_ISSUE_EXEMPT_BRANCHES: ReadonlySet<string> = new Set([
  'chore/sync-cross-repo-pins',
]);

export const PIN_SYNC_EXEMPT_PR_LABELS: ReadonlySet<string> = new Set([
  'review:deep',
  'impact:tcb',
]);

export const PR_BLOCKER_LABELS: ReadonlySet<string> = new Set([
  'review:deep',
  'impact:tcb',
  'human:architecture',
  'status:blocked',
  'do-not-merge',
]);

export const ISSUE_BLOCKER_LABELS: ReadonlySet<string> = new Set([
  'human:architecture',
  'status:blocked',
]);

export const READY_LABEL = 'agent:ready';
export const FAST_TRACK_LABEL = 'human:fast-track';

export type AutoMergeAction = 'enable' | 'disable' | 'noop';

export interface LinkedIssueSnapshot {
  readonly number: number;
  readonly labels: readonly string[];
}

export interface BlockingRefSnapshot {
  readonly number: number;
  readonly state: string;
}

export interface AutoMergeInput {
  readonly headRefName: string;
  readonly baseRefName?: string;
  readonly defaultBranch?: string;
  readonly isCrossRepository: boolean;
  readonly isDraft: boolean;
  readonly autoMergeEnabled: boolean;
  readonly prLabels: readonly string[];
  readonly linkedIssues: readonly LinkedIssueSnapshot[];
  readonly blockingRefs?: readonly BlockingRefSnapshot[];
  readonly allowedBranchPrefixes?: readonly string[];
  readonly requireReadyIssue?: boolean;
  readonly changedFiles?: readonly string[];
  readonly controlPlaneSafeOnly?: boolean;
  readonly testDiff?: string;
}

export interface AutoMergeDecision {
  readonly action: AutoMergeAction;
  readonly enable: boolean;
  readonly reason: string;
  readonly blockers: readonly string[];
}

const FENCED_CODE_BLOCK_RE =
  /(^|\r?\n)[ \t]*(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?(?:\r?\n[ \t]*\2[ \t]*(?=\r?\n|$)|$)/g;
const CLOSING_ISSUE_RE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#([0-9]+)\b/gi;
const BLOCKING_CLAUSE_RE =
  /\b(?:blocked\s+by|depends\s+on)\b\s*:?\s*((?:#[0-9]+(?:\s*(?:,|&|\band\b)\s*#[0-9]+)*))/gi;
const ISSUE_NUMBER_RE = /#([0-9]+)\b/g;

export function stripMarkdownCodeBlocks(body: string): string {
  return body.replace(FENCED_CODE_BLOCK_RE, '$1');
}

export function parseClosingIssueNumbers(body: string): number[] {
  const cleaned = stripMarkdownCodeBlocks(body);
  const nums = new Set<number>();
  for (const match of cleaned.matchAll(CLOSING_ISSUE_RE)) {
    const n = Number.parseInt(match[1] ?? '', 10);
    if (Number.isSafeInteger(n) && n > 0) nums.add(n);
  }
  return [...nums].sort((a, b) => a - b);
}

export function parseBlockingRefNumbers(body: string): number[] {
  const cleaned = stripMarkdownCodeBlocks(body);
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

const normalize = (value: string): string => value.trim().toLowerCase();

const CONTROL_PLANE_TEST_FILE_RE = /\.test\.(?:ts|mjs|js)$/;

const CONTROL_PLANE_SAFE_PATTERNS: readonly RegExp[] = [
  /^docs\/.+/,
  /^profile\/.+/,
  /^(?:.*\/)?README(?:\.[^/]+)?\.md$/i,
  CONTROL_PLANE_TEST_FILE_RE,
];

const CONTROL_PLANE_BLOCKED_PREFIXES: readonly string[] = ['.github/', 'config/'];
const CONTROL_PLANE_BLOCKED_EXACT: ReadonlySet<string> = new Set([
  'CODEOWNERS',
  'package.json',
  'pnpm-lock.yaml',
  'pyproject.toml',
  'uv.lock',
]);

const REMOVED_TEST_OR_ASSERTION_RE =
  /\b(?:it|test|describe)\s*\(|\bexpect\s*\(|\bassert(?:\.\w+)?\s*\(|\bdef\s+test_|\bself\.assert/;

const DIFF_GIT_HEADER_RE = /^diff --git a\/(.+?) b\/(.+)$/;

export function isControlPlaneTestFile(filePath: string): boolean {
  const raw = String(filePath ?? '').trim();
  if (!raw) return false;
  const normalized = raw.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  return CONTROL_PLANE_TEST_FILE_RE.test(normalized);
}

export function hasRemovedTestOrAssertion(diffText: string): boolean {
  if (!diffText) return false;
  const lines = diffText.split(/\r?\n/);
  const hasDiffHeaders = lines.some((line) => DIFF_GIT_HEADER_RE.test(line));
  let inTestFile = !hasDiffHeaders;

  for (const line of lines) {
    const headerMatch = DIFF_GIT_HEADER_RE.exec(line);
    if (headerMatch) {
      const aPath = headerMatch[1] ?? '';
      const bPath = headerMatch[2] ?? '';
      inTestFile = isControlPlaneTestFile(aPath) || isControlPlaneTestFile(bPath);
      continue;
    }
    if (!inTestFile) continue;
    if (line.startsWith('-') && !line.startsWith('---')) {
      const removedContent = line.slice(1);
      if (REMOVED_TEST_OR_ASSERTION_RE.test(removedContent)) {
        return true;
      }
    }
  }
  return false;
}

export function isControlPlaneSafeAutoMergeFile(filePath: string): boolean {
  const raw = String(filePath ?? '').trim();
  if (!raw || raw.startsWith('/') || raw.startsWith('\\')) return false;
  const normalized = raw.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (!normalized) return false;
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return false;
  if (CONTROL_PLANE_BLOCKED_EXACT.has(normalized)) return false;
  if (CONTROL_PLANE_BLOCKED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return false;
  }
  return CONTROL_PLANE_SAFE_PATTERNS.some((re) => re.test(normalized));
}

function checkEligibility(input: AutoMergeInput): {
  readonly eligible: boolean;
  readonly reason: string;
  readonly blockers: readonly string[];
} {
  if (input.isCrossRepository) {
    return { eligible: false, reason: 'cross-repository-pr', blockers: ['cross-repository'] };
  }
  if (input.isDraft) {
    return { eligible: false, reason: 'draft-pr', blockers: ['draft'] };
  }

  const headRef = input.headRefName.trim();
  const prefixes = input.allowedBranchPrefixes ?? DEFAULT_ALLOWED_BRANCH_PREFIXES;
  const branchAllowed = prefixes.some((prefix) => headRef.startsWith(prefix));
  if (!headRef || !branchAllowed || headRef.startsWith('exp/')) {
    return {
      eligible: false,
      reason: `branch-not-allowlisted:${headRef || '(empty)'}`,
      blockers: ['branch'],
    };
  }

  const baseRef = input.baseRefName?.trim();
  const defaultBranch = input.defaultBranch?.trim() || 'main';
  const targetsDefaultBranch = baseRef === undefined || baseRef === defaultBranch;
  const isReadyIssueExemptBranch = READY_ISSUE_EXEMPT_BRANCHES.has(headRef) && targetsDefaultBranch;

  const prLabelSet = new Set(input.prLabels.map(normalize));
  const blockers: string[] = [];
  for (const blocker of PR_BLOCKER_LABELS) {
    if (isReadyIssueExemptBranch && PIN_SYNC_EXEMPT_PR_LABELS.has(blocker)) continue;
    if (prLabelSet.has(blocker)) blockers.push(`pr-label:${blocker}`);
  }

  for (const issue of input.linkedIssues) {
    const issueLabelSet = new Set(issue.labels.map(normalize));
    for (const blocker of ISSUE_BLOCKER_LABELS) {
      if (issueLabelSet.has(blocker)) {
        blockers.push(`issue-#${issue.number}:${blocker}`);
      }
    }
  }

  for (const ref of input.blockingRefs ?? []) {
    const state = normalize(ref.state);
    if (state !== 'closed') {
      blockers.push(`blocking-ref-#${ref.number}:${state || 'unknown'}`);
    }
  }

  if (input.controlPlaneSafeOnly && !isReadyIssueExemptBranch) {
    if (!input.changedFiles || input.changedFiles.length === 0) {
      blockers.push('control-plane-changed-files-missing');
    } else {
      let touchesTestFile = false;
      for (const filePath of input.changedFiles) {
        if (!isControlPlaneSafeAutoMergeFile(filePath)) {
          blockers.push(`control-plane-protected-file:${filePath.trim() || '(empty)'}`);
        } else if (isControlPlaneTestFile(filePath)) {
          touchesTestFile = true;
        }
      }
      if (touchesTestFile) {
        if (input.testDiff === undefined || !input.testDiff.trim()) {
          blockers.push('control-plane-test-diff-missing');
        } else if (hasRemovedTestOrAssertion(input.testDiff)) {
          blockers.push('control-plane-test-assertion-removed');
        }
      }
    }
  }

  if (blockers.length > 0) {
    return {
      eligible: false,
      reason: `blocked:${blockers.join(',')}`,
      blockers,
    };
  }

  const requireReady = input.requireReadyIssue ?? true;
  if (requireReady && !prLabelSet.has(FAST_TRACK_LABEL) && !isReadyIssueExemptBranch) {
    const hasReadyIssue = input.linkedIssues.some((issue) =>
      issue.labels.some((lbl) => normalize(lbl) === READY_LABEL),
    );
    if (!hasReadyIssue) {
      return {
        eligible: false,
        reason: 'missing-agent-ready-issue',
        blockers: ['missing-agent-ready-issue'],
      };
    }
  }

  return { eligible: true, reason: 'eligible', blockers: [] };
}

export function evaluateAutoMerge(input: AutoMergeInput): AutoMergeDecision {
  const result = checkEligibility(input);
  if (!result.eligible) {
    return {
      action: input.autoMergeEnabled ? 'disable' : 'noop',
      enable: false,
      reason: result.reason,
      blockers: result.blockers,
    };
  }

  if (input.autoMergeEnabled) {
    return { action: 'noop', enable: false, reason: 'already-enabled', blockers: [] };
  }

  return { action: 'enable', enable: true, reason: 'eligible', blockers: [] };
}

function readStdinJson(): AutoMergeInput {
  const raw = process.env.AUTO_MERGE_INPUT_JSON ?? '';
  if (!raw.trim()) {
    throw new Error('AUTO_MERGE_INPUT_JSON is required');
  }
  return JSON.parse(raw) as AutoMergeInput;
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectRun) {
  if (process.argv.includes('--parse-closing-issues')) {
    const body = process.env.PR_BODY ?? '';
    console.log(JSON.stringify(parseClosingIssueNumbers(body)));
    process.exit(0);
  }
  if (process.argv.includes('--parse-blocking-refs')) {
    const body = process.env.PR_BODY ?? '';
    console.log(JSON.stringify(parseBlockingRefNumbers(body)));
    process.exit(0);
  }
  const decision = evaluateAutoMerge(readStdinJson());
  console.log(JSON.stringify(decision));
}
