#!/usr/bin/env node
/**
 * Minimal-TCB sticky PR summary commenter & allowlisted review/impact label syncer
 * (Node 24+ native TS, zero external runtime dependencies).
 *
 * Pure GitHub API control-plane mode: never checks out untrusted PR code and never
 * consumes PR-controlled artifacts. Target PRs are resolved from
 * `workflow_run.head_sha` via `commits/{head_sha}/pulls`, changed files come from
 * `pulls/{num}/files`, and diff classification + governance labels are computed
 * inside this trusted control plane.
 */
import process from 'node:process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { QEDIUM_ORG_LABELS, type OrgLabelSpec } from './lib/org-label-catalog.ts';
import {
  classifyPrDiff,
  renderPrSummaryMarkdown,
  type PrDiffReport,
  type PrFileRecord,
  type RepoProfile,
} from './lib/pr-diff-policy.ts';

export const DEFAULT_SUMMARY_MARKER = '<!-- qedium-pr-summary -->';
export const DEFAULT_EXCLUSIVE_PREFIX = 'review:';

export const MANAGED_PR_LABELS: ReadonlyMap<string, OrgLabelSpec> = new Map(
  QEDIUM_ORG_LABELS.filter((spec) => spec.category === 'review' || spec.category === 'impact').map(
    (spec) => [spec.name, spec],
  ),
);

const ALLOWED_CUSTOM_PREFIXES: readonly string[] = Object.freeze(['review:', 'impact:']);
const SHA40_RE = /^[0-9a-f]{40}$/;

export interface PrCommentRecord {
  readonly id: number;
  readonly body: string;
}

export interface WorkflowRunRecord {
  readonly id: number;
  readonly event: string;
  readonly conclusion: string | null;
  readonly headSha: string;
  readonly repositoryFullName?: string;
  readonly workflowName?: string;
  readonly workflowPath?: string;
}

export interface CommitPullRecord {
  readonly number: number;
  readonly state?: string;
  readonly headSha?: string;
  readonly baseRef?: string;
}

export interface PrSummaryApiClient {
  listIssueComments(repo: string, prNumber: number): Promise<readonly PrCommentRecord[]>;
  createIssueComment(repo: string, prNumber: number, body: string): Promise<number>;
  updateIssueComment(repo: string, commentId: number, body: string): Promise<void>;
  getIssueLabels(repo: string, prNumber: number): Promise<Set<string>>;
  ensureLabel(repo: string, spec: OrgLabelSpec): Promise<void>;
  addLabels(repo: string, prNumber: number, labels: readonly string[]): Promise<void>;
  removeLabel(repo: string, prNumber: number, label: string): Promise<void>;
  getWorkflowRun(repo: string, runId: number): Promise<WorkflowRunRecord>;
  listCommitPulls(repo: string, commitSha: string): Promise<readonly CommitPullRecord[]>;
  listPullRequestFiles(repo: string, prNumber: number): Promise<readonly PrFileRecord[]>;
}

export class GitHubPrSummaryClient implements PrSummaryApiClient {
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
      'User-Agent': 'qedium-pr-summary-controller',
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

  async listIssueComments(repo: string, prNumber: number): Promise<readonly PrCommentRecord[]> {
    const comments: PrCommentRecord[] = [];
    for (let page = 1; page <= 10; page += 1) {
      const data = await this.request(
        'GET',
        `/repos/${repo}/issues/${prNumber}/comments?per_page=100&page=${page}`,
      );
      if (!Array.isArray(data) || data.length === 0) break;
      for (const item of data) {
        if (item && typeof item === 'object') {
          const id = Number((item as { readonly id?: unknown }).id ?? 0);
          const body = String((item as { readonly body?: unknown }).body ?? '');
          if (Number.isSafeInteger(id) && id > 0) {
            comments.push({ id, body });
          }
        }
      }
      if (data.length < 100) break;
    }
    return comments;
  }

