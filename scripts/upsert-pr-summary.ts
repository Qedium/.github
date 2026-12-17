#!/usr/bin/env node
/**
 * Minimal-TCB sticky PR summary commenter & allowlisted review/impact label syncer
 * (Node 24+ native TS, zero external runtime dependencies).
 *
 * Designed for two-stage `workflow_run` PR comment workflows that NEVER check out
 * untrusted PR code. Guards artifact paths against traversal (`resolveWithinArtifact`),
 * validates the HTML sticky marker before posting/updating, and strictly restricts
 * label mutations to allowlisted `review:*` and `impact:*` labels.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { QEDIUM_ORG_LABELS, type OrgLabelSpec } from './sync-agent-labels.ts';

export const DEFAULT_SUMMARY_MARKER = '<!-- qedium-pr-summary -->';
export const DEFAULT_EXCLUSIVE_PREFIX = 'review:';

export const MANAGED_PR_LABELS: ReadonlyMap<string, OrgLabelSpec> = new Map(
  QEDIUM_ORG_LABELS.filter((spec) => spec.category === 'review' || spec.category === 'impact').map(
    (spec) => [spec.name, spec],
  ),
);

const ALLOWED_CUSTOM_PREFIXES: readonly string[] = Object.freeze(['review:', 'impact:']);

export interface PrCommentRecord {
  readonly id: number;
  readonly body: string;
}

export interface PrSummaryApiClient {
  listIssueComments(repo: string, prNumber: number): Promise<readonly PrCommentRecord[]>;
  createIssueComment(repo: string, prNumber: number, body: string): Promise<number>;
  updateIssueComment(repo: string, commentId: number, body: string): Promise<void>;
  getIssueLabels(repo: string, prNumber: number): Promise<Set<string>>;
  ensureLabel(repo: string, spec: OrgLabelSpec): Promise<void>;
  addLabels(repo: string, prNumber: number, labels: readonly string[]): Promise<void>;
  removeLabel(repo: string, prNumber: number, label: string): Promise<void>;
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
}

/**
 * Resolves a relative file path strictly inside `artifactDir`, rejecting absolute
 * paths, NUL bytes, and `..` path traversal escapes.
 */
export function resolveWithinArtifact(artifactDir: string, relativePath: string): string {
  const trimmed = relativePath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error(`Invalid artifact file path: '${relativePath}'`);
  }
  if (isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    throw new Error(`Artifact file path must be relative: '${relativePath}'`);
  }
  const baseDir = resolve(artifactDir);
  const candidate = resolve(baseDir, trimmed);
  const rel = relative(baseDir, candidate);
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw new Error(`Artifact path escapes artifact directory: '${relativePath}'`);
  }
  return candidate;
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

export interface UpsertCliArgs {
  readonly artifactDir?: string;
  readonly prNumber?: string;
  readonly prNumberFile?: string;
  readonly summaryFile: string;
  readonly reportFile?: string;
  readonly marker: string;
  readonly allowedLabels?: string;
  readonly exclusivePrefix: string;
}

export function parseCliArgs(argv: readonly string[]): UpsertCliArgs {
  let artifactDir: string | undefined;
  let prNumber: string | undefined;
  let prNumberFile: string | undefined;
  let summaryFile = '';
  let reportFile: string | undefined;
  let marker = DEFAULT_SUMMARY_MARKER;
  let allowedLabels: string | undefined;
  let exclusivePrefix = DEFAULT_EXCLUSIVE_PREFIX;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const next = argv[i + 1] ?? '';
    switch (arg) {
      case '--artifact-dir':
        artifactDir = next;
        i += 1;
        break;
      case '--pr-number':
        prNumber = next;
        i += 1;
        break;
      case '--pr-number-file':
        prNumberFile = next;
        i += 1;
        break;
      case '--summary-file':
        summaryFile = next;
        i += 1;
        break;
      case '--report-file':
        reportFile = next;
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
    artifactDir,
    prNumber,
    prNumberFile,
    summaryFile,
    reportFile,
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
  const resolveFile = (filePath: string): string =>
    args.artifactDir ? resolveWithinArtifact(args.artifactDir, filePath) : resolve(filePath);

  const rawPrNum = args.prNumberFile
    ? readFileSync(resolveFile(args.prNumberFile), 'utf8')
    : (args.prNumber ?? '');
  const prNumber = parsePrNumber(rawPrNum);

  if (!args.summaryFile) {
    process.stderr.write('[upsert-pr-summary] Missing required --summary-file argument\n');
    return 1;
  }
  const summaryMarkdown = readFileSync(resolveFile(args.summaryFile), 'utf8');

  let report: unknown;
  if (args.reportFile) {
    const resolvedReport = resolveFile(args.reportFile);
    if (existsSync(resolvedReport)) {
      const rawReport = readFileSync(resolvedReport, 'utf8').trim();
      if (rawReport) {
        report = JSON.parse(rawReport) as unknown;
      }
    }
  }

  const client = new GitHubPrSummaryClient(token);
  const result = await upsertPrSummaryAndLabels({
    client,
    repo,
    prNumber,
    summaryMarkdown,
    marker: args.marker,
    report,
    allowedLabelsCsv: args.allowedLabels,
    exclusivePrefix: args.exclusivePrefix,
  });

  process.stdout.write(
    `[upsert-pr-summary] ${result.action} comment #${result.commentId} on ${repo}#${prNumber} (+${result.labelsAdded.length}/-${result.labelsRemoved.length} labels).\n`,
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
