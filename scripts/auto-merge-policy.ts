#!/usr/bin/env node
/**
 * Fail-closed eligibility policy for automatically enabling GitHub squash auto-merge
 * on low-risk, same-repo agent PRs (Node 24+ native TypeScript, zero external dependencies).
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

export function evaluateAutoMerge(input: AutoMergeInput): AutoMergeDecision {
  if (input.autoMergeEnabled) {
    return { enable: false, reason: 'already-enabled', blockers: [] };
  }
  if (input.isCrossRepository) {
    return { enable: false, reason: 'cross-repository-pr', blockers: ['cross-repository'] };
  }
  if (input.isDraft) {
    return { enable: false, reason: 'draft-pr', blockers: ['draft'] };
  }

  const headRef = input.headRefName.trim();
  const prefixes = input.allowedBranchPrefixes ?? DEFAULT_ALLOWED_BRANCH_PREFIXES;
  const branchAllowed = prefixes.some((prefix) => headRef.startsWith(prefix));
  if (!headRef || !branchAllowed || headRef.startsWith('exp/')) {
    return {
      enable: false,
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
      enable: false,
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
        enable: false,
        reason: 'missing-agent-ready-issue',
        blockers: ['missing-agent-ready-issue'],
      };
    }
  }

  return { enable: true, reason: 'eligible', blockers: [] };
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
