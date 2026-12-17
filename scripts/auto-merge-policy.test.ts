import { describe, expect, it } from 'vitest';
import { evaluateAutoMerge, parseClosingIssueNumbers } from './auto-merge-policy.ts';

describe('parseClosingIssueNumbers', () => {
  it('extracts deduplicated sorted closing issue references', () => {
    const body = 'Fixes #12\n\nCloses #4 and resolves #12; closed #9.';
    expect(parseClosingIssueNumbers(body)).toEqual([4, 9, 12]);
  });

  it('ignores non-closing mentions', () => {
    expect(parseClosingIssueNumbers('Related to #7 and see #15')).toEqual([]);
  });
});

describe('evaluateAutoMerge', () => {
  const base = {
    headRefName: 'fix/runtime-lsp-state-machine',
    isCrossRepository: false,
    isDraft: false,
    autoMergeEnabled: false,
    prLabels: ['review:standard', 'impact:runtime'],
    linkedIssues: [{ number: 263, labels: ['agent:ready', 'bug'] }],
  };

  it('enables auto-merge for eligible same-repo agent:ready PRs', () => {
    expect(evaluateAutoMerge(base)).toEqual({
      enable: true,
      reason: 'eligible',
      blockers: [],
    });
  });

  it('enables auto-merge with human:fast-track even without a closing agent:ready issue', () => {
    const result = evaluateAutoMerge({
      ...base,
      prLabels: ['human:fast-track', 'review:fast'],
      linkedIssues: [],
    });
    expect(result.enable).toBe(true);
  });

  it('blocks fork, draft, already-enabled, and non-allowlisted branches', () => {
    expect(evaluateAutoMerge({ ...base, autoMergeEnabled: true }).enable).toBe(false);
    expect(evaluateAutoMerge({ ...base, isCrossRepository: true }).enable).toBe(false);
    expect(evaluateAutoMerge({ ...base, isDraft: true }).enable).toBe(false);
    expect(evaluateAutoMerge({ ...base, headRefName: 'exp/wasm64-try' }).enable).toBe(false);
    expect(evaluateAutoMerge({ ...base, headRefName: 'random-branch' }).enable).toBe(false);
  });

  it('blocks PRs with review:deep, impact:tcb, human:architecture, or status:blocked', () => {
    for (const lbl of ['review:deep', 'impact:tcb', 'human:architecture', 'status:blocked']) {
      const res = evaluateAutoMerge({ ...base, prLabels: [lbl] });
      expect(res.enable).toBe(false);
      expect(res.blockers).toContain(`pr-label:${lbl}`);
    }
  });

  it('blocks PRs whose linked issue carries human:architecture or status:blocked', () => {
    const res = evaluateAutoMerge({
      ...base,
      linkedIssues: [{ number: 32, labels: ['agent:ready', 'human:architecture'] }],
    });
    expect(res.enable).toBe(false);
    expect(res.blockers).toContain('issue-#32:human:architecture');
  });

  it('blocks when requireReadyIssue is true and no closing issue has agent:ready', () => {
    const res = evaluateAutoMerge({
      ...base,
      linkedIssues: [{ number: 100, labels: ['bug'] }],
    });
    expect(res.enable).toBe(false);
    expect(res.reason).toBe('missing-agent-ready-issue');
  });
});
