#!/usr/bin/env node
/**
 * Fail-closed eligibility policy for automatically enabling (or revoking) GitHub squash
 * auto-merge on low-risk, same-repo agent PRs (Node 24+ native TypeScript, zero external dependencies).
 *
 * Security & governance invariants:
 * 1. Never auto-merge fork/cross-repository PRs or draft PRs.
 * 2. Require head branch to match an explicit safe prefix allowlist (never `main` or `exp/*`).
 * 3. Hard-block when the PR carries `review:deep`, `impact:tcb`, `human:architecture`,
 *    or `status:blocked`.
 * 4. When `requireReadyIssue` is enabled (default), require at least one closing issue
 *    (`Closes #N` / `Fixes #N` / `Resolves #N`) carrying `agent:ready` (unless the PR
 *    explicitly carries `human:fast-track`), and block if any closing issue carries
 *    `human:architecture` or `status:blocked`.
 * 5. If auto-merge is already enabled when a PR becomes ineligible (for example, after
 *    `pr-diff-comment.yml` applies `review:deep` or `impact:tcb`), return `action: 'disable'`
 *    so the workflow revokes auto-merge immediately.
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

export const PR_BLOCKER_LABELS: ReadonlySet<string> = new Set([
  'review:deep',
  'impact:tcb',
  'human:architecture',
  'status:blocked',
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

export interface AutoMergeInput {
  readonly headRefName: string;
  readonly isCrossRepository: boolean;
  readonly isDraft: boolean;
  readonly autoMergeEnabled: boolean;
  readonly prLabels: readonly string[];
  readonly linkedIssues: readonly LinkedIssueSnapshot[];
  readonly allowedBranchPrefixes?: readonly string[];
  readonly requireReadyIssue?: boolean;
}

export interface AutoMergeDecision {
  readonly action: AutoMergeAction;
  readonly enable: boolean;
  readonly reason: string;
  readonly blockers: readonly string[];
}

const CLOSING_ISSUE_RE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#([0-9]+)\b/gi;

export function parseClosingIssueNumbers(body: string): number[] {
  const nums = new Set<number>();
  for (const match of body.matchAll(CLOSING_ISSUE_RE)) {
    const n = Number.parseInt(match[1] ?? '', 10);
    if (Number.isSafeInteger(n) && n > 0) nums.add(n);
  }
  return [...nums].sort((a, b) => a - b);
}

const normalize = (value: string): string => value.trim().toLowerCase();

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

  const prLabelSet = new Set(input.prLabels.map(normalize));
  const blockers: string[] = [];
  for (const blocker of PR_BLOCKER_LABELS) {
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

  if (blockers.length > 0) {
    return {
      eligible: false,
      reason: `blocked:${blockers.join(',')}`,
      blockers,
    };
  }

  const requireReady = input.requireReadyIssue ?? true;
  if (requireReady && !prLabelSet.has(FAST_TRACK_LABEL)) {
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
  const decision = evaluateAutoMerge(readStdinJson());
  console.log(JSON.stringify(decision));
}
