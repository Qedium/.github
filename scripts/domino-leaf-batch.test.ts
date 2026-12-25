import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  buildIntegrationBranch,
  evaluateBatchOutcome,
  makeIntegrationBranchName,
  validateOrderIdealBatch,
  verifyPlannedPrHeads,
} from './domino-leaf-batch.ts';
import type { OrderIdealPrCandidate } from './domino-leaf-batch.ts';
import { parseCiRoutesManifest } from './pr-refresh-policy.ts';

const TEST_CI_ROUTES = parseCiRoutesManifest({
  always_full_paths: ['Cargo.toml'],
  known_top_level_paths: ['docs', 'alpha', 'beta', 'gamma', 'core'],
  lanes: {
    alpha: { paths: ['alpha/**'], tier: 'leaf', always: false },
    beta: { paths: ['beta/**'], tier: 'leaf', always: false },
    gamma: { paths: ['gamma/**'], tier: 'leaf', always: false },
    core: { paths: ['core/**'], tier: 'root', always: false },
  },
});

function makePr(
  number: number,
  overrides: Partial<OrderIdealPrCandidate> = {},
): OrderIdealPrCandidate {
  return {
    number,
    headRefName: `feat/pr-${number}`,
    headRefOid: `${number.toString(16).padStart(40, 'a')}`,
    baseRefName: 'main',
    defaultBranch: 'main',
    isCrossRepository: false,
    isDraft: false,
    mergeable: 'MERGEABLE',
    labels: [],
    changedFiles: [`alpha/file-${number}.ts`],
    isBehind: true,
    ciState: 'SUCCESS',
    ...overrides,
  };
}

