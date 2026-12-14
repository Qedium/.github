import { describe, expect, it } from 'vitest';
import {
  classifyGateFiles,
  classifyPrForRefresh,
  evaluatePrRefresh,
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

  it('classifies empty PR file lists conservatively as all-scope', () => {
    expect(classifyPrForRefresh([])).toEqual({ category: 'empty', scopes: ['all'] });
    expect(classifyGateFiles(['README.md'])).toEqual({ scopes: [], gateFiles: [] });
  });
});
