import { describe, expect, it } from 'vitest';
import {
  ALLOWED_LABELS,
  computeClaimTransition,
  computeReleaseTransition,
  extractLaneLabel,
  extractSameRepoIssues,
  handleIssueCommentEvent,
  handlePullRequestEvent,
  parseReviewImpactCliArgs,
  QEDIUM_ORG_LABELS,
  orgLabelsForRepo,
  syncReviewImpactLabels,
  type AgentLabelApiClient,
  type OrgLabelSpec,
} from './sync-agent-labels.ts';

class MockApiClient implements AgentLabelApiClient {
  readonly labelsByIssue = new Map<number, Set<string>>();
  readonly added: Array<{ issueNumber: number; labels: string[] }> = [];
  readonly removed: Array<{ issueNumber: number; label: string }> = [];
  readonly comments: Array<{ issueNumber: number; body: string }> = [];
  readonly ensured: string[] = [];

  constructor(initial: Record<number, string[]> = {}) {
    for (const [k, v] of Object.entries(initial)) {
      this.labelsByIssue.set(Number(k), new Set(v));
    }
  }

  async getIssueLabels(_repo: string, issueNumber: number): Promise<Set<string>> {
    return new Set(this.labelsByIssue.get(issueNumber) ?? []);
  }

  async addLabels(_repo: string, issueNumber: number, labels: readonly string[]): Promise<void> {
    this.added.push({ issueNumber, labels: [...labels] });
    const set = this.labelsByIssue.get(issueNumber) ?? new Set<string>();
    for (const lbl of labels) set.add(lbl);
    this.labelsByIssue.set(issueNumber, set);
  }

  async removeLabel(_repo: string, issueNumber: number, label: string): Promise<void> {
    this.removed.push({ issueNumber, label });
    this.labelsByIssue.get(issueNumber)?.delete(label);
  }

  async ensureLabel(_repo: string, spec: OrgLabelSpec): Promise<void> {
    this.ensured.push(spec.name);
  }

  async addManagedLabels(
    repo: string,
    issueNumber: number,
    labels: readonly string[],
  ): Promise<void> {
    await this.addLabels(repo, issueNumber, labels);
  }

  async removeManagedLabel(repo: string, issueNumber: number, label: string): Promise<void> {
    await this.removeLabel(repo, issueNumber, label);
  }

  async postComment(_repo: string, issueNumber: number, body: string): Promise<void> {
    this.comments.push({ issueNumber, body });
  }
}

describe('QEDIUM_ORG_LABELS taxonomy & allowlist', () => {
  it('exports all canonical Qedium org labels and keeps automated allowlist strict', () => {
    const names = new Set(QEDIUM_ORG_LABELS.map((spec) => spec.name));
    for (const required of [
      'lane:agent-1',
      'lane:agent-2',
      'lane:agent-3',
      'lane:agent-4',
      'status:in-progress',
      'status:blocked',
      'agent:ready',
      'human:architecture',
      'human:fast-track',
      'review:fast',
      'review:standard',
      'review:deep',
      'impact:runtime',
      'impact:tcb',
      'impact:curriculum',
      'impact:spec',
    ]) {
      expect(names.has(required)).toBe(true);
    }

    expect([...ALLOWED_LABELS].sort()).toEqual([
      'lane:agent-1',
      'lane:agent-2',
      'lane:agent-3',
      'lane:agent-4',
      'status:blocked',
      'status:in-progress',
    ]);
  });
});

describe('extractSameRepoIssues & extractLaneLabel', () => {
  it('extracts same-repo issue references and ignores cross-repo references', () => {
    const text =
      'Closes #42, Refs Qedium/lean-init-ide#55, Fixes Qedium/lean4-wasm#99, https://github.com/Qedium/lean-init-ide/issues/77';
    expect(extractSameRepoIssues(text, 'Qedium/lean-init-ide')).toEqual([42, 55, 77]);
  });

  it('extracts lane from PR body, title, or branch name', () => {
    expect(extractLaneLabel('feat: stuff', 'Lane: agent-2\nCloses #10')).toBe('lane:agent-2');
    expect(extractLaneLabel('feat(lane:agent-3): stuff', '')).toBe('lane:agent-3');
    expect(extractLaneLabel('feat: stuff', '', 'agent-4/wasm-fix')).toBe('lane:agent-4');
    expect(extractLaneLabel('feat: stuff', '', 'feat/lane1-cleanup')).toBe('lane:agent-1');
    expect(extractLaneLabel('feat: stuff', '', 'feat/misc')).toBeNull();
  });
});