  async createIssueComment(repo: string, prNumber: number, body: string): Promise<number> {
    const data = await this.request('POST', `/repos/${repo}/issues/${prNumber}/comments`, { body });
    const id =
      data && typeof data === 'object' ? Number((data as { readonly id?: unknown }).id ?? 0) : 0;
    return id;
  }

  async updateIssueComment(repo: string, commentId: number, body: string): Promise<void> {
    await this.request('PATCH', `/repos/${repo}/issues/comments/${commentId}`, { body });
  }

  async getIssueLabels(repo: string, prNumber: number): Promise<Set<string>> {
    const data = await this.request('GET', `/repos/${repo}/issues/${prNumber}/labels?per_page=100`);
    if (!Array.isArray(data)) return new Set();
    const out = new Set<string>();
    for (const item of data) {
      if (item && typeof item === 'object' && 'name' in item) {
        const name = (item as { readonly name?: unknown }).name;
        if (typeof name === 'string' && name) out.add(name);
      }
    }
    return out;
  }

  async ensureLabel(repo: string, spec: OrgLabelSpec): Promise<void> {
    try {
      await this.request('POST', `/repos/${repo}/labels`, {
        name: spec.name,
        color: spec.color,
        description: spec.description,
      });
    } catch (err) {
      const message = String(err);
      if (!message.includes('(422)')) {
        throw err;
      }
    }
  }

  async addLabels(repo: string, prNumber: number, labels: readonly string[]): Promise<void> {
    const safe = [
      ...new Set(
        labels.filter((lbl) => ALLOWED_CUSTOM_PREFIXES.some((prefix) => lbl.startsWith(prefix))),
      ),
    ].sort();
    if (safe.length === 0) return;
    await this.request('POST', `/repos/${repo}/issues/${prNumber}/labels`, { labels: safe });
  }

  async removeLabel(repo: string, prNumber: number, label: string): Promise<void> {
    if (!ALLOWED_CUSTOM_PREFIXES.some((prefix) => label.startsWith(prefix))) {
      throw new Error(`Refusing to remove non-allowlisted PR label: ${label}`);
    }
    await this.request(
      'DELETE',
      `/repos/${repo}/issues/${prNumber}/labels/${encodeURIComponent(label)}`,
    );
  }

  async getWorkflowRun(repo: string, runId: number): Promise<WorkflowRunRecord> {
    const data = await this.request('GET', `/repos/${repo}/actions/runs/${runId}`);
    if (!data || typeof data !== 'object') {
      throw new Error(`GitHub API returned invalid workflow run payload for ${repo}#${runId}`);
    }
    const record = data as {
      readonly id?: unknown;
      readonly event?: unknown;
      readonly conclusion?: unknown;
      readonly head_sha?: unknown;
      readonly name?: unknown;
      readonly path?: unknown;
      readonly repository?: { readonly full_name?: unknown };
    };
    const id = Number(record.id ?? runId);
    const repositoryFullName =
      typeof record.repository?.full_name === 'string' ? record.repository.full_name : undefined;
    return {
      id,
      event: String(record.event ?? ''),
      conclusion: typeof record.conclusion === 'string' ? record.conclusion : null,
      headSha: String(record.head_sha ?? ''),
      repositoryFullName,
      workflowName: typeof record.name === 'string' ? record.name : undefined,
      workflowPath: typeof record.path === 'string' ? record.path : undefined,
    };
  }

  async listCommitPulls(repo: string, commitSha: string): Promise<readonly CommitPullRecord[]> {
    const pulls: CommitPullRecord[] = [];
    for (let page = 1; page <= 10; page += 1) {
      const data = await this.request(
        'GET',
        `/repos/${repo}/commits/${encodeURIComponent(commitSha)}/pulls?per_page=100&page=${page}`,
      );
      if (!Array.isArray(data) || data.length === 0) break;
      for (const item of data) {
        if (!item || typeof item !== 'object') continue;
        const record = item as {
          readonly number?: unknown;
          readonly state?: unknown;
          readonly head?: { readonly sha?: unknown };
          readonly base?: { readonly ref?: unknown };
        };
        const number = Number(record.number ?? 0);
        if (!Number.isSafeInteger(number) || number <= 0) continue;
        const headSha = typeof record.head?.sha === 'string' ? record.head.sha : undefined;
        const baseRef = typeof record.base?.ref === 'string' ? record.base.ref : undefined;
        pulls.push({
          number,
          state: typeof record.state === 'string' ? record.state : undefined,
          headSha,
          baseRef,
        });
      }
      if (data.length < 100) break;
    }
    return pulls;
  }

