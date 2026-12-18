import { describe, expect, it } from 'vitest';
import {
  BLOCKER_LABELS,
  classifyGateFiles,
  classifyPrForRefresh,
  evaluatePrRefresh,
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
