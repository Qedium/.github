#!/usr/bin/env node
/**
 * Sync GitHub Issue checkboxes from Commit/PR `Check:` / `Done:` / `Checklist:` directives.
 *
 * Supports both post-merge live syncing and pre-merge `--dry-run --strict` PR
 * validation. Zero external runtime dependencies (Node 24+ native TypeScript).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const ISSUE_REF_PATTERN =
  /\b(?:Refs|Ref|Part\s+of|Closes|Close|Fixes|Fix|Relates\s+to)\s*:?\s*#(\d+)\b/gi;
const PAREN_ISSUE_PATTERN = /\(#(\d+)\)/g;
const DIRECTIVE_LINE_PATTERN = /^\s*(?:Check|Done|Checklist)\s*:\s*(.+)$/i;
const SEGMENT_ISSUE_PREFIX_PATTERN = /^#(\d+)\s*(?:[:：-]\s*)?(.*)$/;
const UNCHECKED_LINE_PATTERN = /^(\s*[-*]\s+)\[ \](\s+.*)$/;
const CHECKBOX_LINE_PATTERN = /^(\s*[-*]\s+)\[([ xX])\](\s+.*)$/;
const BACKTICK_SPAN_PATTERN = /`([^`]+)`/g;
const CODE_FENCE_PATTERN = /^\s*```/;

export interface CommitLike {
  readonly id?: string;
  readonly sha?: string;
  readonly message?: string;
}

export interface CheckDirective {
  readonly issueNumber: number;
  readonly keyword: string;
  readonly shortSha: string;
}

export interface ChecklistMatchItem {
  readonly lineIndex: number;
  readonly keyword: string;
  readonly shortSha: string;
}

export interface ChecklistUnmatchedItem {
  readonly keyword: string;
  readonly shortSha: string;
}

export interface ApplyChecklistResult {
  readonly updatedBody: string;
  readonly matched: readonly ChecklistMatchItem[];
  readonly alreadyChecked: readonly ChecklistMatchItem[];
  readonly unmatched: readonly ChecklistUnmatchedItem[];
}

export interface EventPayloadLike {
  readonly commits?: readonly CommitLike[];
  readonly head_commit?: CommitLike | null;
  readonly pull_request?: {
    readonly title?: string;
    readonly body?: string;
    readonly merge_commit_sha?: string;
    readonly head?: { readonly sha?: string };
  };
}

/**
 * Extracts fallback issue numbers referenced in commit or PR messages via
 * `Refs: #123`, `Part of #123`, `Closes #123`, `Fixes #123`, or `(#123)`.
 */
export function extractFallbackIssueNumbers(message: string): number[] {
  const numbers = new Set<number>();
  for (const pattern of [ISSUE_REF_PATTERN, PAREN_ISSUE_PATTERN]) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(message)) !== null) {
      const parsed = Number.parseInt(match[1] ?? '', 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        numbers.add(parsed);
      }
    }
  }
  return [...numbers];
}

/**
 * Parses `Check:` / `Done:` / `Checklist:` directives from commit or PR messages.
 */
export function parseCommitCheckDirectives(commits: readonly CommitLike[]): CheckDirective[] {
  const directives: CheckDirective[] = [];

  for (const commit of commits) {
    const rawSha = String(commit.id ?? commit.sha ?? '').trim();
    const shortSha = rawSha.slice(0, 7);
    const message = String(commit.message ?? '');
    if (!message.trim()) continue;

    const fallbackIssues = extractFallbackIssueNumbers(message);
    for (const line of message.split(/\r?\n/)) {
      const lineMatch = DIRECTIVE_LINE_PATTERN.exec(line);
      if (!lineMatch) continue;

      const segments = (lineMatch[1] ?? '')
        .split(/[;；]/)
        .map((segment) => segment.trim())
        .filter(Boolean);

      for (const segment of segments) {
        const issueMatch = SEGMENT_ISSUE_PREFIX_PATTERN.exec(segment);
        const parsedIssue = issueMatch ? Number.parseInt(issueMatch[1] ?? '', 10) : 0;
        const targetIssues =
          issueMatch && Number.isSafeInteger(parsedIssue) && parsedIssue > 0
            ? [parsedIssue]
            : fallbackIssues;
        const keywordText = issueMatch ? (issueMatch[2] ?? '') : segment;
        if (targetIssues.length === 0) continue;

        const keywords = keywordText
          .split(/[,，]/)
          .map((item) => item.trim())
          .filter(Boolean);

        for (const issueNumber of targetIssues) {
          for (const keyword of keywords) {
            directives.push({ issueNumber, keyword, shortSha });
          }
        }
      }
    }
  }

  return directives;
}

