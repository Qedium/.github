import { describe, expect, it } from 'vitest';
import {
  evaluatePrBody,
  FAST_TRACK_LABEL,
  isAgentBotAuthor,
  isMaintenanceBotAuthor,
  parseAuthorList,
  parsePrLabels,
} from './check-pr-body.ts';

describe('author classification', () => {
  it('separates upstream maintenance bots, agent bots, and human contributors', () => {
    expect(isMaintenanceBotAuthor('dependabot[bot]')).toBe(true);
    expect(isMaintenanceBotAuthor('renovate[bot]')).toBe(true);
    expect(isMaintenanceBotAuthor('github-actions[bot]')).toBe(true);
    expect(isMaintenanceBotAuthor('qedium-agent[bot]')).toBe(false);

    expect(isAgentBotAuthor('qedium-agent[bot]')).toBe(true);
    expect(isAgentBotAuthor('some-future-agent[bot]')).toBe(true);
    expect(isAgentBotAuthor('androidpoeple-agent-bot')).toBe(true);
    expect(isAgentBotAuthor('dependabot[bot]')).toBe(false);
    expect(isAgentBotAuthor('alice')).toBe(false);
    expect(isAgentBotAuthor('alice', parseAuthorList('alice, bob'))).toBe(true);
    expect(isAgentBotAuthor('')).toBe(false);
  });
});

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

    expect(evaluatePrBody({ body: valid, author: 'qedium-agent[bot]' }).ok).toBe(true);
  });

  it('rejects Simplified Chinese details block placed below English Summary for agent bots', () => {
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

    const verdict = evaluatePrBody({ body: zhBottom, author: 'qedium-agent[bot]' });
    expect(verdict.ok).toBe(false);
    expect(verdict.errors.some((e) => e.includes('必须置顶'))).toBe(true);
  });

  it('rejects monolingual PR bodies, untouched placeholders, and unchecked/missing checklists for agent bots and empty author', () => {
    const enOnly = evaluatePrBody({
      body: '## Summary\n\nUpdate org profile sync script.\n\n- [x] `pnpm test`',
      author: 'qedium-agent[bot]',
    });
    expect(enOnly.ok).toBe(false);
    expect(enOnly.errors.some((e) => e.includes('缺少简体中文'))).toBe(true);

    const legacyBot = evaluatePrBody({
      body: 'Quick change.',
      author: 'androidpoeple-agent-bot',
    });
    expect(legacyBot.ok).toBe(false);

    const missingAuthor = evaluatePrBody({
      body: 'Quick change.',
      author: '',
    });
    expect(missingAuthor.ok).toBe(false);

    const zhOnly = evaluatePrBody({
      body: '## 变更摘要\n\n更新组织主页同步脚本。\n\n- [x] `pnpm test`',
      author: 'qedium-agent[bot]',
    });
    expect(zhOnly.ok).toBe(false);
    expect(zhOnly.errors.some((e) => e.includes('缺少英文正文'))).toBe(true);

    const placeholder = evaluatePrBody({
      body: '<!-- Describe what changed, why it matters, and any user-visible or org-wide impact in English. -->',
      author: 'qedium-agent[bot]',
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
      author: 'qedium-agent[bot]',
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
      author: 'qedium-agent[bot]',
    });
    expect(commentedPlaceholderWithValidBody).toEqual({ ok: true, errors: [] });

    const unchecked = evaluatePrBody({
      body: '<details><summary>简体中文</summary>修复工作流权限。</details>\n\n## Summary\n\nFix workflow permissions.\n\n- [ ] `pnpm test`',
      author: 'qedium-agent[bot]',
    });
    expect(unchecked.ok).toBe(false);
    expect(unchecked.errors.some((e) => e.includes('未勾选'))).toBe(true);

    const noCheckbox = evaluatePrBody({
      body: '<details><summary>简体中文</summary>修复工作流权限。</details>\n\n## Summary\n\nFix workflow permissions.',
      author: 'qedium-agent[bot]',
    });
    expect(noCheckbox.ok).toBe(false);
    expect(noCheckbox.errors.some((e) => e.includes('缺少已勾选'))).toBe(true);
  });

  it('skips automated dependency bots and human contributors by default', () => {
    expect(evaluatePrBody({ body: '', author: 'dependabot[bot]' })).toEqual({
      ok: true,
      skipped: true,
      errors: [],
    });
    expect(evaluatePrBody({ body: '', author: 'renovate[bot]' }).skipped).toBe(true);
    expect(evaluatePrBody({ body: '写两句人话就能提 PR。', author: 'alice' })).toEqual({
      ok: true,
      skipped: true,
      errors: [],
    });
  });

  it('enforces strict checks when strictHumans is true unless human:fast-track is present', () => {
    expect(
      evaluatePrBody({
        body: 'Quick hotfix.',
        author: 'alice',
        strictHumans: true,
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
        strictHumans: true,
        labels: ['review:fast', 'HUMAN:FAST-TRACK'],
      }).skipped,
    ).toBe(true);

    const withoutFastTrack = evaluatePrBody({
      body: 'Quick hotfix.',
      author: 'alice',
      strictHumans: true,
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