  async listPullRequestFiles(repo: string, prNumber: number): Promise<readonly PrFileRecord[]> {
    const files: PrFileRecord[] = [];
    for (let page = 1; page <= 30; page += 1) {
      const data = await this.request(
        'GET',
        `/repos/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`,
      );
      if (!Array.isArray(data) || data.length === 0) break;
      for (const item of data) {
        if (!item || typeof item !== 'object') continue;
        const record = item as {
          readonly filename?: unknown;
          readonly status?: unknown;
          readonly additions?: unknown;
          readonly deletions?: unknown;
          readonly changes?: unknown;
          readonly patch?: unknown;
          readonly previous_filename?: unknown;
        };
        if (typeof record.filename !== 'string' || !record.filename) continue;
        const additions = Number(record.additions ?? 0);
        const deletions = Number(record.deletions ?? 0);
        files.push({
          filename: record.filename,
          status: typeof record.status === 'string' ? record.status : 'modified',
          additions: Number.isFinite(additions) ? additions : 0,
          deletions: Number.isFinite(deletions) ? deletions : 0,
          changes:
            typeof record.changes === 'number' && Number.isFinite(record.changes)
              ? record.changes
              : additions + deletions,
          patch: typeof record.patch === 'string' ? record.patch : null,
          previousFilename:
            typeof record.previous_filename === 'string' ? record.previous_filename : null,
        });
      }
      if (data.length < 100) break;
    }
    return files;
  }
}

/**
 * Parses a comma-separated `allowed-labels` input into a strictly bounded label map.
 * Never allows protected governance, lane, or status labels even if requested.
 */
export function resolveAllowedLabelMap(
  allowedLabelsCsv?: string,
): ReadonlyMap<string, OrgLabelSpec> {
  const trimmed = (allowedLabelsCsv ?? '').trim();
  if (!trimmed) {
    return MANAGED_PR_LABELS;
  }

  const out = new Map<string, OrgLabelSpec>();
  for (const part of trimmed.split(/[,\r\n]+/)) {
    const name = part.trim();
    if (!name) continue;
    if (!ALLOWED_CUSTOM_PREFIXES.some((prefix) => name.startsWith(prefix))) {
      continue;
    }
    const canonical = MANAGED_PR_LABELS.get(name);
    if (canonical) {
      out.set(name, canonical);
    } else {
      out.set(name, {
        name,
        color: name.startsWith('review:') ? '1D76DB' : 'D93F0B',
        description: `Automated ${name} classification label`,
        category: name.startsWith('review:') ? 'review' : 'impact',
      });
    }
  }
  return out;
}

