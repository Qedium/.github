import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import {
  BLOCKER_LABELS,
  classifyGateFiles,
  classifyPrForRefresh,
  detectDependencyCycles,
  evaluatePrRefresh,
  parseBlockedByRefs,
  parseLabelsArg,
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
