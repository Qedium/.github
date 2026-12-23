import { describe, expect, it } from 'vitest';
import { evaluatePrBody, FAST_TRACK_LABEL, parsePrLabels } from './check-pr-body.ts';

describe('evaluatePrBody', () => {
  it('accepts bilingual top-placed collapsible Simplified Chinese + English Summary PR descriptions', () => {
    const valid = [
      '<details>',
      '<summary>简体中文</summary>',
      '',
      '为 Qedium 仓库对齐英汉双语 PR 描述模板与校验门禁。',
      '</details>',
      '',
      '## Summary',
      '',
      'Align bilingual PR body template and verification gate across Qedium repositories.',
      '',
      '## Verification',
      '',
      '- [x] `pnpm test`',
    ].join('\n');

    expect(evaluatePrBody({ body: valid, author: 'alice' }).ok).toBe(true);
  });

  it('rejects Simplified Chinese details block placed below English Summary', () => {
    const zhBottom = [
      '## Summary',
      '',
      'Align bilingual PR body template and verification gate across Qedium repositories.',
      '',
      '<details>',
      '<summary>简体中文</summary>',
      '',
      '为 Qedium 仓库对齐英汉双语 PR 描述模板与校验门禁。',
      '</details>',
      '',
      '## Verification',
      '',
      '- [x] `pnpm test`',
    ].join('\n');

    const verdict = evaluatePrBody({ body: zhBottom, author: 'alice' });
    expect(verdict.ok).toBe(false);
    expect(verdict.errors.some((e) => e.includes('必须置顶'))).toBe(true);
  });

  it('rejects monolingual PR bodies, untouched placeholders, and unchecked/missing checklists', () => {
    const enOnly = evaluatePrBody({
      body: '## Summary\n\nUpdate org profile sync script.\n\n- [x] `pnpm test`',
      author: 'alice',
    });
    expect(enOnly.ok).toBe(false);
    expect(enOnly.errors.some((e) => e.includes('缺少简体中文'))).toBe(true);

    const zhOnly = evaluatePrBody({
      body: '## 变更摘要\n\n更新组织主页同步脚本。\n\n- [x] `pnpm test`',
      author: 'alice',
    });
    expect(zhOnly.ok).toBe(false);
    expect(zhOnly.errors.some((e) => e.includes('缺少英文正文'))).toBe(true);

    const placeholder = evaluatePrBody({
      body: '<!-- Describe what changed, why it matters, and any user-visible or org-wide impact in English. -->',
      author: 'alice',
    });
    expect(placeholder.ok).toBe(false);
    expect(placeholder.errors.some((e) => e.includes('占位文字'))).toBe(false);

    const visiblePlaceholder = evaluatePrBody({
      body: [
        '<details><summary>简体中文</summary>修复工作流权限。</details>',
        '',
        '## Summary',
        '',
        'Describe what changed, why it matters, and any user-visible or org-wide impact in English.',
        '',
        '- [x] `pnpm test`',
      ].join('\n'),
      author: 'alice',
    });
    expect(visiblePlaceholder.ok).toBe(false);
    expect(visiblePlaceholder.errors.some((e) => e.includes('占位文字'))).toBe(true);

    const commentedPlaceholderWithValidBody = evaluatePrBody({
      body: [
        '<details>',
        '<summary>简体中文</summary>',
        '<!-- 用简体中文简述改了什么、为什么改 -->',
        '修复 HTML 注释内占位符误报问题。',
        '</details>',
        '',
        '## Summary',
        '<!-- Describe what changed, why it matters, and any user-visible or org-wide impact in English. -->',
        'Strip HTML comments before scanning for untouched template placeholder strings.',
        '',
        '## Verification',
        '- [x] `pnpm test`',
      ].join('\n'),
      author: 'alice',
    });
    expect(commentedPlaceholderWithValidBody).toEqual({ ok: true, errors: [] });

    const unchecked = evaluatePrBody({
      body: '<details><summary>简体中文</summary>修复工作流权限。</details>\n\n## Summary\n\nFix workflow permissions.\n\n- [ ] `pnpm test`',
      author: 'alice',
    });
    expect(unchecked.ok).toBe(false);
    expect(unchecked.errors.some((e) => e.includes('未勾选'))).toBe(true);

    const noCheckbox = evaluatePrBody({
      body: '<details><summary>简体中文</summary>修复工作流权限。</details>\n\n## Summary\n\nFix workflow permissions.',
      author: 'alice',
    });
    expect(noCheckbox.ok).toBe(false);
    expect(noCheckbox.errors.some((e) => e.includes('缺少已勾选'))).toBe(true);
  });

  it('skips automated dependency bots', () => {
    expect(evaluatePrBody({ body: '', author: 'dependabot[bot]' })).toEqual({
      ok: true,
      skipped: true,
      errors: [],
    });
    expect(evaluatePrBody({ body: '', author: 'renovate[bot]' }).skipped).toBe(true);
  });

  it('skips strict format checks when human:fast-track label is present', () => {
    expect(
      evaluatePrBody({
        body: 'Quick hotfix.',
        author: 'alice',
        labels: [FAST_TRACK_LABEL],
      }),
    ).toEqual({
      ok: true,
      skipped: true,
      errors: [],
    });

    expect(
      evaluatePrBody({
        body: '',
        author: 'alice',
        labels: ['review:fast', 'HUMAN:FAST-TRACK'],
      }).skipped,
    ).toBe(true);

    const withoutFastTrack = evaluatePrBody({
      body: 'Quick hotfix.',
      author: 'alice',
      labels: ['review:fast'],
    });
    expect(withoutFastTrack.ok).toBe(false);
    expect(withoutFastTrack.skipped).toBeUndefined();
  });

  it('parses PR_LABELS_JSON and PR_LABELS environment variables', () => {
    expect(
      parsePrLabels({
        PR_LABELS_JSON: JSON.stringify(['review:fast', 'human:fast-track']),
      }),
    ).toEqual(['review:fast', 'human:fast-track']);

    expect(
      parsePrLabels({
        PR_LABELS_JSON: JSON.stringify([{ name: 'impact:runtime' }]),
        PR_LABELS: 'human:fast-track, review:standard',
      }),
    ).toEqual(['impact:runtime', 'human:fast-track', 'review:standard']);

    expect(
      parsePrLabels({
        PR_LABELS_JSON: 'not-valid-json',
        PR_LABELS: 'human:fast-track\nreview:fast',
      }),
    ).toEqual(['human:fast-track', 'review:fast']);
  });
});
