#!/usr/bin/env node
/**
 * Minimal-TCB allowlisted label & mutual-exclusion claim controller (Node 24+ native TS, zero deps).
 *
 * Designed to run inside `Qedium/.github` reusable workflows using the short-lived
 * `GITHUB_TOKEN` (never checking out untrusted PR code, no static PATs in agent sandboxes).
 *
 * Hard invariants:
 * 1. Strict label allowlist: automated claim/unclaim ONLY mutates `status:in-progress`,
 *    `status:blocked`, and `lane:agent-1`..`lane:agent-4`. Review/impact sync
 *    (`--sync-review-impact-labels`) ONLY mutates `review:*` and `impact:*` labels.
 *    Protected labels (`human:architecture`, `human:fast-track`, `agent:ready`, etc.)
 *    are never mutated.
 * 2. Mutual exclusion: If a target issue is already claimed (`status:in-progress`
 *    with a different `lane:agent-M`), a conflicting claim is rejected without
 *    overwriting the existing lock, and a diagnostic comment is posted.
 * 3. Architecture guard: Issues carrying `human:architecture` without
 *    `agent:ready` cannot be claimed by automated lanes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export interface OrgLabelSpec {
  readonly name: string;
  readonly color: string;
  readonly description: string;
  readonly category: 'lane' | 'status' | 'governance' | 'review' | 'impact';
  /** Optional repo short-name allowlist (omitted = all org repos). */
  readonly repos?: readonly string[];
}

/**
 * Canonical Qedium organization label taxonomy (SSOT for cross-repo automation).
 */
export const QEDIUM_ORG_LABELS: readonly OrgLabelSpec[] = Object.freeze([
  {
    name: 'lane:agent-1',
    color: '0E8A16',
    description: 'Claimed by automated execution lane agent-1',
    category: 'lane',
  },
  {
    name: 'lane:agent-2',
    color: '1D76DB',
    description: 'Claimed by automated execution lane agent-2',
    category: 'lane',
  },
  {
    name: 'lane:agent-3',
    color: '5319E7',
    description: 'Claimed by automated execution lane agent-3',
    category: 'lane',
  },
  {
    name: 'lane:agent-4',
    color: '006B75',
    description: 'Claimed by automated execution lane agent-4',
    category: 'lane',
  },
  {
    name: 'status:in-progress',
    color: 'FBCA04',
    description: 'Active mutual-exclusion execution lock',
    category: 'status',
  },
  {
    name: 'status:blocked',
    color: 'D93F0B',
    description: 'Execution paused pending external input or architecture decision',
    category: 'status',
  },
  {
    name: 'agent:ready',
    color: '0E8A16',
    description: 'Spec-locked task approved for automated agent execution',
    category: 'governance',
  },
  {
    name: 'human:architecture',
    color: 'B60205',
    description: 'Protected architecture/governance decision owned by maintainers',
    category: 'governance',
  },
  {
    name: 'human:fast-track',
    color: 'C5DEF5',
    description: 'Maintainer-approved fast-track exemption from strict bilingual PR format gate',
    category: 'governance',
  },
  {
    name: 'review:fast',
    color: '0E8A16',
    description: 'Low-risk docs/tests change; fast-track review',
    category: 'review',
  },
  {
    name: 'review:standard',
    color: '1D76DB',
    description: 'Standard code, curriculum, or workflow review',
    category: 'review',
  },
  {
    name: 'review:deep',
    color: 'B60205',
    description: 'High-risk TCB, runtime, or spec-boundary change; deep review required',
    category: 'review',
  },
  {
    name: 'impact:runtime',
    color: 'D93F0B',
    description: 'Modifies Lean 4 Wasm32/Wasm64 runtime, manifests, or worker execution',
    category: 'impact',
    repos: ['lean-init-ide', 'lean4-wasm'],
  },
  {
    name: 'impact:tcb',
    color: 'E99695',
    description: 'Touches high-risk core kernel/toolchain, security, or control-plane TCB paths',
    category: 'impact',
  },
  {
    name: 'impact:curriculum',
    color: 'BFD4F2',
    description: 'Modifies interactive lessons, NNG4 worlds, challenges, or pedagogy i18n',
    category: 'impact',
    repos: ['lean-init-ide'],
  },
  {
    name: 'impact:spec',
    color: 'FBCA04',
    description: 'Modifies formal specifications, axioms, manifests, or governance contracts',
    category: 'impact',
    repos: ['lean-techcore'],
  },
]);

