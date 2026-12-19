import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import {
  BLOCKER_LABELS,
  classifyGateFiles,
  classifyPrDomino,
  classifyPrForRefresh,
  detectDependencyCycles,
  evaluatePrRefresh,
  normalizeCiStatusRollup,
  parseBlockedByRefs,
  parseCiRoutesManifest,
  parseLabelsArg,
  scheduleDominoBatch,
  scopeForGateFile,
} from './pr-refresh-policy.ts';

describe('scopeForGateFile', () => {
  it('maps core workflow and governance files to expected scopes', () => {
    expect(scopeForGateFile('.github/workflows/ci.yml')).toBe('all');
    expect(scopeForGateFile('.github/actions/node-pnpm/action.yml')).toBe('all');
    expect(scopeForGateFile('scripts/verify-docs.ts')).toBe('docs');
    expect(scopeForGateFile('package.json')).toBe('code');
    expect(scopeForGateFile('README.md')).toBeNull();
  });
});

describe('classifyPrForRefresh & evaluatePrRefresh', () => {
  it('skips docs-only PRs when only code gates changed', () => {
    const decision = evaluatePrRefresh({
      gateFiles: ['tsconfig.json'],
      prFiles: ['README.md', 'docs/guide.md'],
    });
    expect(decision.shouldRefresh).toBe(false);
    expect(decision.reason).toBe('category-unaffected');
    expect(decision.category).toBe('docs-only');
  });

  it('refreshes docs-only PRs when docs or all-scope gates changed', () => {
    const decision = evaluatePrRefresh({
      gateFiles: ['scripts/verify-docs.ts'],
      prFiles: ['profile/README.md'],
    });
    expect(decision.shouldRefresh).toBe(true);
    expect(decision.matchedScopes).toEqual(['docs']);
    expect(decision.matchedGateFiles).toEqual(['scripts/verify-docs.ts']);
  });

  it('skips draft, conflicting, and cross-repository PRs', () => {
    expect(
      evaluatePrRefresh({
        gateFiles: ['.github/workflows/ci.yml'],
        prFiles: ['src/app.ts'],
        isDraft: true,
      }).reason,
    ).toBe('draft');

    expect(
      evaluatePrRefresh({
        gateFiles: ['.github/workflows/ci.yml'],
        prFiles: ['src/app.ts'],
        mergeable: 'CONFLICTING',
      }).reason,
    ).toBe('conflicting');

    expect(
      evaluatePrRefresh({
        gateFiles: ['.github/workflows/ci.yml'],
        prFiles: ['src/app.ts'],
        isCrossRepository: true,
      }).reason,
    ).toBe('cross-repo');
  });

  it('skips PRs with blocker labels case-insensitively and allows normal labels', () => {
    expect(BLOCKER_LABELS).toContain('status:blocked');
    expect(BLOCKER_LABELS).toContain('do-not-merge');

    const blockedLower = evaluatePrRefresh({
      gateFiles: ['.github/workflows/ci.yml'],
      prFiles: ['src/app.ts'],
      labels: ['enhancement', 'status:blocked'],
    });
    expect(blockedLower.shouldRefresh).toBe(false);
    expect(blockedLower.reason).toBe('blocked-label');

    const blockedMixedCase = evaluatePrRefresh({
      gateFiles: ['.github/workflows/ci.yml'],
      prFiles: ['src/app.ts'],
      labels: ['DO-NOT-MERGE'],
    });
    expect(blockedMixedCase.shouldRefresh).toBe(false);
    expect(blockedMixedCase.reason).toBe('blocked-label');

    const statusBlockedMixedCase = evaluatePrRefresh({
      gateFiles: ['.github/workflows/ci.yml'],
      prFiles: ['src/app.ts'],
      labels: ['Status:Blocked'],
    });
    expect(statusBlockedMixedCase.shouldRefresh).toBe(false);
    expect(statusBlockedMixedCase.reason).toBe('blocked-label');

    const normalLabels = evaluatePrRefresh({
      gateFiles: ['.github/workflows/ci.yml'],
      prFiles: ['src/app.ts'],
      labels: ['enhancement', 'ci', 'ready-for-review'],
    });
    expect(normalLabels.shouldRefresh).toBe(true);
    expect(normalLabels.reason).toBe('gate-upgrade-matches-pr');
  });

  it('parses CLI --labels CSV and --labels-json inputs', () => {
    expect(parseLabelsArg('status:blocked, enhancement')).toEqual([
      'status:blocked',
      'enhancement',
    ]);
    expect(parseLabelsArg(undefined, '["do-not-merge", {"name": "ci"}]')).toEqual([
      'do-not-merge',
      'ci',
    ]);
    expect(parseLabelsArg('docs', '[{"name": "docs"}, "status:blocked"]')).toEqual([
      'docs',
      'status:blocked',
    ]);
    expect(parseLabelsArg(undefined, 'not-valid-json')).toEqual([]);
  });

  it('classifies empty PR file lists conservatively as all-scope', () => {
    expect(classifyPrForRefresh([])).toEqual({ category: 'empty', scopes: ['all'] });
    expect(classifyGateFiles(['README.md'])).toEqual({ scopes: [], gateFiles: [] });
  });
});