export function parsePrNumber(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid PR number: '${trimmed}'`);
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new Error(`Invalid PR number: '${trimmed}'`);
  }
  return num;
}

export function normalizeHeadSha(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!SHA40_RE.test(normalized)) {
    throw new Error(`Invalid head SHA: '${raw.trim()}' (expected 40-char lowercase hex)`);
  }
  return normalized;
}

export function validateWorkflowRun(run: WorkflowRunRecord, repo: string): string {
  if (run.event !== 'pull_request') {
    throw new Error(
      `Refusing workflow_run from unsupported event '${run.event}' (expected 'pull_request')`,
    );
  }
  if (run.conclusion !== 'success') {
    throw new Error(
      `Refusing workflow_run with conclusion '${run.conclusion ?? 'null'}' (expected 'success')`,
    );
  }
  if (
    run.repositoryFullName &&
    run.repositoryFullName.trim().toLowerCase() !== repo.trim().toLowerCase()
  ) {
    throw new Error(
      `Refusing workflow_run from different repository '${run.repositoryFullName}' (expected '${repo}')`,
    );
  }
  return normalizeHeadSha(run.headSha);
}

export function selectTargetPrNumber(
  candidates: readonly CommitPullRecord[],
  headSha: string,
  expectedPrNumber?: number,
): number {
  const normalizedSha = normalizeHeadSha(headSha);
  const matches = new Map<number, CommitPullRecord>();
  for (const candidate of candidates) {
    if (!Number.isSafeInteger(candidate.number) || candidate.number <= 0) continue;
    if (
      candidate.headSha !== undefined &&
      candidate.headSha.trim() !== '' &&
      candidate.headSha.trim().toLowerCase() !== normalizedSha
    ) {
      continue;
    }
    matches.set(candidate.number, candidate);
  }

  if (matches.size === 0) {
    throw new Error(`No pull request found for head SHA ${normalizedSha}`);
  }

  let resolved: number | undefined;
  if (matches.size > 1) {
    const openMatches = [...matches.values()].filter(
      (candidate) => candidate.state?.trim().toLowerCase() === 'open',
    );
    if (openMatches.length === 1 && openMatches[0] !== undefined) {
      resolved = openMatches[0].number;
    } else {
      const numbers = [...matches.keys()].sort((a, b) => a - b).join(', ');
      throw new Error(
        `Ambiguous PR lookup for head SHA ${normalizedSha}: associated with PRs #${numbers}`,
      );
    }
  } else {
    resolved = [...matches.keys()][0];
  }
  if (resolved === undefined) {
    throw new Error(`No pull request found for head SHA ${normalizedSha}`);
  }
  if (expectedPrNumber !== undefined) {
    if (!Number.isSafeInteger(expectedPrNumber) || expectedPrNumber <= 0) {
      throw new Error(`Invalid expected PR number: ${String(expectedPrNumber)}`);
    }
    if (expectedPrNumber !== resolved) {
      throw new Error(
        `PR number mismatch for head SHA ${normalizedSha}: expected #${expectedPrNumber}, resolved #${resolved}`,
      );
    }
  }
  return resolved;
}

export interface TrustedTargetPr {
  readonly prNumber: number;
  readonly headSha: string;
  readonly workflowRun?: WorkflowRunRecord;
}

export async function resolveTrustedTargetPr(options: {
  readonly client: PrSummaryApiClient;
  readonly repo: string;
  readonly workflowRunId?: number;
  readonly headSha?: string;
  readonly expectedPrNumber?: number;
}): Promise<TrustedTargetPr> {
  const { client, repo } = options;
  if (options.workflowRunId === undefined && options.headSha === undefined) {
    throw new Error('Either workflowRunId or headSha is required to resolve the target PR');
  }

  let workflowRun: WorkflowRunRecord | undefined;
  let effectiveHeadSha: string;

  if (options.workflowRunId !== undefined) {
    if (!Number.isSafeInteger(options.workflowRunId) || options.workflowRunId <= 0) {
      throw new Error(`Invalid workflow run id: ${String(options.workflowRunId)}`);
    }
    workflowRun = await client.getWorkflowRun(repo, options.workflowRunId);
    const runHeadSha = validateWorkflowRun(workflowRun, repo);
    if (options.headSha !== undefined) {
      const supplied = normalizeHeadSha(options.headSha);
      if (supplied !== runHeadSha) {
        throw new Error(
          `Supplied head SHA ${supplied} does not match workflow_run ${options.workflowRunId} head SHA ${runHeadSha}`,
        );
      }
    }
    effectiveHeadSha = runHeadSha;
  } else {
    effectiveHeadSha = normalizeHeadSha(options.headSha ?? '');
  }

  const candidates = await client.listCommitPulls(repo, effectiveHeadSha);
  const prNumber = selectTargetPrNumber(candidates, effectiveHeadSha, options.expectedPrNumber);
  return workflowRun
    ? { prNumber, headSha: effectiveHeadSha, workflowRun }
    : { prNumber, headSha: effectiveHeadSha };
}