export function collectEventCommits(eventPayload: EventPayloadLike): CommitLike[] {
  if (Array.isArray(eventPayload.commits) && eventPayload.commits.length > 0) {
    return [...eventPayload.commits];
  }
  if (eventPayload.head_commit) {
    return [eventPayload.head_commit];
  }
  const pr = eventPayload.pull_request;
  if (pr) {
    const title = String(pr.title ?? '');
    const body = String(pr.body ?? '');
    const sha = String(pr.merge_commit_sha || pr.head?.sha || '');
    const combined = `${title}\n${body}`.trim();
    if (combined) {
      return [{ sha, message: combined }];
    }
  }
  return [];
}

interface ParsedCheckboxLine {
  readonly lineIndex: number;
  readonly checked: boolean;
  readonly lowerRest: string;
  readonly backtickTokens: readonly string[];
}

/**
 * Applies checklist keyword matches to an issue body line by line.
 * Prioritizes exact backticked span matches before case-insensitive substring matches,
 * skips fenced code blocks, and remains idempotent on already-checked `[x]` items.
 */
export function applyChecklistMatches(
  issueBody: string,
  items: readonly { readonly keyword: string; readonly shortSha?: string }[],
): ApplyChecklistResult {
  const eol = issueBody.includes('\r\n') ? '\r\n' : '\n';
  const lines = issueBody.split(/\r?\n/);

  const candidates: ParsedCheckboxLine[] = [];
  const checkedItems: ParsedCheckboxLine[] = [];
  const allItems: ParsedCheckboxLine[] = [];
  let inCodeFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (CODE_FENCE_PATTERN.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    const match = CHECKBOX_LINE_PATTERN.exec(line);
    if (!match) continue;

    const checked = (match[2] ?? '').toLowerCase() === 'x';
    const rest = match[3] ?? '';
    const backtickTokens: string[] = [];
    BACKTICK_SPAN_PATTERN.lastIndex = 0;
    let tokenMatch: RegExpExecArray | null;
    while ((tokenMatch = BACKTICK_SPAN_PATTERN.exec(rest)) !== null) {
      const token = (tokenMatch[1] ?? '').trim().toLowerCase();
      if (token) backtickTokens.push(token);
    }

    const entry: ParsedCheckboxLine = {
      lineIndex: i,
      checked,
      lowerRest: rest.toLowerCase(),
      backtickTokens,
    };
    allItems.push(entry);
    if (checked) {
      checkedItems.push(entry);
    } else {
      candidates.push(entry);
    }
  }

  const assigned = new Map<number, string>();
  const matched: ChecklistMatchItem[] = [];
  const alreadyChecked: ChecklistMatchItem[] = [];
  const unmatched: ChecklistUnmatchedItem[] = [];

  for (const item of items) {
    const keyword = item.keyword.trim();
    const shortSha = (item.shortSha ?? '').trim();
    if (!keyword) continue;

    const lowerKeyword = keyword.toLowerCase();
    const hasExactBacktickLine = allItems.some((entry) =>
      entry.backtickTokens.includes(lowerKeyword),
    );

    let target = candidates.find(
      (candidate) =>
        !assigned.has(candidate.lineIndex) && candidate.backtickTokens.includes(lowerKeyword),
    );
    if (!target && !hasExactBacktickLine) {
      target = candidates.find(
        (candidate) =>
          !assigned.has(candidate.lineIndex) && candidate.lowerRest.includes(lowerKeyword),
      );
    }

    if (target) {
      assigned.set(target.lineIndex, shortSha);
      matched.push({ lineIndex: target.lineIndex, keyword, shortSha });
      continue;
    }

    let checkedTarget = checkedItems.find((entry) => entry.backtickTokens.includes(lowerKeyword));
    if (!checkedTarget && !hasExactBacktickLine) {
      checkedTarget = checkedItems.find((entry) => entry.lowerRest.includes(lowerKeyword));
    }

    if (checkedTarget) {
      alreadyChecked.push({ lineIndex: checkedTarget.lineIndex, keyword, shortSha });
      continue;
    }

    unmatched.push({ keyword, shortSha });
  }

  const nextLines = lines.map((line, index) => {
    const shortSha = assigned.get(index);
    if (shortSha === undefined) return line;
    const match = UNCHECKED_LINE_PATTERN.exec(line);
    if (!match) return line;
    const prefix = match[1] ?? '';
    const rest = match[2] ?? '';
    const shaSuffix = shortSha && !rest.includes(`(${shortSha})`) ? ` \`(${shortSha})\`` : '';
    return `${prefix}[x]${rest}${shaSuffix}`;
  });

  return {
    updatedBody: nextLines.join(eol),
    matched,
    alreadyChecked,
    unmatched,
  };
}

export interface SyncIssueChecklistsParams {
  readonly eventPayload: EventPayloadLike;
  readonly repository: string;
  readonly token: string;
  readonly fetchImpl?: typeof fetch;
  readonly logger?: Pick<Console, 'info' | 'warn'>;
  readonly dryRun?: boolean;
  readonly strict?: boolean;
}

export interface SyncIssueChecklistsResult {
  readonly updatedIssues: readonly {
    readonly issueNumber: number;
    readonly matchedCount: number;
  }[];
}

