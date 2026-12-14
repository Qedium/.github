import { describe, expect, it, vi } from 'vitest';
import {
  applyChecklistMatches,
  collectEventCommits,
  parseCommitCheckDirectives,
  syncIssueChecklists,
} from './sync-issue-checklist.ts';

describe('parseCommitCheckDirectives', () => {
  it('parses explicit issue prefixes and fallback Refs/Closes/#N references', () => {
    const directives = parseCommitCheckDirectives([
      {
        id: '1234567890abcdef',
        message: 'feat: sync\n\nCheck: #42 `parser`, lexer; #18 abi\n',
      },
      {
        sha: 'fedcba9876543210',
        message: 'fix: docs\n\nDone: README\nRefs: #99\n',
      },
    ]);

    expect(directives).toEqual([
      { issueNumber: 42, keyword: '`parser`', shortSha: '1234567' },
      { issueNumber: 42, keyword: 'lexer', shortSha: '1234567' },
      { issueNumber: 18, keyword: 'abi', shortSha: '1234567' },
      { issueNumber: 99, keyword: 'README', shortSha: 'fedcba9' },
    ]);
  });
});

describe('collectEventCommits', () => {
  it('extracts commits from push or pull_request payloads', () => {
    expect(
      collectEventCommits({
        pull_request: {
          title: 'feat: update (#12)',
          body: 'Checklist: #12 item-a',
          head: { sha: 'abcdef1234567' },
        },
      }),
    ).toEqual([
      {
        sha: 'abcdef1234567',
        message: 'feat: update (#12)\nChecklist: #12 item-a',
      },
    ]);
  });
});

describe('applyChecklistMatches', () => {
  it('prioritizes backtick tokens, skips code fences, and stays idempotent', () => {
    const body = [
      '## Tasks',
      '- [ ] Implement `parser` module',
      '- [ ] Add `parser-tests` suite',
      '- [x] Setup CI',
      '```markdown',
      '- [ ] `parser` in code block',
      '```',
    ].join('\n');

    const first = applyChecklistMatches(body, [
      { keyword: 'parser', shortSha: '1234567' },
      { keyword: 'Setup CI', shortSha: '1234567' },
      { keyword: 'missing-item', shortSha: '1234567' },
    ]);

    expect(first.matched).toHaveLength(1);
    expect(first.alreadyChecked).toHaveLength(1);
    expect(first.unmatched).toHaveLength(1);
    expect(first.updatedBody).toContain('- [x] Implement `parser` module `(1234567)`');
    expect(first.updatedBody).toContain('- [ ] Add `parser-tests` suite');
    expect(first.updatedBody).toContain('- [ ] `parser` in code block');

    const second = applyChecklistMatches(first.updatedBody, [
      { keyword: 'parser', shortSha: '9999999' },
    ]);
    expect(second.matched).toHaveLength(0);
    expect(second.alreadyChecked).toHaveLength(1);
    expect(second.updatedBody).toBe(first.updatedBody);
  });
});

describe('syncIssueChecklists', () => {
  it('validates without patching in dryRun + strict mode and throws on unmatched keywords', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ body: '- [ ] Build `alpha`\n- [ ] Build `beta`\n' }), {
        status: 200,
      }),
    );

    const okResult = await syncIssueChecklists({
      eventPayload: { pull_request: { title: 'feat', body: 'Check: #10 alpha' } },
      repository: 'Qedium/lean-init-ide',
      token: 'tok',
      fetchImpl: fetchMock,
      dryRun: true,
      strict: true,
    });
    expect(okResult.updatedIssues).toEqual([{ issueNumber: 10, matchedCount: 1 }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const fetchFail = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ body: '- [ ] Build `alpha`\n' }), {
        status: 200,
      }),
    );
    await expect(
      syncIssueChecklists({
        eventPayload: { pull_request: { title: 'feat', body: 'Check: #10 nonexistent' } },
        repository: 'Qedium/lean-init-ide',
        token: 'tok',
        fetchImpl: fetchFail,
        dryRun: true,
        strict: true,
      }),
    ).rejects.toThrow(/unmatched checklist keyword/);
  });
});
