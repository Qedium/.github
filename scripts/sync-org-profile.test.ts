import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REPOS,
  END,
  MAX_TITLE_LENGTH,
  START,
  discoverOrgRepos,
  filterOrgRepos,
  mergeIssues,
  renderBlock,
  replaceBlock,
  sanitize,
  DOC_TAVERN_ARCHIVE_URL,
  CORE_DISCUSSION_NUMBERS,
  canonicalDiscussionUrl,
  collectDiscussionNodesFromGraphQl,
  selectDiscussions,
  type OrgDiscussion,
  type OrgIssue,
} from './sync-org-profile.ts';

function issue(overrides: Partial<OrgIssue> = {}): OrgIssue {
  return {
    repo: 'lean-init-ide',
    number: 1,
    title: 'Example issue',
    html_url: 'https://github.com/Qedium/lean-init-ide/issues/1',
    labels: ['help wanted'],
    updated_at: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

function discussion(overrides: Partial<OrgDiscussion> = {}): OrgDiscussion {
  return {
    repo: 'lean-init-ide',
    number: 74,
    title: 'Roadmap & Public TODO',
    url: 'https://github.com/Qedium/lean-init-ide/discussions/74',
    category: 'Announcements',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

describe('filterOrgRepos & discoverOrgRepos', () => {
  it('excludes .github, private, archived, and disabled repos while including new public repos like lean-techcore', async () => {
    const payload = [
      { name: '.github', private: false, archived: false, disabled: false },
      { name: 'lean-init-ide', private: false, archived: false, disabled: false },
      { name: 'lean4-wasm', private: false, archived: false, disabled: false },
      { name: 'lean-techcore', private: false, archived: false, disabled: false },
      { name: 'legacy-archive', private: false, archived: true, disabled: false },
      { name: 'internal-secret', private: true, archived: false, disabled: false },
      { name: 'disabled-repo', private: false, archived: false, disabled: true },
    ];

    expect(filterOrgRepos(payload)).toEqual(['lean-init-ide', 'lean4-wasm', 'lean-techcore']);
    await expect(discoverOrgRepos(false, async () => payload)).resolves.toEqual([
      'lean-init-ide',
      'lean4-wasm',
      'lean-techcore',
    ]);
    expect(DEFAULT_REPOS).toContain('lean-techcore');
    await expect(discoverOrgRepos(true)).resolves.toEqual([...DEFAULT_REPOS]);
  });
});

describe('sanitize', () => {
  it('collapses whitespace and escapes markdown brackets', () => {
    expect(sanitize('  Fix [wasm64]\n  worker \t leak  ')).toBe('Fix \\[wasm64\\] worker leak');
  });

  it('caps the title length deterministically', () => {
    expect(sanitize('a'.repeat(MAX_TITLE_LENGTH + 50))).toHaveLength(MAX_TITLE_LENGTH);
  });
});

describe('mergeIssues', () => {
  it('unions labels for duplicated issues in stable label order', () => {
    const merged = mergeIssues([
      [issue({ labels: ['i18n'] })],
      [issue({ labels: ['help wanted'] })],
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.labels).toEqual(['help wanted', 'i18n']);
  });

  it('sorts by most recent update and respects the limit', () => {
    const merged = mergeIssues(
      [
        [
          issue({ number: 1, updated_at: '2026-11-01T00:00:00Z' }),
          issue({ number: 2, updated_at: '2026-11-03T00:00:00Z' }),
          issue({ number: 3, updated_at: '2026-11-02T00:00:00Z' }),
        ],
      ],
      2,
    );

    expect(merged.map((entry) => entry.number)).toEqual([2, 3]);
  });
});

describe('selectDiscussions', () => {
  it('filters out excluded welcome threads and prioritizes pinned then recent discussions', () => {
    const selected = selectDiscussions([
      discussion({ number: 3, title: 'Welcome', updated_at: '2026-12-06T00:00:00Z' }),
      discussion({ number: 75, updated_at: '2026-12-02T00:00:00Z' }),
      discussion({ number: 74, pinned: true, updated_at: '2026-11-20T00:00:00Z' }),
      discussion({ number: 154, updated_at: '2026-12-05T00:00:00Z' }),
    ]);

    expect(selected.map((entry) => entry.number)).toEqual([74, 154, 75]);
  });
});

describe('renderBlock', () => {
  it('renders bilingual blocks with both discussions and issue links', () => {
    const en = renderBlock('en', [issue()], [discussion()]);
    const zh = renderBlock('zh', [issue()], [discussion()]);

    expect(en.startsWith(START)).toBe(true);
    expect(en.endsWith(END)).toBe(true);
    expect(en).toContain('Community Discussions');
    expect(en).toContain('[lean-init-ide#74 — Roadmap & Public TODO]');
    expect(en).toContain('[lean-init-ide#1 — Example issue]');
    expect(zh).toContain('开放中的社区讨论');
    expect(zh).toContain('`Announcements`');
    expect(zh).toContain('`help wanted`');
  });

  it('renders empty-state hints when neither discussions nor issues are open', () => {
    const en = renderBlock('en', [], []);
    const zh = renderBlock('zh', [], []);
    expect(en).toContain('No open community discussions');
    expect(en).toContain('No open `help wanted` or `i18n` issues');
    expect(zh).toContain('当前暂无开放中的社区讨论帖');
    expect(zh).toContain('当前暂无开放的 `help wanted` 或 `i18n` Issue');
  });
});

describe('replaceBlock', () => {
  const source = `# Title\n\n${START}\nold content\n${END}\n\nKeep me.\n`;

  it('replaces only the marker region and preserves manual prose', () => {
    const result = replaceBlock(source, renderBlock('en', [], []), 'profile/README.md');

    expect(result.startsWith('# Title\n\n')).toBe(true);
    expect(result.endsWith('\n\nKeep me.\n')).toBe(true);
    expect(result).not.toContain('old content');
    expect(result).toContain('No open `help wanted`');
  });

  it('is idempotent when the same block is applied twice', () => {
    const block = renderBlock('en', [issue()], [discussion()]);
    const once = replaceBlock(source, block, 'profile/README.md');
    const twice = replaceBlock(once, block, 'profile/README.md');

    expect(twice).toBe(once);
  });

  it('rejects missing, duplicated and misordered markers', () => {
    expect(() => replaceBlock('# no markers\n', renderBlock('en', []), 'a.md')).toThrow(/missing/);
    expect(() =>
      replaceBlock(`${START}\na\n${END}\n${START}\nb\n${END}\n`, renderBlock('en', []), 'a.md'),
    ).toThrow(/duplicate/);
    expect(() => replaceBlock(`${END}\ntext\n${START}\n`, renderBlock('en', []), 'a.md')).toThrow(
      /out of order/,
    );
  });
});

describe('Doc Tavern archive filtering & compact entry', () => {
  it('excludes Doc Tavern and locked archive discussions so core discussions are never crowded out', () => {
    const selected = selectDiscussions([
      {
        repo: 'lean-init-ide',
        number: 269,
        title: '[Doc Tavern] audit',
        url: 'https://github.com/orgs/Qedium/discussions/269',
        category: 'Doc Tavern（文档酒馆）',
        updated_at: '2026-12-18T00:00:00Z',
        locked: true,
      },
      {
        repo: 'lean-init-ide',
        number: 74,
        title: 'Roadmap & Public TODO',
        url: canonicalDiscussionUrl(74),
        category: 'Announcements',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ]);
    expect(selected.map((d) => d.number)).toEqual([74]);
  });

  it('keeps core community discussions ahead of newer announcements and filters nightly relay threads', () => {
    const selected = selectDiscussions(
      [
        discussion({
          number: 521,
          title: '2026-12-28 Nightly Tavern Relay — Batch 1',
          category: 'Announcements',
          updated_at: '2026-12-28T01:56:49Z',
        }),
        discussion({
          number: 522,
          title: '2026-12-28 Nightly Engineering Relay — Batch 2',
          category: 'Announcements',
          updated_at: '2026-12-28T01:56:50Z',
        }),
        discussion({
          number: 523,
          title: '2026-12-28 Nightly Relay — Batch 3',
          category: 'Announcements',
          updated_at: '2026-12-28T01:56:51Z',
        }),
        discussion({
          number: 600,
          title: 'Community Showcase: Lean in Undergrad',
          category: 'Announcements',
          pinned: true,
          updated_at: '2026-12-29T00:00:00Z',
        }),
        discussion({
          number: 74,
          title: 'Roadmap & Public TODO',
          category: 'Announcements',
          updated_at: '2026-12-11T00:00:00Z',
        }),
        discussion({
          number: 75,
          title: 'Proof Arcade Community Challenges',
          category: 'Ideas',
          updated_at: '2026-12-11T00:00:01Z',
        }),
        discussion({
          number: 154,
          title: '[i18n] Community Internationalization',
          category: 'General',
          updated_at: '2026-12-11T00:00:02Z',
        }),
        discussion({
          number: 155,
          title: '[Feedback] Lesson Testing',
          category: 'General',
          updated_at: '2026-12-11T00:00:03Z',
        }),
      ],
      6,
    );

    const nums = selected.map((d) => d.number);
    for (const core of CORE_DISCUSSION_NUMBERS) {
      expect(nums).toContain(core);
    }
    expect(nums).toContain(600);
    expect(nums).not.toContain(521);
    expect(nums).not.toContain(522);
    expect(nums).not.toContain(523);
  });

  it('collects explicitly queried core discussion aliases even when absent from recent list', () => {
    const selected = collectDiscussionNodesFromGraphQl({
      discussions: {
        nodes: [
          {
            number: 522,
            title: '2026-12-28 Nightly Tavern Relay — Batch 2',
            url: canonicalDiscussionUrl(522),
            closed: false,
            locked: false,
            updatedAt: '2026-12-28T01:56:50Z',
            category: { name: 'Announcements' },
          },
        ],
      },
      pinnedDiscussions: { nodes: [] },
      core_74: {
        number: 74,
        title: 'Roadmap & Public TODO',
        url: canonicalDiscussionUrl(74),
        closed: false,
        locked: false,
        updatedAt: '2026-12-11T00:00:00Z',
        category: { name: 'Announcements' },
      },
      core_75: {
        number: 75,
        title: 'Proof Arcade Community Challenges',
        url: canonicalDiscussionUrl(75),
        closed: false,
        locked: false,
        updatedAt: '2026-12-11T00:00:01Z',
        category: { name: 'Ideas' },
      },
      core_154: {
        number: 154,
        title: '[i18n] Community Internationalization',
        url: canonicalDiscussionUrl(154),
        closed: false,
        locked: false,
        updatedAt: '2026-12-11T00:00:02Z',
        category: { name: 'General' },
      },
      core_155: {
        number: 155,
        title: '[Feedback] Lesson Testing',
        url: canonicalDiscussionUrl(155),
        closed: false,
        locked: false,
        updatedAt: '2026-12-11T00:00:03Z',
        category: { name: 'General' },
      },
    });

    expect(selected.map((d) => d.number)).toEqual([155, 154, 75, 74]);
  });

  it('renders a compact Doc Tavern archive link in both English and Chinese profile blocks', () => {
    const en = renderBlock('en', [], []);
    const zh = renderBlock('zh', [], []);
    expect(en).toContain(DOC_TAVERN_ARCHIVE_URL);
    expect(en).toContain('Audit archive:');
    expect(zh).toContain(DOC_TAVERN_ARCHIVE_URL);
    expect(zh).toContain('审计归档：');
  });
});