describe('computeClaimTransition & computeReleaseTransition', () => {
  it('blocks claiming human:architecture issues unless agent:ready is present', () => {
    const blocked = computeClaimTransition({
      issueNumber: 12,
      currentLabels: new Set(['human:architecture']),
      requestedLane: 'lane:agent-1',
      blocked: false,
      commentTarget: 12,
    });
    expect(blocked.add).toEqual([]);
    expect(blocked.remove).toEqual([]);
    expect(blocked.commentBody).toContain('human:architecture');

    const allowed = computeClaimTransition({
      issueNumber: 12,
      currentLabels: new Set(['human:architecture', 'agent:ready']),
      requestedLane: 'lane:agent-1',
      blocked: false,
      commentTarget: 12,
    });
    expect(allowed.add).toEqual(['lane:agent-1', 'status:in-progress']);
    expect(allowed.commentBody).toBeUndefined();
  });

  it('enforces mutual exclusion when another lane already holds status:in-progress', () => {
    const conflict = computeClaimTransition({
      issueNumber: 20,
      currentLabels: new Set(['status:in-progress', 'lane:agent-1']),
      requestedLane: 'lane:agent-2',
      blocked: false,
      commentTarget: 99,
    });
    expect(conflict.add).toEqual([]);
    expect(conflict.remove).toEqual([]);
    expect(conflict.commentTarget).toBe(99);
    expect(conflict.commentBody).toContain('Mutual-exclusion claim conflict');
    expect(conflict.commentBody).toContain('`lane:agent-1`');
  });

  it('releases only allowlisted status and lane labels without touching protected labels', () => {
    const release = computeReleaseTransition({
      issueNumber: 25,
      currentLabels: new Set(['status:in-progress', 'lane:agent-3', 'agent:ready', 'impact:tcb']),
      requestedLane: null,
    });
    expect(release.add).toEqual([]);
    expect(release.remove).toEqual(['lane:agent-3', 'status:in-progress']);
  });
});

describe('syncReviewImpactLabels & CLI', () => {
  it('syncs review/impact labels with exclusive review:* prefix and never mutates protected labels', async () => {
    const client = new MockApiClient({
      55: ['review:fast', 'impact:curriculum', 'human:architecture', 'lane:agent-1'],
    });

    const result = await syncReviewImpactLabels({
      client,
      repo: 'Qedium/lean-init-ide',
      prNumber: 55,
      desiredLabels: ['review:fast', 'review:deep', 'impact:runtime', 'human:fast-track'],
    });

    expect(result.added).toEqual(['impact:runtime', 'review:deep']);
    expect(result.removed).toEqual(['impact:curriculum', 'review:fast']);
    expect(client.labelsByIssue.get(55)).toEqual(
      new Set(['human:architecture', 'lane:agent-1', 'impact:runtime', 'review:deep']),
    );
  });

  it('parses --sync-review-impact-labels CLI flags', () => {
    const args = parseReviewImpactCliArgs(
      [
        '--sync-review-impact-labels',
        '--repo',
        'Qedium/lean4-wasm',
        '--pr',
        '19',
        '--labels',
        'review:deep,impact:runtime',
        '--exclusive-prefix',
        'review:',
        '--dry-run',
      ],
      {},
    );
    expect(args).toEqual({
      enabled: true,
      repo: 'Qedium/lean4-wasm',
      prNumber: 19,
      labelsCsv: 'review:deep,impact:runtime',
      reportFile: '',
      allowedLabelsCsv: '',
      exclusivePrefix: 'review:',
      dryRun: true,
    });
  });
});