export function validateSummaryMarkdown(markdown: string, marker: string): string {
  const trimmedMarker = marker.trim();
  if (!trimmedMarker.startsWith('<!--') || !trimmedMarker.endsWith('-->')) {
    throw new Error(`Sticky comment marker must be an HTML comment, got: '${marker}'`);
  }
  if (!markdown.trim()) {
    throw new Error('PR summary markdown is empty');
  }
  if (!markdown.includes(trimmedMarker)) {
    throw new Error(`PR summary markdown is missing required sticky marker '${trimmedMarker}'`);
  }
  return markdown;
}

const REVIEW_PRECEDENCE: readonly string[] = Object.freeze([
  'review:deep',
  'review:standard',
  'review:fast',
]);

export function enforceExclusivePrefix(
  labels: readonly string[],
  exclusivePrefix: string,
): string[] {
  const prefix = exclusivePrefix.trim();
  if (!prefix) return [...labels];

  const matching = labels.filter((lbl) => lbl.startsWith(prefix));
  if (matching.length <= 1) return [...labels];

  let winner = matching[0] ?? '';
  if (prefix === 'review:') {
    for (const candidate of REVIEW_PRECEDENCE) {
      if (matching.includes(candidate)) {
        winner = candidate;
        break;
      }
    }
  }
  return labels.filter((lbl) => !lbl.startsWith(prefix) || lbl === winner);
}

export function extractAllowlistedReportLabels(
  report: unknown,
  allowedMap: ReadonlyMap<string, OrgLabelSpec> = MANAGED_PR_LABELS,
  exclusivePrefix = DEFAULT_EXCLUSIVE_PREFIX,
): string[] {
  if (!report || typeof report !== 'object') return [];
  const rawLabels = (report as { readonly labels?: unknown }).labels;
  let candidates: unknown[] = [];

  if (Array.isArray(rawLabels)) {
    candidates = rawLabels;
  } else if (
    rawLabels &&
    typeof rawLabels === 'object' &&
    'all' in rawLabels &&
    Array.isArray((rawLabels as { readonly all?: unknown }).all)
  ) {
    candidates = (rawLabels as { readonly all: unknown[] }).all;
  }

  const unique = new Set<string>();
  for (const item of candidates) {
    if (typeof item === 'string' && allowedMap.has(item)) {
      unique.add(item);
    }
  }
  return enforceExclusivePrefix([...unique].sort(), exclusivePrefix);
}

export function computeManagedLabelDiff(
  currentLabels: ReadonlySet<string>,
  desiredLabels: readonly string[],
  allowedMap: ReadonlyMap<string, OrgLabelSpec> = MANAGED_PR_LABELS,
  exclusivePrefix = DEFAULT_EXCLUSIVE_PREFIX,
): { readonly toAdd: readonly string[]; readonly toRemove: readonly string[] } {
  const normalizedDesired = enforceExclusivePrefix(
    desiredLabels.filter((lbl) => allowedMap.has(lbl)),
    exclusivePrefix,
  );
  const desiredSet = new Set(normalizedDesired);
  const prefix = exclusivePrefix.trim();
  const hasDesiredExclusive = prefix
    ? normalizedDesired.some((lbl) => lbl.startsWith(prefix))
    : false;

  const toAdd = [...desiredSet].filter((lbl) => !currentLabels.has(lbl)).sort();
  const toRemove = [...currentLabels]
    .filter((lbl) => {
      if (desiredSet.has(lbl)) return false;
      if (allowedMap.has(lbl)) return true;
      if (hasDesiredExclusive && prefix && lbl.startsWith(prefix)) return true;
      return false;
    })
    .sort();
  return { toAdd, toRemove };
}

export interface UpsertSummaryResult {
  readonly action: 'created' | 'updated';
  readonly commentId: number;
  readonly labelsAdded: readonly string[];
  readonly labelsRemoved: readonly string[];
}