describe('parseBlockedByRefs & detectDependencyCycles', () => {
  it('parses multi-line Blocked by / Depends on refs case-insensitively and ignores fenced code blocks', () => {
    const body = [
      '## Summary',
      'blocked by #12, #10',
      'Depends on: #15 and #12',
      '```markdown',
      'Blocked by #99',
      'Depends on #100',
      '```',
      '~~~text',
      'Blocked by #101',
      '~~~',
      'More context: DEPENDS ON #20 & #11',
    ].join('\n');

    expect(parseBlockedByRefs(body)).toEqual([10, 11, 12, 15, 20]);
  });

  it('detects self-loops', () => {
    const report = detectDependencyCycles([{ number: 10, body: 'Blocked by #10', isDraft: false }]);
    expect(report.cycles).toEqual([{ nodes: [10], display: '#10 -> #10', key: '10' }]);
    expect(report.affectedPrs).toEqual([
      {
        number: 10,
        isDraft: false,
        cycles: ['#10 -> #10'],
        marker: '<!-- dep-cycle:10 -->',
      },
    ]);
  });

  it('detects 2-node cycles symmetrically', () => {
    const report = detectDependencyCycles([
      { number: 11, body: 'Depends on #10', isDraft: true },
      { number: 10, body: 'Blocked by #11', isDraft: false },
    ]);
    expect(report.cycles).toEqual([
      { nodes: [10, 11], display: '#10 -> #11 -> #10', key: '10-11' },
    ]);
    expect(report.affectedPrs).toEqual([
      {
        number: 10,
        isDraft: false,
        cycles: ['#10 -> #11 -> #10'],
        marker: '<!-- dep-cycle:10-11 -->',
      },
      {
        number: 11,
        isDraft: true,
        cycles: ['#10 -> #11 -> #10'],
        marker: '<!-- dep-cycle:10-11 -->',
      },
    ]);
  });

  it('detects 3-node cycles rotated to minimum PR number', () => {
    const report = detectDependencyCycles([
      { number: 30, body: 'Blocked by #10', isDraft: false },
      { number: 20, body: 'Depends on #30', isDraft: false },
      { number: 10, body: 'Blocked by #20', isDraft: false },
    ]);
    expect(report.cycles).toEqual([
      { nodes: [10, 20, 30], display: '#10 -> #20 -> #30 -> #10', key: '10-20-30' },
    ]);
    expect(report.affectedPrs.map((p) => p.number)).toEqual([10, 20, 30]);
    for (const pr of report.affectedPrs) {
      expect(pr.cycles).toEqual(['#10 -> #20 -> #30 -> #10']);
      expect(pr.marker).toBe('<!-- dep-cycle:10-20-30 -->');
    }
  });

  it('returns empty report for acyclic dependency chains and external refs', () => {
    const report = detectDependencyCycles([
      { number: 10, body: 'Blocked by #11', isDraft: false },
      { number: 11, body: 'Depends on #12', isDraft: false },
      { number: 12, body: 'Blocked by #999', isDraft: false },
    ]);
    expect(report).toEqual({ cycles: [], affectedPrs: [] });
  });

  it('isolates cycle PRs while leaving healthy PRs unaffected', () => {
    const report = detectDependencyCycles([
      { number: 1, body: 'No blockers', isDraft: false },
      { number: 2, body: 'Depends on #1', isDraft: false },
      { number: 5, body: 'Blocked by #6', isDraft: false },
      { number: 6, body: 'Depends on #5', isDraft: true },
      { number: 7, body: 'Blocked by #5', isDraft: false },
    ]);
    expect(report.cycles).toEqual([{ nodes: [5, 6], display: '#5 -> #6 -> #5', key: '5-6' }]);
    expect(report.affectedPrs).toEqual([
      {
        number: 5,
        isDraft: false,
        cycles: ['#5 -> #6 -> #5'],
        marker: '<!-- dep-cycle:5-6 -->',
      },
      {
        number: 6,
        isDraft: true,
        cycles: ['#5 -> #6 -> #5'],
        marker: '<!-- dep-cycle:5-6 -->',
      },
    ]);
  });

  it('supports CLI --detect-cycles via stdin and --prs-json', () => {
    const scriptPath = join(process.cwd(), 'scripts', 'pr-refresh-policy.ts');
    const payload = JSON.stringify([
      { number: 40, body: 'Blocked by #41', isDraft: false },
      { number: 41, body: 'Depends on #40', isDraft: false },
      { number: 42, body: 'Healthy PR', isDraft: false },
    ]);

    const fromStdin = JSON.parse(
      execFileSync(process.execPath, [scriptPath, '--detect-cycles'], {
        input: payload,
        encoding: 'utf8',
      }),
    ) as ReturnType<typeof detectDependencyCycles>;
    expect(fromStdin.cycles).toEqual([
      { nodes: [40, 41], display: '#40 -> #41 -> #40', key: '40-41' },
    ]);
    expect(fromStdin.affectedPrs.map((p) => p.number)).toEqual([40, 41]);

    const fromFlag = JSON.parse(
      execFileSync(process.execPath, [scriptPath, '--detect-cycles', '--prs-json', payload], {
        encoding: 'utf8',
      }),
    ) as ReturnType<typeof detectDependencyCycles>;
    expect(fromFlag).toEqual(fromStdin);
  });
});

