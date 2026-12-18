/**
 * Directive parsing, mutual-exclusion state transitions, and event handlers
 * for the Qedium allowlisted label controller (Node 24+ native TS, zero deps).
 */
import {
  ALLOWED_LABELS,
  AUTHORIZED_COMMENT_ASSOCIATIONS,
  BLOCKED_LABEL,
  IN_PROGRESS_LABEL,
  LANE_LABELS,
  PROTECTED_HUMAN_LABEL,
  READY_LABEL,
  REVIEW_IMPACT_LABELS,
  REVIEW_PRECEDENCE,
  type OrgLabelSpec,
} from './org-label-catalog.ts';

const ISSUE_REF_RE =
  /(?:\b(?:Refs|Ref|Part\s+of|Closes|Close|Fixes|Fix|Relates\s+to)\s*:?\s*(?:(?<repo>[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?#(?<num>\d+)\b|https:\/\/github\.com\/(?<url_repo>[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/(?<url_num>\d+))/gim;
const LANE_DIRECTIVE_RE = /(?:\b(?:Lane|Claim)\s*[:=]\s*|\blane:)(?:agent[-_])?(?<num>[1-4])\b/im;
const BRANCH_LANE_RE = /(?:^|[/._-])(?:lane|agent)[-_]?(?<num>[1-4])(?:$|[/._-])/i;
const BLOCKED_DIRECTIVE_RE = /^\s*Status\s*[:=]\s*blocked\b|\bstatus:blocked\b/im;
const SLASH_CLAIM_RE = /^\s*\/claim(?:\s+(?:lane:)?(?:agent[-_])?(?<num>[1-4]))?\s*$/im;
const SLASH_BLOCKED_RE = /^\s*\/blocked\b/im;
const SLASH_UNCLAIM_RE = /^\s*\/unclaim\b/im;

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