describe('event handlers', () => {
  it('handles /claim, /blocked, and /unclaim from authorized users and rejects unauthorized/bot comments', async () => {
    const client = new MockApiClient({ 30: ['agent:ready'] });

    const unauth = await handleIssueCommentEvent(client, 'Qedium/lean-init-ide', {
      action: 'created',
      issue: { number: 30, labels: [{ name: 'agent:ready' }] },
      comment: {
        body: '/claim lane:agent-1',
        author_association: 'NONE',
        user: { login: 'stranger' },
      },
    });
    expect(unauth).toEqual([]);

    const bot = await handleIssueCommentEvent(client, 'Qedium/lean-init-ide', {
      action: 'created',
      issue: { number: 30, labels: [{ name: 'agent:ready' }] },
      comment: {
        body: '/claim lane:agent-1',
        author_association: 'OWNER',
        user: { login: 'github-actions[bot]' },
      },
    });
    expect(bot).toEqual([]);

    const claimed = await handleIssueCommentEvent(client, 'Qedium/lean-init-ide', {
      action: 'created',
      issue: { number: 30, labels: [{ name: 'agent:ready' }] },
      comment: {
        body: '/claim lane:agent-2',
        author_association: 'OWNER',
        user: { login: 'maintainer' },
      },
    });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.add).toEqual(['lane:agent-2', 'status:in-progress']);

    const blocked = await handleIssueCommentEvent(client, 'Qedium/lean-init-ide', {
      action: 'created',
      issue: {
        number: 30,
        labels: [{ name: 'agent:ready' }, { name: 'lane:agent-2' }, { name: 'status:in-progress' }],
      },
      comment: {
        body: '/blocked waiting on upstream',
        author_association: 'COLLABORATOR',
        user: { login: 'collab' },
      },
    });
    expect(blocked[0]?.add).toEqual(['status:blocked']);
    expect(blocked[0]?.remove).toEqual(['status:in-progress']);

    const unclaimed = await handleIssueCommentEvent(client, 'Qedium/lean-init-ide', {
      action: 'created',
      issue: {
        number: 30,
        labels: [{ name: 'agent:ready' }, { name: 'lane:agent-2' }, { name: 'status:blocked' }],
      },
      comment: {
        body: '/unclaim',
        author_association: 'MEMBER',
        user: { login: 'member' },
      },
    });
    expect(unclaimed[0]?.remove).toEqual(['lane:agent-2', 'status:blocked']);
  });

  it('claims on PR open and releases on PR close', async () => {
    const client = new MockApiClient({ 40: ['agent:ready'] });

    const opened = await handlePullRequestEvent(client, 'Qedium/lean-init-ide', {
      action: 'opened',
      pull_request: {
        number: 101,
        title: 'feat: implement feature',
        body: 'Closes #40\nLane: agent-3',
        head: { ref: 'feat/something' },
      },
    });
    expect(opened).toHaveLength(1);
    expect(client.labelsByIssue.get(40)).toEqual(
      new Set(['agent:ready', 'lane:agent-3', 'status:in-progress']),
    );

    const closed = await handlePullRequestEvent(client, 'Qedium/lean-init-ide', {
      action: 'closed',
      pull_request: {
        number: 101,
        title: 'feat: implement feature',
        body: 'Closes #40\nLane: agent-3',
        head: { ref: 'feat/something' },
      },
    });
    expect(closed).toHaveLength(1);
    expect(client.labelsByIssue.get(40)).toEqual(new Set(['agent:ready']));
  });
});

describe('orgLabelsForRepo', () => {
  it('scopes impact:* labels per repository to prevent cross-repo label bleed', () => {
    const names = (repo: string) =>
      orgLabelsForRepo(repo)
        .filter((l) => l.category === 'impact')
        .map((l) => l.name)
        .sort();
    expect(names('Qedium/lean-init-ide')).toEqual([
      'impact:curriculum',
      'impact:runtime',
      'impact:tcb',
    ]);
    expect(names('Qedium/lean4-wasm')).toEqual(['impact:runtime', 'impact:tcb']);
    expect(names('Qedium/lean-techcore')).toEqual(['impact:spec', 'impact:tcb']);
    expect(names('Qedium/.github')).toEqual(['impact:tcb']);
  });
});