function initTempGitRepo(): { repoDir: string; baseSha: string } {
  const repoDir = mkdtempSync(join(tmpdir(), 'domino-git-test-'));
  const git = (args: string[]) =>
    execFileSync('git', args, {
      cwd: repoDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  git(['init', '-b', 'main']);
  git(['config', 'user.name', 'Test User']);
  git(['config', 'user.email', 'test@qedium.local']);
  writeFileSync(join(repoDir, 'shared.txt'), 'line 1\n', 'utf8');
  git(['add', 'shared.txt']);
  git(['commit', '-m', 'initial commit']);
  const baseSha = git(['rev-parse', 'HEAD']);
  return { repoDir, baseSha };
}

describe('validateOrderIdealBatch', () => {
  it('fails closed when ciRoutes is missing or invalid', () => {
    const plan = validateOrderIdealBatch({
      candidates: [makePr(1), makePr(2)],
      ciRoutes: null,
    });
    expect(plan.action).toBe('fallback-single-head');
    expect(plan.reason).toBe('missing-ci-routes');
    expect(plan.selected).toEqual([]);
  });

  it('fails closed on invalid minBatchSize / maxBatchSize', () => {
    const plan = validateOrderIdealBatch({
      candidates: [makePr(1), makePr(2)],
      ciRoutes: TEST_CI_ROUTES,
      minBatchSize: 1,
    });
    expect(plan.action).toBe('fallback-single-head');
    expect(plan.reason).toBe('invalid-batch-size');

    const plan2 = validateOrderIdealBatch({
      candidates: [makePr(1), makePr(2)],
      ciRoutes: TEST_CI_ROUTES,
      minBatchSize: 3,
      maxBatchSize: 2,
    });
    expect(plan2.action).toBe('fallback-single-head');
    expect(plan2.reason).toBe('invalid-batch-size');
  });

  it('accepts pure chain 101 -> 102 -> 103 touching same file & same lane in topological order', () => {
    const prs = [
      makePr(103, { changedFiles: ['alpha/shared.ts'], body: 'Depends on #102' }),
      makePr(101, { changedFiles: ['alpha/shared.ts'] }),
      makePr(102, { changedFiles: ['alpha/shared.ts'], body: 'Blocked by #101' }),
    ];

    const plan = validateOrderIdealBatch({
      candidates: prs,
      ciRoutes: TEST_CI_ROUTES,
    });

    expect(plan.action).toBe('build-batch');
    expect(plan.reason).toBe('order-ideal-batch');
    expect(plan.selected).toEqual([101, 102, 103]);
    expect(plan.depths).toEqual({ '101': 0, '102': 1, '103': 2 });
    expect(plan.prHeads['101']).toBe(prs[1]!.headRefOid);
    expect(plan.prHeads['102']).toBe(prs[2]!.headRefOid);
    expect(plan.prHeads['103']).toBe(prs[0]!.headRefOid);
  });

  it('packs parallel orthogonal chains together in (depth, number) order', () => {
    const prs = [
      makePr(101, { changedFiles: ['alpha/a.ts'] }),
      makePr(102, { changedFiles: ['alpha/a.ts'], blockedBy: [101] }),
      makePr(201, { changedFiles: ['beta/b.ts'] }),
      makePr(202, { changedFiles: ['beta/b.ts'], blockedBy: [201] }),
    ];

    const plan = validateOrderIdealBatch({
      candidates: prs,
      ciRoutes: TEST_CI_ROUTES,
      maxBatchSize: 4,
    });

    expect(plan.action).toBe('build-batch');
    expect(plan.selected).toEqual([101, 201, 102, 202]);
  });

  it('rejects overlapping chains with overlapping-files or overlapping-lanes', () => {
    const fileOverlapPlan = validateOrderIdealBatch({
      candidates: [
        makePr(101, { changedFiles: ['alpha/shared.ts'] }),
        makePr(102, { changedFiles: ['alpha/shared.ts'], blockedBy: [101] }),
        makePr(201, { changedFiles: ['alpha/shared.ts'] }),
        makePr(202, { changedFiles: ['alpha/shared.ts'], blockedBy: [201] }),
      ],
      ciRoutes: TEST_CI_ROUTES,
      maxBatchSize: 4,
    });

    expect(fileOverlapPlan.action).toBe('build-batch');
    expect(fileOverlapPlan.selected).toEqual([101, 102]);
    expect(fileOverlapPlan.rejected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: 201, reason: 'overlapping-files' }),
        expect.objectContaining({ number: 202, reason: 'overlapping-files' }),
      ]),
    );

    const laneOverlapPlan = validateOrderIdealBatch({
      candidates: [
        makePr(101, { changedFiles: ['alpha/one.ts'] }),
        makePr(102, { changedFiles: ['alpha/two.ts'], blockedBy: [101] }),
        makePr(201, { changedFiles: ['alpha/three.ts'] }),
        makePr(202, { changedFiles: ['alpha/four.ts'], blockedBy: [201] }),
      ],
      ciRoutes: TEST_CI_ROUTES,
      maxBatchSize: 4,
    });

    expect(laneOverlapPlan.action).toBe('build-batch');
    expect(laneOverlapPlan.selected).toEqual([101, 102]);
    expect(laneOverlapPlan.rejected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: 201, reason: 'overlapping-lanes' }),
        expect.objectContaining({ number: 202, reason: 'overlapping-lanes' }),
      ]),
    );
  });

  it('propagates root effective tier downstream, runs root chain exclusively, and respects rootInFlight', () => {
    const candidates = [
      makePr(101, { changedFiles: ['core/kernel.ts'] }),
      makePr(102, { changedFiles: ['docs/guide.md'], blockedBy: [101] }),
      makePr(201, { changedFiles: ['alpha/leaf.ts'] }),
    ];

    const plan = validateOrderIdealBatch({
      candidates,
      ciRoutes: TEST_CI_ROUTES,
      allowRootChains: true,
      rootInFlight: false,
    });

    expect(plan.action).toBe('build-batch');
    expect(plan.reason).toBe('root-dep-chain-batch');
    expect(plan.selected).toEqual([101, 102]);
    expect(plan.tiers['101']).toBe('root');
    expect(plan.tiers['102']).toBe('docs_only');
    expect(plan.effectiveTiers['102']).toBe('root');
    expect(plan.rejected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: 201, reason: 'root-chain-exclusive' }),
      ]),
    );

    const pausedPlan = validateOrderIdealBatch({
      candidates,
      ciRoutes: TEST_CI_ROUTES,
      allowRootChains: true,
      rootInFlight: true,
    });

    expect(pausedPlan.action).toBe('fallback-single-head');
    expect(pausedPlan.rejected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: 101, reason: 'root-in-flight' }),
        expect.objectContaining({ number: 102, reason: 'root-in-flight' }),
      ]),
    );
  });

  it('rejects external blockers, cycles, and unhealthy upstream dependents', () => {
    const plan = validateOrderIdealBatch({
      candidates: [
        makePr(10, { changedFiles: ['alpha/a.ts'], blockedBy: [999] }),
        makePr(11, { changedFiles: ['alpha/b.ts'], blockedBy: [10] }),
        makePr(20, { changedFiles: ['beta/a.ts'], blockedBy: [21] }),
        makePr(21, { changedFiles: ['beta/b.ts'], blockedBy: [20] }),
        makePr(22, { changedFiles: ['beta/c.ts'], blockedBy: [21] }),
        makePr(30, { changedFiles: ['gamma/a.ts'], ciState: 'FAILURE' }),
        makePr(31, { changedFiles: ['gamma/b.ts'], blockedBy: [30] }),
      ],
      ciRoutes: TEST_CI_ROUTES,
    });

    expect(plan.action).toBe('fallback-single-head');
    const byNum = new Map(plan.rejected.map((r) => [r.number, r.reason]));
    expect(byNum.get(10)).toBe('open-blockers');
    expect(byNum.get(11)).toBe('upstream-unhealthy');
    expect(byNum.get(20)).toBe('blocker-cycle');
    expect(byNum.get(21)).toBe('blocker-cycle');
    expect(byNum.get(22)).toBe('blocker-cycle');
    expect(byNum.get(30)).toBe('failing-checks');
    expect(byNum.get(31)).toBe('upstream-unhealthy');
  });

  it('trims a chain to a valid Order-Ideal prefix under maxBatchSize without skipping ancestors', () => {
    const plan = validateOrderIdealBatch({
      candidates: [
        makePr(101, { changedFiles: ['alpha/s.ts'] }),
        makePr(102, { changedFiles: ['alpha/s.ts'], blockedBy: [101] }),
        makePr(103, { changedFiles: ['alpha/s.ts'], blockedBy: [102] }),
        makePr(104, { changedFiles: ['alpha/s.ts'], blockedBy: [103] }),
      ],
      ciRoutes: TEST_CI_ROUTES,
      maxBatchSize: 2,
      minBatchSize: 2,
    });

    expect(plan.action).toBe('build-batch');
    expect(plan.selected).toEqual([101, 102]);
    expect(plan.rejected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: 103, reason: 'batch-size-limit' }),
        expect.objectContaining({ number: 104, reason: 'batch-size-limit' }),
      ]),
    );
  });

  it('rejects duplicate, draft, cross-repo, conflicting, truncated, blocking-label, and empty-file PRs', () => {
    const plan = validateOrderIdealBatch({
      candidates: [
        makePr(1, { isDraft: true }),
        makePr(1, { isDraft: false }),
        makePr(2, { isCrossRepository: true }),
        makePr(3, { mergeStateStatus: 'DIRTY' }),
        makePr(4, { filesTruncated: true }),
        makePr(5, { labels: ['status:blocked'] }),
        makePr(6, { changedFiles: [] }),
      ],
      ciRoutes: TEST_CI_ROUTES,
    });

    expect(plan.action).toBe('fallback-single-head');
    expect(plan.rejected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: 1, reason: 'duplicate-pr' }),
        expect.objectContaining({ number: 1, reason: 'draft-pr' }),
        expect.objectContaining({ number: 2, reason: 'cross-repo-pr' }),
        expect.objectContaining({ number: 3, reason: 'conflicting-pr' }),
        expect.objectContaining({ number: 4, reason: 'ineligible-tier:root' }),
        expect.objectContaining({ number: 5, reason: 'blocking-label' }),
        expect.objectContaining({ number: 6, reason: 'missing-changed-files' }),
      ]),
    );
  });
});

