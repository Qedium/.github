import { describe, expect, it } from 'vitest';
import {
  REMOTE_AUDIT_DOCS,
  evaluateLiveAudit,
  extractGitHubRefs,
  validateBilingualDiscussionBody,
  type AuditedDocument,
  type LiveDiscussionSummary,
  type LiveRefState,
} from './verify-live-refs.ts';

describe('extractGitHubRefs', () => {
  it('extracts unique Qedium issue and discussion refs outside code fences', () => {
    const markdown = [
      'See https://github.com/Qedium/lean-init-ide/discussions/74 and https://github.com/Qedium/lean4-wasm/issues/6.',
      'Duplicate: https://github.com/Qedium/lean-init-ide/discussions/74',
      '```md',
      'Ignored: https://github.com/Qedium/lean-init-ide/issues/999',
      '```',
    ].join('\n');

    expect(extractGitHubRefs(markdown)).toEqual([
      {
        repo: 'lean-init-ide',
        kind: 'discussions',
        number: 74,
        url: 'https://github.com/Qedium/lean-init-ide/discussions/74',
      },
      {
        repo: 'lean4-wasm',
        kind: 'issues',
        number: 6,
        url: 'https://github.com/Qedium/lean4-wasm/issues/6',
      },
    ]);
  });
});

describe('evaluateLiveAudit', () => {
  const fullLinks = [
    'https://github.com/Qedium/lean-init-ide/discussions/74',
    'https://github.com/Qedium/lean-init-ide/discussions/75',
    'https://github.com/Qedium/lean-init-ide/discussions/154',
    'https://github.com/Qedium/lean-init-ide/discussions/155',
  ].join('\n');

  const baseDocs: AuditedDocument[] = [
    { id: 'lean-init-ide:.github/ISSUE_TEMPLATE/config.yml', content: fullLinks },
    { id: 'lean-init-ide:README.md', content: fullLinks },
    { id: 'lean-init-ide:README.zh-CN.md', content: fullLinks },
    { id: 'lean-init-ide:CONTRIBUTING.md', content: fullLinks },
    { id: 'lean-init-ide:CONTRIBUTING.en.md', content: fullLinks },
    { id: '.github:profile/README.md', content: fullLinks },
    { id: '.github:profile/README.zh-CN.md', content: fullLinks },
  ];

  const openStates = new Map<string, LiveRefState>([
    ['lean-init-ide/discussions/74', { exists: true, open: true, title: 'Roadmap' }],
    ['lean-init-ide/discussions/75', { exists: true, open: true, title: 'Proof Arcade' }],
    ['lean-init-ide/discussions/154', { exists: true, open: true, title: 'i18n' }],
    ['lean-init-ide/discussions/155', { exists: true, open: true, title: 'Pedagogy' }],
  ]);

  const cleanDiscussions: LiveDiscussionSummary[] = [
    {
      number: 74,
      title: 'Roadmap',
      closed: false,
      body: [
        'Welcome to the public roadmap for Qedium/lean-init-ide and Lean 4 WebAssembly.',
        '',
        '<details>',
        '<summary>简体中文</summary>',
        '',
        '欢迎关注 Qedium/lean-init-ide 的公开路线图与待办看板！',
        '</details>',
      ].join('\n'),
    },
    {
      number: 999,
      title: 'Random external Q&A question',
      closed: false,
      body: 'How do I prove Nat.add_comm in browser?',
    },
  ];

  it('passes when all references are open and core discussions follow EN-top + ZH-details format', () => {
    expect(evaluateLiveAudit(baseDocs, openStates, cleanDiscussions)).toEqual([]);
  });

  it('flags closed issues, missing discussion coverage, legacy org mentions, and non-bilingual core discussions', () => {
    const docs: AuditedDocument[] = [
      ...baseDocs.filter((doc) => doc.id !== 'lean-init-ide:README.md'),
      {
        id: 'lean-init-ide:README.md',
        content: [
          'https://github.com/Qedium/lean-init-ide/discussions/74',
          'https://github.com/Qedium/lean-init-ide/issues/76',
        ].join('\n'),
      },
    ];
    const states = new Map(openStates);
    states.set('lean-init-ide/issues/76', { exists: true, open: false, title: 'Closed ADR-06' });

    const dirtyDiscussions: LiveDiscussionSummary[] = [
      {
        number: 74,
        title: 'Roadmap',
        closed: false,
        body: 'Old link: https://github.com/lean-online/lean-init-ide',
      },
      {
        number: 200,
        title: 'Pinned announcement without proper bilingual split',
        closed: false,
        pinned: true,
        body: '中文混在顶部的英文公告 Welcome to Lean Init IDE.\n<details><summary>简体中文</summary>太短</details>',
      },
    ];

    const errors = evaluateLiveAudit(docs, states, dirtyDiscussions);
    expect(errors.some((e) => e.includes('已关闭的 issues') && e.includes('issues/76'))).toBe(true);
    expect(
      errors.some((e) => e.includes('lean-init-ide:README.md') && e.includes('discussions/154')),
    ).toBe(true);
    expect(errors.some((e) => e.includes('Discussion #74') && e.includes('lean-online'))).toBe(
      true,
    );
    expect(errors.some((e) => e.includes('Discussion #74') && e.includes('简体中文'))).toBe(true);
    expect(errors.some((e) => e.includes('Discussion #200') && e.includes('混入了中文字符'))).toBe(
      true,
    );
    expect(errors.some((e) => e.includes('Discussion #200') && e.includes('为空或过短'))).toBe(
      true,
    );
  });
});

describe('validateBilingualDiscussionBody', () => {
  it('accepts EN-top + collapsible Simplified Chinese block and rejects missing lead English', () => {
    const valid = validateBilingualDiscussionBody({
      number: 154,
      title: 'i18n',
      closed: false,
      body: 'Join our community internationalization effort for Lean Init IDE lessons and proof games.\n\n<details>\n<summary>简体中文</summary>\n\n欢迎参与社区多语言翻译认领与审校工作！\n</details>',
    });
    expect(valid).toEqual([]);

    const missingEn = validateBilingualDiscussionBody({
      number: 154,
      title: 'i18n',
      closed: false,
      body: '<details><summary>简体中文</summary>欢迎参与社区多语言翻译认领与审校工作！</details>',
    });
    expect(missingEn.some((e) => e.includes('完整英文正文'))).toBe(true);
  });
});

describe('REMOTE_AUDIT_DOCS', () => {
  it('includes Qedium/lean-techcore README.md', () => {
    expect(REMOTE_AUDIT_DOCS).toContainEqual({
      repo: 'lean-techcore',
      ref: 'main',
      path: 'README.md',
    });
  });
});
