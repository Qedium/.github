import { describe, expect, it } from 'vitest';
import {
  END,
  MAX_TITLE_LENGTH,
  START,
  mergeIssues,
  renderBlock,
  replaceBlock,
  sanitize,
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

describe('renderBlock', () => {
  it('renders bilingual blocks with issue links and labels', () => {
    const en = renderBlock('en', [issue()]);
    const zh = renderBlock('zh', [issue()]);

    expect(en.startsWith(START)).toBe(true);
    expect(en.endsWith(END)).toBe(true);
    expect(en).toContain('Live Signals');
    expect(en).toContain('[lean-init-ide#1 — Example issue]');
    expect(zh).toContain('实时动态');
    expect(zh).toContain('`help wanted`');
  });

  it('renders an empty-state hint when nothing is open', () => {
    expect(renderBlock('en', [])).toContain('No open `help wanted` or `i18n` items');
    expect(renderBlock('zh', [])).toContain('当前暂无开放的');
  });
});

describe('replaceBlock', () => {
  const source = `# Title\n\n${START}\nold content\n${END}\n\nKeep me.\n`;

  it('replaces only the marker region and preserves manual prose', () => {
    const result = replaceBlock(source, renderBlock('en', []), 'profile/README.md');

    expect(result.startsWith('# Title\n\n')).toBe(true);
    expect(result.endsWith('\n\nKeep me.\n')).toBe(true);
    expect(result).not.toContain('old content');
    expect(result).toContain('No open `help wanted`');
  });

  it('is idempotent when the same block is applied twice', () => {
    const once = replaceBlock(source, renderBlock('en', [issue()]), 'profile/README.md');
    const twice = replaceBlock(once, renderBlock('en', [issue()]), 'profile/README.md');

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