describe('makeIntegrationBranchName & verifyPlannedPrHeads & evaluateBatchOutcome', () => {
  it('validates hex SHA and builds safe integration branch names', () => {
    expect(makeIntegrationBranchName('abcdef1234567890')).toBe('domino/leaf-batch-abcdef123456');
    expect(makeIntegrationBranchName('ABCDEF123456', 'domino/custom-')).toBe(
      'domino/custom-abcdef123456',
    );
    expect(() => makeIntegrationBranchName('not-a-sha')).toThrow();
    expect(() => makeIntegrationBranchName('abcdef123456', 'bad..prefix')).toThrow();
  });

  it('detects TOCTOU head drift and missing PRs', () => {
    const planned = { '101': 'aaa111', '102': 'bbb222', '103': 'ccc333' };
    const fetched = { '101': 'aaa111', '102': 'ddd444' };
    expect(verifyPlannedPrHeads(planned, fetched)).toEqual([102, 103]);
    expect(verifyPlannedPrHeads(planned, planned)).toEqual([]);
  });

  it('evaluates batch CI outcome without bisection', () => {
    expect(
      evaluateBatchOutcome({
        ciConclusion: 'success',
        orderedPrs: [101, 102, 103],
        branchName: 'domino/leaf-batch-abc',
      }),
    ).toEqual({
      action: 'land-batch',
      reason: 'integration-ci-success',
      orderedPrs: [101, 102, 103],
      branchName: 'domino/leaf-batch-abc',
    });

    expect(
      evaluateBatchOutcome({
        ciConclusion: 'failure',
        orderedPrs: [101, 102, 103],
        branchName: 'domino/leaf-batch-abc',
      }),
    ).toEqual({
      action: 'fallback-single-head',
      reason: 'integration-ci-failure',
      orderedPrs: [101],
      branchName: 'domino/leaf-batch-abc',
    });
  });
});