export function orgLabelsForRepo(repo: string): readonly OrgLabelSpec[] {
  const shortName = repo.includes('/') ? (repo.split('/').pop() ?? repo) : repo;
  return QEDIUM_ORG_LABELS.filter((spec) => !spec.repos || spec.repos.includes(shortName));
}

export const LANE_LABELS: ReadonlySet<string> = new Set([
  'lane:agent-1',
  'lane:agent-2',
  'lane:agent-3',
  'lane:agent-4',
]);

export const STATUS_LABELS: ReadonlySet<string> = new Set(['status:in-progress', 'status:blocked']);

export const ALLOWED_LABELS: ReadonlySet<string> = new Set([...LANE_LABELS, ...STATUS_LABELS]);

export const REVIEW_IMPACT_LABELS: ReadonlyMap<string, OrgLabelSpec> = new Map(
  QEDIUM_ORG_LABELS.filter((spec) => spec.category === 'review' || spec.category === 'impact').map(
    (spec) => [spec.name, spec],
  ),
);

export const PROTECTED_HUMAN_LABEL = 'human:architecture';
export const READY_LABEL = 'agent:ready';
export const IN_PROGRESS_LABEL = 'status:in-progress';
export const BLOCKED_LABEL = 'status:blocked';

export const AUTHORIZED_COMMENT_ASSOCIATIONS: ReadonlySet<string> = new Set([
  'OWNER',
  'MEMBER',
  'COLLABORATOR',
]);

