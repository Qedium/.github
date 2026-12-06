import { describe, expect, it } from 'vitest';
import {
  evaluateLiveAudit,
  extractGitHubRefs,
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
      body: 'https://github.com/Qedium/lean-init-ide',
    },
  ];

  it('passes when all references are open and aligned across docs', () => {
    expect(evaluateLiveAudit(baseDocs, openStates, cleanDiscussions)).toEqual([]);
  });

  it('flags closed issues, missing discussion coverage, and legacy org mentions in live discussions', () => {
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
    ];

    const errors = evaluateLiveAudit(docs, states, dirtyDiscussions);
    expect(errors.some((e) => e.includes('已关闭的 issues') && e.includes('issues/76'))).toBe(true);
    expect(
      errors.some((e) => e.includes('lean-init-ide:README.md') && e.includes('discussions/154')),
    ).toBe(true);
    expect(errors.some((e) => e.includes('Discussion #74') && e.includes('lean-online'))).toBe(
      true,
    );
  });
});
