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
      action: 'enable',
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
    expect(result.action).toBe('enable');
    expect(result.enable).toBe(true);
  });

  it('noops when already enabled and still eligible', () => {
    expect(evaluateAutoMerge({ ...base, autoMergeEnabled: true })).toEqual({
      action: 'noop',
      enable: false,
      reason: 'already-enabled',
      blockers: [],
    });
  });

  it('blocks fork, draft, and non-allowlisted branches', () => {
    expect(evaluateAutoMerge({ ...base, isCrossRepository: true })).toMatchObject({
      action: 'noop',
      enable: false,
    });
    expect(evaluateAutoMerge({ ...base, isDraft: true })).toMatchObject({
      action: 'noop',
      enable: false,
    });
    expect(evaluateAutoMerge({ ...base, headRefName: 'exp/wasm64-try' })).toMatchObject({
      action: 'noop',
      enable: false,
    });
    expect(evaluateAutoMerge({ ...base, headRefName: 'random-branch' })).toMatchObject({
      action: 'noop',
      enable: false,
    });
  });

  it('blocks PRs with review:deep, impact:tcb, human:architecture, or status:blocked', () => {
    for (const lbl of ['review:deep', 'impact:tcb', 'human:architecture', 'status:blocked']) {
      const res = evaluateAutoMerge({ ...base, prLabels: [lbl] });
      expect(res.action).toBe('noop');
      expect(res.enable).toBe(false);
      expect(res.blockers).toContain(`pr-label:${lbl}`);
    }
  });

  it('revokes auto-merge when blocker labels appear after auto-merge was enabled', () => {
    for (const lbl of ['review:deep', 'impact:tcb', 'human:architecture', 'status:blocked']) {
      const res = evaluateAutoMerge({
        ...base,
        autoMergeEnabled: true,
        prLabels: ['review:standard', lbl],
      });
      expect(res.action).toBe('disable');
      expect(res.enable).toBe(false);
      expect(res.blockers).toContain(`pr-label:${lbl}`);
    }
  });

  it('revokes auto-merge when a linked issue gains a blocker label or PR becomes draft', () => {
    expect(
      evaluateAutoMerge({
        ...base,
        autoMergeEnabled: true,
        linkedIssues: [{ number: 32, labels: ['agent:ready', 'human:architecture'] }],
      }),
    ).toMatchObject({
      action: 'disable',
      enable: false,
      blockers: ['issue-#32:human:architecture'],
    });
    expect(
      evaluateAutoMerge({
        ...base,
        autoMergeEnabled: true,
        isDraft: true,
      }),
    ).toMatchObject({
      action: 'disable',
      enable: false,
      reason: 'draft-pr',
    });
  });

  it('blocks PRs whose linked issue carries human:architecture or status:blocked', () => {
    const res = evaluateAutoMerge({
      ...base,
      linkedIssues: [{ number: 32, labels: ['agent:ready', 'human:architecture'] }],
    });
    expect(res.action).toBe('noop');
    expect(res.enable).toBe(false);
    expect(res.blockers).toContain('issue-#32:human:architecture');
  });

  it('blocks when requireReadyIssue is true and no closing issue has agent:ready', () => {
    const res = evaluateAutoMerge({
      ...base,
      linkedIssues: [{ number: 100, labels: ['bug'] }],
    });
    expect(res.action).toBe('noop');
    expect(res.enable).toBe(false);
    expect(res.reason).toBe('missing-agent-ready-issue');
  });
});