export async function upsertPrSummaryAndLabels(options: {
  readonly client: PrSummaryApiClient;
  readonly repo: string;
  readonly prNumber: number;
  readonly summaryMarkdown: string;
  readonly marker: string;
  readonly report?: unknown;
  readonly allowedLabelsCsv?: string;
  readonly exclusivePrefix?: string;
}): Promise<UpsertSummaryResult> {
  const { client, repo, prNumber, marker, report } = options;
  const exclusivePrefix = options.exclusivePrefix ?? DEFAULT_EXCLUSIVE_PREFIX;
  const allowedMap = resolveAllowedLabelMap(options.allowedLabelsCsv);
  const validatedBody = validateSummaryMarkdown(options.summaryMarkdown, marker);

  const existingComments = await client.listIssueComments(repo, prNumber);
  const existing = existingComments.find((comment) => comment.body.includes(marker.trim()));

  let action: 'created' | 'updated';
  let commentId: number;
  if (existing) {
    await client.updateIssueComment(repo, existing.id, validatedBody);
    action = 'updated';
    commentId = existing.id;
  } else {
    commentId = await client.createIssueComment(repo, prNumber, validatedBody);
    action = 'created';
  }

  let labelsAdded: readonly string[] = [];
  let labelsRemoved: readonly string[] = [];

  if (report !== undefined) {
    const desired = extractAllowlistedReportLabels(report, allowedMap, exclusivePrefix);
    if (desired.length > 0) {
      const current = await client.getIssueLabels(repo, prNumber);
      for (const lbl of desired) {
        const spec = allowedMap.get(lbl);
        if (spec) {
          await client.ensureLabel(repo, spec);
        }
      }
      const diff = computeManagedLabelDiff(current, desired, allowedMap, exclusivePrefix);
      for (const lbl of diff.toRemove) {
        await client.removeLabel(repo, prNumber, lbl);
      }
      if (diff.toAdd.length > 0) {
        await client.addLabels(repo, prNumber, diff.toAdd);
      }
      labelsAdded = diff.toAdd;
      labelsRemoved = diff.toRemove;
    }
  }

  return { action, commentId, labelsAdded, labelsRemoved };
}

export interface SyncPrDiffSummaryResult extends UpsertSummaryResult {
  readonly prNumber: number;
  readonly headSha: string;
  readonly report: PrDiffReport;
  readonly workflowRun?: WorkflowRunRecord;
}

/**
 * End-to-end pure API control-plane sync: resolve the trusted PR from
 * `workflow_run.head_sha` / `commits/{sha}/pulls`, fetch `pulls/{num}/files`,
 * classify diff impact inside the control plane, then upsert the sticky comment
 * and allowlisted labels.
 */
export async function syncPrDiffSummary(options: {
  readonly client: PrSummaryApiClient;
  readonly repo: string;
  readonly workflowRunId?: number;
  readonly headSha?: string;
  readonly expectedPrNumber?: number;
  readonly marker?: string;
  readonly allowedLabelsCsv?: string;
  readonly exclusivePrefix?: string;
  readonly profile?: RepoProfile;
}): Promise<SyncPrDiffSummaryResult> {
  const marker = options.marker ?? DEFAULT_SUMMARY_MARKER;
  const target = await resolveTrustedTargetPr({
    client: options.client,
    repo: options.repo,
    workflowRunId: options.workflowRunId,
    headSha: options.headSha,
    expectedPrNumber: options.expectedPrNumber,
  });

  const files = await options.client.listPullRequestFiles(options.repo, target.prNumber);
  const report = classifyPrDiff({
    repo: options.repo,
    files,
    headSha: target.headSha,
    profile: options.profile,
  });
  const summaryMarkdown = renderPrSummaryMarkdown({
    marker,
    repo: options.repo,
    prNumber: target.prNumber,
    headSha: target.headSha,
    report,
  });

  const upsert = await upsertPrSummaryAndLabels({
    client: options.client,
    repo: options.repo,
    prNumber: target.prNumber,
    summaryMarkdown,
    marker,
    report,
    allowedLabelsCsv: options.allowedLabelsCsv,
    exclusivePrefix: options.exclusivePrefix,
  });

  return target.workflowRun
    ? {
        ...upsert,
        prNumber: target.prNumber,
        headSha: target.headSha,
        report,
        workflowRun: target.workflowRun,
      }
    : { ...upsert, prNumber: target.prNumber, headSha: target.headSha, report };
}