describe('Domino v2 deterministic concurrent scheduler', () => {
  const sampleRoutes = parseCiRoutesManifest({
    schema: 'qedium-ci-routes-v1',
    always_full_events: ['push'],
    always_full_paths: ['package.json', 'pnpm-lock.yaml'],
    known_top_level_paths: [
      'docs',
      'profile',
      'packages',
      'core',
      'package.json',
      'pnpm-lock.yaml',
    ],
    lanes: {
      always_check: { paths: ['**'], tier: 'leaf', always: true },
      ui: { paths: ['packages/ui/**'], tier: 'leaf' },
      api: { paths: ['packages/api/**'], tier: 'leaf' },
      cli: { paths: ['packages/cli/**'], tier: 'leaf' },
      kernel: { paths: ['core/**'], tier: 'root' },
      legacy_untyped: ['legacy/**'],
    },
  });

  it('aligns BLOCKER_LABELS with auto-merge-policy and exempts chore/sync-cross-repo-pins only from review:deep and impact:tcb', () => {
    for (const lbl of [
      'review:deep',
      'impact:tcb',
      'human:architecture',
      'status:blocked',
      'do-not-merge',
    ]) {
      expect(BLOCKER_LABELS).toContain(lbl);
    }

    const pinSyncAllowed = evaluatePrRefresh({
      gateFiles: ['.github/workflows/ci.yml'],
      prFiles: ['README.md'],
      labels: ['review:deep', 'impact:tcb'],
      headRefName: 'chore/sync-cross-repo-pins',
      baseRefName: 'main',
    });
    expect(pinSyncAllowed.shouldRefresh).toBe(true);

    const pinSyncNonDefaultBase = evaluatePrRefresh({
      gateFiles: ['.github/workflows/ci.yml'],
      prFiles: ['README.md'],
      labels: ['review:deep'],
      headRefName: 'chore/sync-cross-repo-pins',
      baseRefName: 'release/v1',
    });
    expect(pinSyncNonDefaultBase.shouldRefresh).toBe(false);
    expect(pinSyncNonDefaultBase.reason).toBe('blocked-label');

    for (const hardBlocker of ['do-not-merge', 'status:blocked', 'human:architecture']) {
      const blocked = evaluatePrRefresh({
        gateFiles: ['.github/workflows/ci.yml'],
        prFiles: ['README.md'],
        labels: [hardBlocker],
        headRefName: 'chore/sync-cross-repo-pins',
        baseRefName: 'main',
      });
      expect(blocked.shouldRefresh).toBe(false);
      expect(blocked.reason).toBe('blocked-label');
    }
  });

  it('fails closed to root on missing/invalid ci-routes, untyped lanes, .github/**, or ci-routes.json', () => {
    expect(parseCiRoutesManifest(null).valid).toBe(false);
    expect(parseCiRoutesManifest('{bad json').valid).toBe(false);
    expect(classifyPrDomino(['packages/ui/button.ts'], null).tier).toBe('root');
    expect(classifyPrDomino(['.github/workflows/ci.yml'], sampleRoutes).tier).toBe('root');
    expect(classifyPrDomino(['.github/ci-routes.json'], sampleRoutes).tier).toBe('root');
    expect(classifyPrDomino(['legacy/old.ts'], sampleRoutes).tier).toBe('root');
    expect(classifyPrDomino(['package.json'], sampleRoutes).tier).toBe('root');
    expect(classifyPrDomino([], sampleRoutes).tier).toBe('root');

    expect(classifyPrDomino(['docs/guide.md'], sampleRoutes)).toMatchObject({
      tier: 'docs_only',
      isDocsOnly: true,
      lanes: [],
    });
    expect(classifyPrDomino(['packages/ui/button.ts'], sampleRoutes)).toMatchObject({
      tier: 'leaf',
      isDocsOnly: false,
      lanes: ['ui'],
    });
    expect(classifyPrDomino(['core/engine.ts'], sampleRoutes)).toMatchObject({
      tier: 'root',
      isDocsOnly: false,
      lanes: ['kernel'],
    });
  });

  it('orders eligible BEHIND PRs fast-first: docs_only < leaf < root, then by PR number', () => {
    const result = scheduleDominoBatch({
      ciRoutes: sampleRoutes,
      prs: [
        {
          number: 10,
          headRefName: 'feat/kernel',
          changedFiles: ['core/engine.ts'],
          isBehind: true,
        },
        {
          number: 30,
          headRefName: 'feat/ui',
          changedFiles: ['packages/ui/a.ts'],
          isBehind: true,
        },
        {
          number: 25,
          headRefName: 'docs/guide',
          changedFiles: ['docs/guide.md'],
          isBehind: true,
        },
      ],
    });
    expect(result.action).toBe('select');
    expect(result.selected.map((p) => [p.number, p.tier])).toEqual([
      [25, 'docs_only'],
      [30, 'leaf'],
    ]);
    expect(result.skipped).toContainEqual({
      number: 10,
      reason: 'deferred-root-behind-leaf-batch',
      tier: 'root',
    });
  });

  it('pauses refreshes when a healthy root PR on latest base has active CI (root_in_flight_pause)', () => {
    for (const ciState of ['IN_PROGRESS', 'QUEUED', 'PENDING'] as const) {
      const result = scheduleDominoBatch({
        ciRoutes: sampleRoutes,
        prs: [
          {
            number: 5,
            headRefName: 'feat/root-running',
            changedFiles: ['core/engine.ts'],
            isBehind: false,
            ciState,
          },
          {
            number: 6,
            headRefName: 'docs/behind',
            changedFiles: ['docs/readme.md'],
            isBehind: true,
          },
        ],
      });
      expect(result.action).toBe('root_in_flight_pause');
      expect(result.rootInFlightPrNumbers).toEqual([5]);
      expect(result.selected).toEqual([]);
    }
  });

  it('performs head failure failover when latest-base root PR is failed, conflicting, draft, or blocked', () => {
    const result = scheduleDominoBatch({
      ciRoutes: sampleRoutes,
      prs: [
        {
          number: 1,
          headRefName: 'feat/failed-root',
          changedFiles: ['core/a.ts'],
          isBehind: false,
          ciState: 'FAILURE',
        },
        {
          number: 2,
          headRefName: 'feat/conflict-root',
          changedFiles: ['core/b.ts'],
          isBehind: false,
          mergeable: 'CONFLICTING',
          ciState: 'IN_PROGRESS',
        },
        {
          number: 3,
          headRefName: 'feat/draft-root',
          changedFiles: ['core/c.ts'],
          isBehind: false,
          isDraft: true,
          ciState: 'IN_PROGRESS',
        },
        {
          number: 4,
          headRefName: 'feat/blocked-root',
          changedFiles: ['core/d.ts'],
          isBehind: false,
          labels: ['status:blocked'],
          ciState: 'IN_PROGRESS',
        },
        {
          number: 20,
          headRefName: 'feat/ui-healthy',
          changedFiles: ['packages/ui/card.ts'],
          isBehind: true,
        },
      ],
    });
    expect(result.action).toBe('select');
    expect(result.rootInFlightPrNumbers).toEqual([]);
    expect(result.failoverIgnoredPrNumbers).toEqual([1, 2, 3, 4]);
    expect(result.selected.map((p) => p.number)).toEqual([20]);
  });

  it('batches up to maxLeafBatch orthogonal leaf PRs and rejects overlapping files or lanes', () => {
    const result = scheduleDominoBatch({
      ciRoutes: sampleRoutes,
      maxLeafBatch: 3,
      prs: [
        {
          number: 11,
          headRefName: 'feat/ui-1',
          changedFiles: ['packages/ui/a.ts'],
          isBehind: true,
        },
        {
          number: 12,
          headRefName: 'feat/ui-overlap-lane',
          changedFiles: ['packages/ui/b.ts'],
          isBehind: true,
        },
        {
          number: 13,
          headRefName: 'feat/api-1',
          changedFiles: ['packages/api/x.ts'],
          isBehind: true,
        },
        {
          number: 14,
          headRefName: 'feat/cli-1',
          changedFiles: ['packages/cli/main.ts'],
          isBehind: true,
        },
        {
          number: 15,
          headRefName: 'feat/docs-4th',
          changedFiles: ['docs/extra.md'],
          isBehind: true,
        },
      ],
    });
    // #15 is docs_only (rank 0) so selected first; then #11 (ui), #13 (api). #12 overlaps ui lane, #14 hits maxLeafBatch=3.
    expect(result.selected.map((p) => p.number)).toEqual([15, 11, 13]);
    expect(result.skipped).toContainEqual({
      number: 12,
      reason: 'overlapping-lanes',
      tier: 'leaf',
    });
    expect(result.skipped).toContainEqual({
      number: 14,
      reason: 'max-leaf-batch-reached',
      tier: 'leaf',
    });
  });

  it('strictly enforces batchSize = 1 when the top candidate is a root PR', () => {
    const result = scheduleDominoBatch({
      ciRoutes: sampleRoutes,
      prs: [
        {
          number: 100,
          headRefName: 'feat/root-1',
          changedFiles: ['core/a.ts'],
          isBehind: true,
        },
        {
          number: 101,
          headRefName: 'feat/root-2',
          changedFiles: ['core/b.ts'],
          isBehind: true,
        },
      ],
    });
    expect(result.selected.map((p) => p.number)).toEqual([100]);
    expect(result.skipped).toContainEqual({
      number: 101,
      reason: 'root-single-batch',
      tier: 'root',
    });
  });

  it('normalizes statusCheckRollup states deterministically', () => {
    expect(normalizeCiStatusRollup([])).toBe('NONE');
    expect(normalizeCiStatusRollup([{ status: 'COMPLETED', conclusion: 'SUCCESS' }])).toBe(
      'SUCCESS',
    );
    expect(normalizeCiStatusRollup([{ status: 'IN_PROGRESS', conclusion: '' }])).toBe(
      'IN_PROGRESS',
    );
    expect(normalizeCiStatusRollup([{ status: 'QUEUED', conclusion: '' }])).toBe('QUEUED');
    expect(normalizeCiStatusRollup([{ status: 'COMPLETED', conclusion: 'TIMED_OUT' }])).toBe(
      'FAILURE',
    );
    expect(normalizeCiStatusRollup([{ status: 'COMPLETED', conclusion: 'CANCELLED' }])).toBe(
      'FAILURE',
    );
  });

  it('supports CLI --schedule-domino via stdin', () => {
    const scriptPath = join(process.cwd(), 'scripts', 'pr-refresh-policy.ts');
    const payload = JSON.stringify([
      {
        number: 50,
        headRefName: 'docs/hello',
        changedFiles: ['docs/hello.md'],
        isBehind: true,
        statusCheckRollup: [],
      },
    ]);
    const out = JSON.parse(
      execFileSync(process.execPath, [scriptPath, '--schedule-domino'], {
        input: payload,
        encoding: 'utf8',
      }),
    ) as ReturnType<typeof scheduleDominoBatch>;
    expect(out.action).toBe('select');
    expect(out.selected.map((p) => [p.number, p.tier])).toEqual([[50, 'docs_only']]);
  });
});