const ISSUE_REF_RE =
  /(?:\b(?:Refs|Ref|Part\s+of|Closes|Close|Fixes|Fix|Relates\s+to)\s*:?\s*(?:(?<repo>[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?#(?<num>\d+)\b|https:\/\/github\.com\/(?<url_repo>[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/(?<url_num>\d+))/gim;
const LANE_DIRECTIVE_RE = /(?:\b(?:Lane|Claim)\s*[:=]\s*|\blane:)(?:agent[-_])?(?<num>[1-4])\b/im;
const BRANCH_LANE_RE = /(?:^|[/._-])(?:lane|agent)[-_]?(?<num>[1-4])(?:$|[/._-])/i;
const BLOCKED_DIRECTIVE_RE = /^\s*Status\s*[:=]\s*blocked\b|\bstatus:blocked\b/im;
const SLASH_CLAIM_RE = /^\s*\/claim(?:\s+(?:lane:)?(?:agent[-_])?(?<num>[1-4]))?\s*$/im;
const SLASH_BLOCKED_RE = /^\s*\/blocked\b/im;
const SLASH_UNCLAIM_RE = /^\s*\/unclaim\b/im;

const REVIEW_PRECEDENCE: readonly string[] = Object.freeze([
  'review:deep',
  'review:standard',
  'review:fast',
]);

export interface LabelAction {
  readonly issueNumber: number;
  readonly add: readonly string[];
  readonly remove: readonly string[];
  readonly commentTarget?: number;
  readonly commentBody?: string;
}

export interface AgentLabelApiClient {
  getIssueLabels(repo: string, issueNumber: number): Promise<Set<string>>;
  addLabels(repo: string, issueNumber: number, labels: readonly string[]): Promise<void>;
  removeLabel(repo: string, issueNumber: number, label: string): Promise<void>;
  postComment(repo: string, issueNumber: number, body: string): Promise<void>;
  ensureLabel?(repo: string, spec: OrgLabelSpec): Promise<void>;
  addManagedLabels?(repo: string, issueNumber: number, labels: readonly string[]): Promise<void>;
  removeManagedLabel?(repo: string, issueNumber: number, label: string): Promise<void>;
}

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

export function extractSameRepoIssues(text: string, currentRepo: string): number[] {
  const seen = new Set<number>();
  const ordered: number[] = [];
  ISSUE_REF_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ISSUE_REF_RE.exec(text)) !== null) {
    const groups = match.groups;
    const refRepo = groups?.repo || groups?.url_repo;
    if (refRepo && refRepo.toLowerCase() !== currentRepo.toLowerCase()) {
      continue;
    }
    const numStr = groups?.num || groups?.url_num;
    if (!numStr) continue;
    const num = Number.parseInt(numStr, 10);
    if (Number.isSafeInteger(num) && num > 0 && !seen.has(num)) {
      seen.add(num);
      ordered.push(num);
    }
  }
  return ordered;
}

export function extractLaneLabel(title: string, body: string, branch = ''): string | null {
  for (const text of [body, title]) {
    const match = LANE_DIRECTIVE_RE.exec(text);
    if (match?.groups?.num) {
      return `lane:agent-${match.groups.num}`;
    }
  }
  if (branch) {
    const branchMatch = BRANCH_LANE_RE.exec(branch);
    if (branchMatch?.groups?.num) {
      return `lane:agent-${branchMatch.groups.num}`;
    }
  }
  return null;
}

export function computeClaimTransition(options: {
  readonly issueNumber: number;
  readonly currentLabels: ReadonlySet<string>;
  readonly requestedLane: string | null;
  readonly blocked: boolean;
  readonly commentTarget: number;
}): LabelAction {
  const { issueNumber, currentLabels, requestedLane, blocked, commentTarget } = options;

  if (requestedLane !== null && !LANE_LABELS.has(requestedLane)) {
    throw new Error(`Invalid lane label: ${requestedLane}`);
  }

  if (currentLabels.has(PROTECTED_HUMAN_LABEL) && !currentLabels.has(READY_LABEL)) {
    return {
      issueNumber,
      add: [],
      remove: [],
      commentTarget,
      commentBody: `Cannot claim \`#${issueNumber}\`: issue carries \`${PROTECTED_HUMAN_LABEL}\` without \`${READY_LABEL}\`.`,
    };
  }

  const existingLanes = [...currentLabels].filter((lbl) => LANE_LABELS.has(lbl)).sort();

  if (
    currentLabels.has(BLOCKED_LABEL) &&
    !blocked &&
    (existingLanes.length === 0 || requestedLane === null || !existingLanes.includes(requestedLane))
  ) {
    return {
      issueNumber,
      add: [],
      remove: [],
      commentTarget,
      commentBody: `Cannot claim \`#${issueNumber}\`: issue is currently marked \`${BLOCKED_LABEL}\`.`,
    };
  }

  if (
    currentLabels.has(IN_PROGRESS_LABEL) &&
    existingLanes.length > 0 &&
    ((!blocked && requestedLane === null) ||
      (requestedLane !== null && existingLanes.some((lbl) => lbl !== requestedLane)))
  ) {
    const holders = existingLanes.map((lbl) => `\`${lbl}\``).join(', ');
    const reqDesc = requestedLane ? `\`${requestedLane}\`` : 'an unspecified lane';
    return {
      issueNumber,
      add: [],
      remove: [],
      commentTarget,
      commentBody: `Mutual-exclusion claim conflict on \`#${issueNumber}\`: already locked by ${holders} (\`${IN_PROGRESS_LABEL}\`); refusing overwrite for ${reqDesc}.`,
    };
  }

  const toAdd: string[] = [];
  const toRemove: string[] = [];

  if (blocked) {
    if (!currentLabels.has(BLOCKED_LABEL)) toAdd.push(BLOCKED_LABEL);
    if (currentLabels.has(IN_PROGRESS_LABEL)) toRemove.push(IN_PROGRESS_LABEL);
  } else {
    if (!currentLabels.has(IN_PROGRESS_LABEL)) toAdd.push(IN_PROGRESS_LABEL);
    if (currentLabels.has(BLOCKED_LABEL)) toRemove.push(BLOCKED_LABEL);
  }

  if (requestedLane && !currentLabels.has(requestedLane)) {
    toAdd.push(requestedLane);
  }

  return {
    issueNumber,
    add: toAdd.filter((lbl) => ALLOWED_LABELS.has(lbl)).sort(),
    remove: toRemove.filter((lbl) => ALLOWED_LABELS.has(lbl)).sort(),
  };
}

export function computeReleaseTransition(options: {
  readonly issueNumber: number;
  readonly currentLabels: ReadonlySet<string>;
  readonly requestedLane: string | null;
}): LabelAction {
  const { issueNumber, currentLabels, requestedLane } = options;
  const toRemove: string[] = [];

  for (const statusLbl of [IN_PROGRESS_LABEL, BLOCKED_LABEL]) {
    if (currentLabels.has(statusLbl)) {
      toRemove.push(statusLbl);
    }
  }

  if (requestedLane !== null) {
    if (currentLabels.has(requestedLane)) {
      toRemove.push(requestedLane);
    }
  } else {
    for (const laneLbl of [...LANE_LABELS].sort()) {
      if (currentLabels.has(laneLbl)) {
        toRemove.push(laneLbl);
      }
    }
  }

  return {
    issueNumber,
    add: [],
    remove: toRemove.filter((lbl) => ALLOWED_LABELS.has(lbl)).sort(),
  };
}

export async function applyAction(
  client: AgentLabelApiClient,
  repo: string,
  action: LabelAction,
): Promise<void> {
  if (action.add.length > 0) {
    await client.addLabels(repo, action.issueNumber, action.add);
  }
  for (const lbl of action.remove) {
    await client.removeLabel(repo, action.issueNumber, lbl);
  }
  if (action.commentTarget !== undefined && action.commentBody) {
    await client.postComment(repo, action.commentTarget, action.commentBody);
  }
}

export interface SyncReviewImpactResult {
  readonly prNumber: number;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly dryRun: boolean;
}

/**
 * Syncs allowlisted `review:*` and `impact:*` labels on a PR without ever touching
 * protected governance, lane, or status labels.
 */
export async function syncReviewImpactLabels(options: {
  readonly client: AgentLabelApiClient;
  readonly repo: string;
  readonly prNumber: number;
  readonly desiredLabels: readonly string[];
  readonly allowedLabelsCsv?: string;
  readonly exclusivePrefix?: string;
  readonly dryRun?: boolean;
}): Promise<SyncReviewImpactResult> {
  const { client, repo, prNumber, dryRun = false } = options;
  const exclusivePrefix = (options.exclusivePrefix ?? 'review:').trim();

  const allowedMap = new Map<string, OrgLabelSpec>();
  const trimmedCsv = (options.allowedLabelsCsv ?? '').trim();
  if (!trimmedCsv) {
    for (const [k, v] of REVIEW_IMPACT_LABELS) allowedMap.set(k, v);
  } else {
    for (const part of trimmedCsv.split(/[,\r\n]+/)) {
      const name = part.trim();
      if (!name || (!name.startsWith('review:') && !name.startsWith('impact:'))) continue;
      allowedMap.set(
        name,
        REVIEW_IMPACT_LABELS.get(name) ?? {
          name,
          color: name.startsWith('review:') ? '1D76DB' : 'D93F0B',
          description: `Automated ${name} classification label`,
          category: name.startsWith('review:') ? 'review' : 'impact',
        },
      );
    }
  }

  let filteredDesired = [
    ...new Set(options.desiredLabels.map((l) => l.trim()).filter((l) => allowedMap.has(l))),
  ].sort();

  if (exclusivePrefix) {
    const matching = filteredDesired.filter((lbl) => lbl.startsWith(exclusivePrefix));
    if (matching.length > 1) {
      let winner = matching[0] ?? '';
      if (exclusivePrefix === 'review:') {
        for (const candidate of REVIEW_PRECEDENCE) {
          if (matching.includes(candidate)) {
            winner = candidate;
            break;
          }
        }
      }
      filteredDesired = filteredDesired.filter(
        (lbl) => !lbl.startsWith(exclusivePrefix) || lbl === winner,
      );
    }
  }

  const current = await client.getIssueLabels(repo, prNumber);
  const desiredSet = new Set(filteredDesired);
  const hasExclusive = exclusivePrefix
    ? filteredDesired.some((lbl) => lbl.startsWith(exclusivePrefix))
    : false;

  const added = [...desiredSet].filter((lbl) => !current.has(lbl)).sort();
  const removed = [...current]
    .filter((lbl) => {
      if (desiredSet.has(lbl)) return false;
      if (allowedMap.has(lbl)) return true;
      if (hasExclusive && exclusivePrefix && lbl.startsWith(exclusivePrefix)) return true;
      return false;
    })
    .sort();

  if (!dryRun) {
    for (const lbl of desiredSet) {
      const spec = allowedMap.get(lbl);
      if (spec && client.ensureLabel) {
        await client.ensureLabel(repo, spec);
      }
    }
    for (const lbl of removed) {
      if (client.removeManagedLabel) {
        await client.removeManagedLabel(repo, prNumber, lbl);
      } else {
        await client.removeLabel(repo, prNumber, lbl);
      }
    }
    if (added.length > 0) {
      if (client.addManagedLabels) {
        await client.addManagedLabels(repo, prNumber, added);
      } else {
        await client.addLabels(repo, prNumber, added);
      }
    }
  }

  return { prNumber, added, removed, dryRun };
}

export interface PullRequestEventPayload {
  readonly action?: string;
  readonly pull_request?: {
    readonly number?: number;
    readonly title?: string;
    readonly body?: string | null;
    readonly head?: { readonly ref?: string };
  };
}

export async function handlePullRequestEvent(
  client: AgentLabelApiClient,
  repo: string,
  payload: PullRequestEventPayload,
): Promise<LabelAction[]> {
  const actionName = String(payload.action ?? '');
  const pr = payload.pull_request;
  if (!pr || typeof pr !== 'object') return [];

  const prNumber = Number(pr.number ?? 0);
  const title = String(pr.title ?? '');
  const body = String(pr.body ?? '');
  const branch = String(pr.head?.ref ?? '');

  const issues = extractSameRepoIssues(`${title}\n${body}`, repo);
  if (issues.length === 0) return [];

  const lane = extractLaneLabel(title, body, branch);
  const isBlocked = BLOCKED_DIRECTIVE_RE.test(`${title}\n${body}`);

  const planned: LabelAction[] = [];
  for (const issueNumber of issues) {
    if (issueNumber === prNumber) continue;
    const currentLabels = await client.getIssueLabels(repo, issueNumber);

    if (actionName === 'closed') {
      planned.push(computeReleaseTransition({ issueNumber, currentLabels, requestedLane: lane }));
    } else if (
      actionName === 'opened' ||
      actionName === 'reopened' ||
      actionName === 'edited' ||
      actionName === 'ready_for_review' ||
      actionName === 'converted_to_draft'
    ) {
      planned.push(
        computeClaimTransition({
          issueNumber,
          currentLabels,
          requestedLane: lane,
          blocked: isBlocked,
          commentTarget: prNumber,
        }),
      );
    }
  }

  const hasValidClaim = planned.some((act) => act.commentBody === undefined);
  const actions: LabelAction[] = [];
  for (let act of planned) {
    if (
      hasValidClaim &&
      act.commentBody !== undefined &&
      act.commentBody.includes(PROTECTED_HUMAN_LABEL)
    ) {
      act = {
        issueNumber: act.issueNumber,
        add: act.add,
        remove: act.remove,
      };
    }
    await applyAction(client, repo, act);
    actions.push(act);
  }
  return actions;
}

export interface IssueCommentEventPayload {
  readonly action?: string;
  readonly issue?: {
    readonly number?: number;
    readonly pull_request?: unknown;
    readonly labels?: readonly { readonly name?: string }[];
  };
  readonly comment?: {
    readonly body?: string | null;
    readonly author_association?: string;
    readonly user?: { readonly login?: string };
  };
}

export async function handleIssueCommentEvent(
  client: AgentLabelApiClient,
  repo: string,
  payload: IssueCommentEventPayload,
): Promise<LabelAction[]> {
  if (String(payload.action ?? '') !== 'created') return [];
  const issue = payload.issue;
  const comment = payload.comment;
  if (!issue || !comment) return [];
  if ('pull_request' in issue && issue.pull_request !== undefined) return [];

  const login = String(comment.user?.login ?? '');
  if (login.endsWith('[bot]')) return [];

  const assoc = String(comment.author_association ?? '');
  if (!AUTHORIZED_COMMENT_ASSOCIATIONS.has(assoc)) return [];

  const issueNumber = Number(issue.number ?? 0);
  if (!Number.isSafeInteger(issueNumber) || issueNumber <= 0) return [];

  const body = String(comment.body ?? '');
  const currentLabels = new Set<string>();
  for (const lbl of issue.labels ?? []) {
    if (typeof lbl?.name === 'string' && lbl.name) {
      currentLabels.add(lbl.name);
    }
  }

  const claimMatch = SLASH_CLAIM_RE.exec(body);
  if (claimMatch) {
    const laneNum = claimMatch.groups?.num;
    const lane = laneNum ? `lane:agent-${laneNum}` : null;
    const act = computeClaimTransition({
      issueNumber,
      currentLabels,
      requestedLane: lane,
      blocked: false,
      commentTarget: issueNumber,
    });
    await applyAction(client, repo, act);
    return [act];
  }

  if (SLASH_BLOCKED_RE.test(body)) {
    const act = computeClaimTransition({
      issueNumber,
      currentLabels,
      requestedLane: null,
      blocked: true,
      commentTarget: issueNumber,
    });
    await applyAction(client, repo, act);
    return [act];
  }

  if (SLASH_UNCLAIM_RE.test(body)) {
    const act = computeReleaseTransition({
      issueNumber,
      currentLabels,
      requestedLane: null,
    });
    await applyAction(client, repo, act);
    return [act];
  }

  return [];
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