describe('buildIntegrationBranch (real local git)', () => {
  it('merges a stacked chain 101 -> 102 on the same file cleanly', () => {
    const { repoDir, baseSha } = initTempGitRepo();
    const git = (args: string[]) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();

    try {
      git(['checkout', '-b', 'pr-101', baseSha]);
      writeFileSync(join(repoDir, 'shared.txt'), 'line 1\nline 2 from 101\n', 'utf8');
      git(['add', 'shared.txt']);
      git(['commit', '-m', 'pr 101']);
      const sha101 = git(['rev-parse', 'HEAD']);

      git(['checkout', '-b', 'pr-102', sha101]);
      writeFileSync(
        join(repoDir, 'shared.txt'),
        'line 1\nline 2 from 101\nline 3 from 102\n',
        'utf8',
      );
      git(['add', 'shared.txt']);
      git(['commit', '-m', 'pr 102']);
      const sha102 = git(['rev-parse', 'HEAD']);

      git(['checkout', 'main']);

      const branchName = makeIntegrationBranchName(baseSha);
      const result = buildIntegrationBranch({
        baseRef: baseSha,
        prHeads: [
          [101, sha101],
          [102, sha102],
        ],
        branchName,
        repoDir,
      });

      expect(result.status).toBe('built');
      if (result.status === 'built') {
        expect(result.mergedPrs).toEqual([101, 102]);
        expect(result.branchName).toBe(branchName);
        const content = git(['show', `${result.headSha}:shared.txt`]);
        expect(content).toContain('line 2 from 101');
        expect(content).toContain('line 3 from 102');
      }
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('aborts cleanly and deletes branch on merge conflict', () => {
    const { repoDir, baseSha } = initTempGitRepo();
    const git = (args: string[]) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();

    try {
      git(['checkout', '-b', 'pr-201', baseSha]);
      writeFileSync(join(repoDir, 'shared.txt'), 'line 1 conflict A\n', 'utf8');
      git(['add', 'shared.txt']);
      git(['commit', '-m', 'pr 201']);
      const sha201 = git(['rev-parse', 'HEAD']);

      git(['checkout', '-b', 'pr-202', baseSha]);
      writeFileSync(join(repoDir, 'shared.txt'), 'line 1 conflict B\n', 'utf8');
      git(['add', 'shared.txt']);
      git(['commit', '-m', 'pr 202']);
      const sha202 = git(['rev-parse', 'HEAD']);

      git(['checkout', 'main']);

      const branchName = makeIntegrationBranchName(baseSha, 'domino/conflict-');
      const result = buildIntegrationBranch({
        baseRef: baseSha,
        prHeads: [
          [201, sha201],
          [202, sha202],
        ],
        branchName,
        repoDir,
      });

      expect(result.status).toBe('conflict');
      if (result.status === 'conflict') {
        expect(result.conflictingPr).toBe(202);
        expect(result.conflictingHead).toBe(sha202);
        expect(result.mergedPrs).toEqual([201]);
      }

      const branches = git(['branch', '--list', branchName]);
      expect(branches).toBe('');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
