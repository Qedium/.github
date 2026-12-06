import { describe, expect, it } from 'vitest';
import { evaluatePrBody } from './check-pr-body.ts';

describe('evaluatePrBody', () => {
  it('accepts bilingual EN-top + collapsible Simplified Chinese PR descriptions', () => {
    const valid = [
      '## Summary',
      '',
      'Add bilingual PR body verification gate across Qedium repositories.',
      '',
      '<details>',
      '<summary>简体中文</summary>',
      '',
      '为 Qedium 仓库新增英汉双语 PR 描述校验门禁。',
      '</details>',
      '',
      '## Verification',
      '',
      '- [x] `pnpm test`',
    ].join('\n');

    expect(evaluatePrBody({ body: valid, author: 'alice' }).ok).toBe(true);
  });

  it('rejects monolingual PR bodies, untouched placeholders, and unchecked checklists', () => {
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
      body: '<!-- Describe what changed, why it matters, and any org-wide governance impact in English. -->',
      author: 'alice',
    });
    expect(placeholder.ok).toBe(false);
    expect(placeholder.errors.some((e) => e.includes('占位文字'))).toBe(true);

    const unchecked = evaluatePrBody({
      body: '## Summary\n\nFix workflow permissions. 修复工作流权限。\n\n- [ ] `pnpm test`',
      author: 'alice',
    });
    expect(unchecked.ok).toBe(false);
    expect(unchecked.errors.some((e) => e.includes('未勾选'))).toBe(true);
  });

  it('skips automated dependency bots', () => {
    expect(evaluatePrBody({ body: '', author: 'dependabot[bot]' })).toEqual({
      ok: true,
      skipped: true,
      errors: [],
    });
    expect(evaluatePrBody({ body: '', author: 'renovate[bot]' }).skipped).toBe(true);
  });
});