export async function syncIssueChecklists({
  eventPayload,
  repository,
  token,
  fetchImpl = fetch,
  logger = console,
  dryRun = false,
  strict = false,
}: SyncIssueChecklistsParams): Promise<SyncIssueChecklistsResult> {
  const commits = collectEventCommits(eventPayload);
  const directives = parseCommitCheckDirectives(commits);
  if (directives.length === 0) {
    logger.info('[sync-issue-checklist] No Check:/Done:/Checklist: directives found.');
    return { updatedIssues: [] };
  }

  const byIssue = new Map<number, { keyword: string; shortSha: string }[]>();
  for (const directive of directives) {
    const list = byIssue.get(directive.issueNumber) ?? [];
    list.push({ keyword: directive.keyword, shortSha: directive.shortSha });
    byIssue.set(directive.issueNumber, list);
  }

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'qedium-sync-issue-checklist',
  };

  const errors: string[] = [];
  const updatedIssues: { issueNumber: number; matchedCount: number }[] = [];

  for (const [issueNumber, items] of byIssue.entries()) {
    const issueUrl = `https://api.github.com/repos/${repository}/issues/${issueNumber}`;
    const getRes = await fetchImpl(issueUrl, { method: 'GET', headers });
    if (!getRes.ok) {
      const msg = `Failed to fetch #${issueNumber}: HTTP ${getRes.status}`;
      logger.warn(`[sync-issue-checklist] ${msg}`);
      errors.push(msg);
      continue;
    }

    const issue = (await getRes.json()) as { pull_request?: unknown; body?: unknown };
    if (issue.pull_request) {
      const msg = `#${issueNumber} is a Pull Request, not an Issue`;
      logger.info(`[sync-issue-checklist] Skipping ${msg}.`);
      errors.push(msg);
      continue;
    }

    const body = typeof issue.body === 'string' ? issue.body : '';
    const { updatedBody, matched, alreadyChecked, unmatched } = applyChecklistMatches(body, items);

    if (unmatched.length > 0) {
      const missing = unmatched.map((item) => item.keyword).join(', ');
      const msg = `#${issueNumber} unmatched checklist keyword(s): ${missing}`;
      logger.warn(`[sync-issue-checklist] ${msg}`);
      errors.push(msg);
    }

    if (dryRun) {
      logger.info(
        `[sync-issue-checklist] [dry-run] #${issueNumber}: ${matched.length} match(es), ${alreadyChecked.length} already checked, ${unmatched.length} unmatched.`,
      );
      if (matched.length > 0) {
        updatedIssues.push({ issueNumber, matchedCount: matched.length });
      }
      continue;
    }

    if (matched.length === 0 || updatedBody === body) {
      logger.info(`[sync-issue-checklist] #${issueNumber} already up to date.`);
      continue;
    }

    const patchRes = await fetchImpl(issueUrl, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: updatedBody }),
    });
    if (!patchRes.ok) {
      throw new Error(
        `[sync-issue-checklist] Failed to update #${issueNumber}: HTTP ${patchRes.status}`,
      );
    }

    logger.info(`[sync-issue-checklist] Checked ${matched.length} item(s) on #${issueNumber}.`);
    updatedIssues.push({ issueNumber, matchedCount: matched.length });
  }

  if (strict && errors.length > 0) {
    throw new Error(errors.join('; '));
  }

  return { updatedIssues };
}

function parseFlags(argv: readonly string[]): { dryRun: boolean; strict: boolean } {
  const args = new Set(argv);
  return {
    dryRun: args.has('--dry-run'),
    strict: args.has('--strict'),
  };
}

async function main(): Promise<void> {
  const { dryRun, strict } = parseFlags(process.argv.slice(2));
  const repository = (process.env.GITHUB_REPOSITORY ?? '').trim();
  const token = (process.env.GITHUB_TOKEN ?? '').trim();
  const eventPath = (process.env.GITHUB_EVENT_PATH ?? '').trim();
  const prTitle = (process.env.PR_TITLE ?? '').trim();
  const prBody = (process.env.PR_BODY ?? '').trim();

  let eventPayload: EventPayloadLike | null = null;
  if (prTitle || prBody) {
    eventPayload = { pull_request: { title: prTitle, body: prBody } };
  } else if (eventPath && existsSync(eventPath)) {
    const parsed = JSON.parse(readFileSync(eventPath, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object') {
      eventPayload = parsed as EventPayloadLike;
    }
  }

  if (!eventPayload) {
    console.info('[sync-issue-checklist] No event payload or PR_TITLE/PR_BODY provided; skipping.');
    return;
  }

  if (!repository || !token) {
    console.info('[sync-issue-checklist] Missing GITHUB_REPOSITORY / GITHUB_TOKEN; skipping.');
    return;
  }

  await syncIssueChecklists({
    eventPayload,
    repository,
    token,
    dryRun,
    strict,
  });
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main().catch((error: unknown) => {
    console.error(
      `[sync-issue-checklist] failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