export interface UpsertCliArgs {
  readonly workflowRunId?: string;
  readonly headSha?: string;
  readonly expectedPrNumber?: string;
  readonly marker: string;
  readonly allowedLabels?: string;
  readonly exclusivePrefix: string;
}

export function parseCliArgs(argv: readonly string[]): UpsertCliArgs {
  let workflowRunId: string | undefined;
  let headSha: string | undefined;
  let expectedPrNumber: string | undefined;
  let marker = DEFAULT_SUMMARY_MARKER;
  let allowedLabels: string | undefined;
  let exclusivePrefix = DEFAULT_EXCLUSIVE_PREFIX;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const next = argv[i + 1] ?? '';
    switch (arg) {
      case '--workflow-run-id':
        workflowRunId = next;
        i += 1;
        break;
      case '--head-sha':
        headSha = next;
        i += 1;
        break;
      case '--expected-pr-number':
      case '--pr-number':
        expectedPrNumber = next;
        i += 1;
        break;
      case '--marker':
        marker = next;
        i += 1;
        break;
      case '--allowed-labels':
        allowedLabels = next;
        i += 1;
        break;
      case '--exclusive-prefix':
        exclusivePrefix = next;
        i += 1;
        break;
      default:
        break;
    }
  }

  return {
    workflowRunId,
    headSha,
    expectedPrNumber,
    marker,
    allowedLabels,
    exclusivePrefix,
  };
}

async function main(): Promise<number> {
  const token = (process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? '').trim();
  const repo = (process.env.GITHUB_REPOSITORY ?? process.env.REPO ?? '').trim();
  if (!token || !repo) {
    process.stderr.write('[upsert-pr-summary] Missing GITHUB_TOKEN or GITHUB_REPOSITORY\n');
    return 1;
  }

  const args = parseCliArgs(process.argv.slice(2));
  if (args.workflowRunId === undefined && args.headSha === undefined) {
    process.stderr.write(
      '[upsert-pr-summary] Missing required --workflow-run-id or --head-sha argument\n',
    );
    return 1;
  }

  let workflowRunId: number | undefined;
  if (args.workflowRunId !== undefined) {
    const trimmed = args.workflowRunId.trim();
    if (!/^\d+$/.test(trimmed) || Number(trimmed) <= 0) {
      process.stderr.write(`[upsert-pr-summary] Invalid workflow run id: '${trimmed}'\n`);
      return 1;
    }
    workflowRunId = Number(trimmed);
  }

  let expectedPrNumber: number | undefined;
  if (args.expectedPrNumber !== undefined && args.expectedPrNumber.trim() !== '') {
    try {
      expectedPrNumber = parsePrNumber(args.expectedPrNumber);
    } catch (err) {
      process.stderr.write(`[upsert-pr-summary] ${String(err)}\n`);
      return 1;
    }
  }

  const client = new GitHubPrSummaryClient(token);
  const result = await syncPrDiffSummary({
    client,
    repo,
    workflowRunId,
    headSha: args.headSha,
    expectedPrNumber,
    marker: args.marker,
    allowedLabelsCsv: args.allowedLabels,
    exclusivePrefix: args.exclusivePrefix,
  });

  process.stdout.write(
    `[upsert-pr-summary] ${result.action} comment #${result.commentId} on ${repo}#${result.prNumber} @ ${result.headSha} (${result.report.labels.all.join(', ')}; +${result.labelsAdded.length}/-${result.labelsRemoved.length} labels).\n`,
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
      process.stderr.write(`[upsert-pr-summary] Fatal error: ${String(err)}\n`);
      process.exit(1);
    },
  );
}
