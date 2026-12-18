#!/usr/bin/env node
/**
 * Minimal-TCB allowlisted label & mutual-exclusion claim controller (Node 24+ native TS, zero deps).
 *
 * Thin CLI entrypoint + GitHub REST adapter. Canonical label taxonomy lives in
 * `./lib/org-label-catalog.ts` and transition/event logic lives in
 * `./lib/agent-label-transitions.ts`. All public exports are re-exported here
 * for backwards compatibility.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { ALLOWED_LABELS, type OrgLabelSpec } from './lib/org-label-catalog.ts';
import {
  handleIssueCommentEvent,
  handlePullRequestEvent,
  syncReviewImpactLabels,
  type AgentLabelApiClient,
  type IssueCommentEventPayload,
  type LabelAction,
  type PullRequestEventPayload,
} from './lib/agent-label-transitions.ts';

export {
  ALLOWED_LABELS,
  AUTHORIZED_COMMENT_ASSOCIATIONS,
  BLOCKED_LABEL,
  IN_PROGRESS_LABEL,
  LANE_LABELS,
  PROTECTED_HUMAN_LABEL,
  QEDIUM_ORG_LABELS,
  READY_LABEL,
  REVIEW_IMPACT_LABELS,
  STATUS_LABELS,
  orgLabelsForRepo,
  type OrgLabelSpec,
} from './lib/org-label-catalog.ts';

export {
  applyAction,
  computeClaimTransition,
  computeReleaseTransition,
  extractLaneLabel,
  extractSameRepoIssues,
  handleIssueCommentEvent,
  handlePullRequestEvent,
  syncReviewImpactLabels,
  type AgentLabelApiClient,
  type IssueCommentEventPayload,
  type LabelAction,
  type PullRequestEventPayload,
  type SyncReviewImpactResult,
} from './lib/agent-label-transitions.ts';

export class GitHubApiClient implements AgentLabelApiClient {
  readonly #token: string;
  readonly #apiUrl: string;

  constructor(token: string, apiUrl = 'https://api.github.com') {
    this.#token = token;
    this.#apiUrl = apiUrl.replace(/\/+$/, '');
  }

  async request(method: string, path: string, payload?: unknown): Promise<unknown> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${this.#token}`,
      'User-Agent': 'qedium-agent-label-controller',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    let body: string | undefined;
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(payload);
    }

    const response = await fetch(`${this.#apiUrl}${path}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(20_000),
    });

    if (method === 'DELETE' && response.status === 404) {
      return null;
    }

    const raw = await response.text();
    if (!response.ok) {
      throw new Error(`GitHub API ${method} ${path} failed (${response.status}): ${raw}`);
    }
    return raw ? (JSON.parse(raw) as unknown) : null;
  }

  async getIssueLabels(repo: string, issueNumber: number): Promise<Set<string>> {
    const data = await this.request('GET', `/repos/${repo}/issues/${issueNumber}`);
    if (!data || typeof data !== 'object' || !('labels' in data)) {
      return new Set();
    }
    const rawLabels = (data as { readonly labels?: unknown }).labels;
    if (!Array.isArray(rawLabels)) return new Set();
    const out = new Set<string>();
    for (const item of rawLabels) {
      if (item && typeof item === 'object' && 'name' in item) {
        const name = (item as { readonly name?: unknown }).name;
        if (typeof name === 'string' && name) out.add(name);
      }
    }
    return out;
  }

  async addLabels(repo: string, issueNumber: number, labels: readonly string[]): Promise<void> {
    const safe = [...new Set(labels.filter((lbl) => ALLOWED_LABELS.has(lbl)))].sort();
    if (safe.length === 0) return;
    await this.request('POST', `/repos/${repo}/issues/${issueNumber}/labels`, { labels: safe });
  }

  async removeLabel(repo: string, issueNumber: number, label: string): Promise<void> {
    if (!ALLOWED_LABELS.has(label)) {
      throw new Error(`Refusing to remove non-allowlisted label: ${label}`);
    }
    const encoded = encodeURIComponent(label);
    await this.request('DELETE', `/repos/${repo}/issues/${issueNumber}/labels/${encoded}`);
  }

  async ensureLabel(repo: string, spec: OrgLabelSpec): Promise<void> {
    try {
      await this.request('POST', `/repos/${repo}/labels`, {
        name: spec.name,
        color: spec.color,
        description: spec.description,
      });
    } catch (err) {
      if (!String(err).includes('(422)')) {
        throw err;
      }
    }
  }

  async addManagedLabels(
    repo: string,
    issueNumber: number,
    labels: readonly string[],
  ): Promise<void> {
    const safe = [
      ...new Set(labels.filter((lbl) => lbl.startsWith('review:') || lbl.startsWith('impact:'))),
    ].sort();
    if (safe.length === 0) return;
    await this.request('POST', `/repos/${repo}/issues/${issueNumber}/labels`, { labels: safe });
  }

  async removeManagedLabel(repo: string, issueNumber: number, label: string): Promise<void> {
    if (!label.startsWith('review:') && !label.startsWith('impact:')) {
      throw new Error(`Refusing to remove non-review/impact label: ${label}`);
    }
    const encoded = encodeURIComponent(label);
    await this.request('DELETE', `/repos/${repo}/issues/${issueNumber}/labels/${encoded}`);
  }

  async listRecentComments(repo: string, issueNumber: number): Promise<string[]> {
    const data = await this.request(
      'GET',
      `/repos/${repo}/issues/${issueNumber}/comments?per_page=30`,
    );
    if (!Array.isArray(data)) return [];
    const bodies: string[] = [];
    for (const item of data) {
      if (item && typeof item === 'object' && 'body' in item) {
        const body = (item as { readonly body?: unknown }).body;
        if (typeof body === 'string') bodies.push(body);
      }
    }
    return bodies;
  }

  async postComment(repo: string, issueNumber: number, body: string): Promise<void> {
    const recent = await this.listRecentComments(repo, issueNumber);
    if (recent.some((existing) => existing.trim() === body.trim())) {
      return;
    }
    await this.request('POST', `/repos/${repo}/issues/${issueNumber}/comments`, { body });
  }
}

export interface ReviewImpactCliArgs {
  readonly enabled: boolean;
  readonly repo: string;
  readonly prNumber: number;
  readonly labelsCsv: string;
  readonly reportFile: string;
  readonly allowedLabelsCsv: string;
  readonly exclusivePrefix: string;
  readonly dryRun: boolean;
}

export function parseReviewImpactCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): ReviewImpactCliArgs {
  let enabled = false;
  let repo = (env.GITHUB_REPOSITORY ?? '').trim();
  let prNumber = 0;
  let labelsCsv = '';
  let reportFile = '';
  let allowedLabelsCsv = '';
  let exclusivePrefix = 'review:';
  let dryRun = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const next = argv[i + 1] ?? '';
    switch (arg) {
      case '--sync-review-impact-labels':
        enabled = true;
        break;
      case '--repo':
        repo = next;
        i += 1;
        break;
      case '--pr':
        prNumber = Number.parseInt(next, 10);
        i += 1;
        break;
      case '--labels':
        labelsCsv = next;
        i += 1;
        break;
      case '--report-file':
        reportFile = next;
        i += 1;
        break;
      case '--allowed-labels':
        allowedLabelsCsv = next;
        i += 1;
        break;
      case '--exclusive-prefix':
        exclusivePrefix = next;
        i += 1;
        break;
      case '--dry-run':
        dryRun = true;
        break;
      default:
        break;
    }
  }

  return {
    enabled,
    repo,
    prNumber,
    labelsCsv,
    reportFile,
    allowedLabelsCsv,
    exclusivePrefix,
    dryRun,
  };
}

async function main(): Promise<number> {
  const token = (process.env.GITHUB_TOKEN ?? '').trim();
  const cli = parseReviewImpactCliArgs(process.argv.slice(2), process.env);

  if (cli.enabled) {
    if (!token || !cli.repo || !Number.isSafeInteger(cli.prNumber) || cli.prNumber <= 0) {
      process.stderr.write(
        '[sync-agent-labels] --sync-review-impact-labels requires GITHUB_TOKEN, --repo (or GITHUB_REPOSITORY), and a valid --pr number\n',
      );
      return 1;
    }

    const desired: string[] = [];
    if (cli.labelsCsv) {
      for (const part of cli.labelsCsv.split(/[,\r\n]+/)) {
        const trimmed = part.trim();
        if (trimmed) desired.push(trimmed);
      }
    }
    if (cli.reportFile) {
      const parsed: unknown = JSON.parse(readFileSync(resolve(cli.reportFile), 'utf8'));
      if (parsed && typeof parsed === 'object' && 'labels' in parsed) {
        const rawLabels = (parsed as { readonly labels?: unknown }).labels;
        const list = Array.isArray(rawLabels)
          ? rawLabels
          : rawLabels &&
              typeof rawLabels === 'object' &&
              'all' in rawLabels &&
              Array.isArray((rawLabels as { readonly all?: unknown }).all)
            ? (rawLabels as { readonly all: unknown[] }).all
            : [];
        for (const item of list) {
          if (typeof item === 'string' && item.trim()) desired.push(item.trim());
        }
      }
    }

    const client = new GitHubApiClient(token);
    const result = await syncReviewImpactLabels({
      client,
      repo: cli.repo,
      prNumber: cli.prNumber,
      desiredLabels: desired,
      allowedLabelsCsv: cli.allowedLabelsCsv,
      exclusivePrefix: cli.exclusivePrefix,
      dryRun: cli.dryRun,
    });
    process.stdout.write(
      `[sync-agent-labels] Synced review/impact labels on ${cli.repo}#${result.prNumber} (+${result.added.length}/-${result.removed.length}, dryRun=${String(result.dryRun)}).\n`,
    );
    return 0;
  }

  const repo = (process.env.GITHUB_REPOSITORY ?? '').trim();
  const eventName = (process.env.GITHUB_EVENT_NAME ?? '').trim();
  const eventPath = (process.env.GITHUB_EVENT_PATH ?? '').trim();

  if (!token || !repo || !eventPath) {
    process.stderr.write(
      '[sync-agent-labels] Missing GITHUB_TOKEN, GITHUB_REPOSITORY, or GITHUB_EVENT_PATH\n',
    );
    return 1;
  }

  const payload: unknown = JSON.parse(readFileSync(eventPath, 'utf8'));
  const client = new GitHubApiClient(token);

  let actions: LabelAction[];
  if (eventName === 'pull_request' || eventName === 'pull_request_target') {
    actions = await handlePullRequestEvent(client, repo, payload as PullRequestEventPayload);
  } else if (eventName === 'issue_comment') {
    actions = await handleIssueCommentEvent(client, repo, payload as IssueCommentEventPayload);
  } else {
    process.stdout.write(`[sync-agent-labels] Unsupported event '${eventName}'; skipping.\n`);
    return 0;
  }

  process.stdout.write(
    `[sync-agent-labels] Processed ${actions.length} label action(s) in ${repo}.\n`,
  );
  return 0;
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main().then(
    (code) => {
      if (code !== 0) process.exit(code);
    },
    (err: unknown) => {
      process.stderr.write(`[sync-agent-labels] Fatal error: ${String(err)}\n`);
      process.exit(1);
    },
  );
}
