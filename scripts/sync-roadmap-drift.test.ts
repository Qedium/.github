import { describe, expect, it, vi } from 'vitest';
import {
  checkDiscussionDrift,
  extractLineRefs,
  runOfflineSelfTest,
  scanAndFixDrift,
} from './sync-roadmap-drift.ts';

describe('extractLineRefs', () => {
  it('extracts full URLs, cross-repo refs, PR #M, and local #N references without duplicates', () => {
    const refs = extractLineRefs(
      'Ship feature — #74 (PR #88), lean4-wasm#6 and https://github.com/Qedium/lean-techcore/pull/12',
      'lean-init-ide',
    );
    expect(refs).toEqual([
      { repo: 'lean-techcore', kind: 'pull', number: 12 },
      { repo: 'lean4-wasm', kind: 'issue', number: 6 },
      { repo: 'lean-init-ide', kind: 'pull', number: 88 },
      { repo: 'lean-init-ide', kind: 'issue', number: 74 },
    ]);
  });
});

describe('scanAndFixDrift', () => {
  it('ticks items only when all referenced Issues/PRs are completed and skips code fences', async () => {
    const body = [
      '## Milestones',
      '- [ ] Completed item — #10 (PR #11)',
      '- [ ] Partial item — #10 and #12',
      '- [ ] Plain item without refs',
      '```markdown',
      '- [ ] Code block item — #10',
      '```',
    ].join('\n');

    const result = await scanAndFixDrift(body, 'lean-init-ide', async (ref) => {
      if (ref.number === 10 || ref.number === 11) {
        return { closedCompleted: true, label: `${ref.repo}#${ref.number} (closed)` };
      }
      return { closedCompleted: false, label: `${ref.repo}#${ref.number} (open)` };
    });

    expect(result.drifted).toHaveLength(1);
    expect(result.drifted[0]?.lineIndex).toBe(1);
    expect(result.updatedBody).toContain('- [x] Completed item — #10 (PR #11)');
    expect(result.updatedBody).toContain('- [ ] Partial item — #10 and #12');
    expect(result.updatedBody).toContain('- [ ] Code block item — #10');
  });
});

describe('checkDiscussionDrift', () => {
  it('emits GitHub Actions warning annotations in read-only check mode', async () => {
    const logs: string[] = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              repository: {
                discussion: {
                  id: 'D_1',
                  title: 'Roadmap',
                  body: '- [ ] Ship wasm64 worker — lean4-wasm#6\n',
                },
              },
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ state: 'closed', state_reason: 'completed' }), {
          status: 200,
        }),
      );

    const count = await checkDiscussionDrift({
      repo: 'lean-init-ide',
      number: 74,
      token: 'tok',
      apply: false,
      fetchImpl: fetchMock,
      logger: { log: (msg: string) => logs.push(msg), warn: (msg: string) => logs.push(msg) },
    });

    expect(count).toBe(1);
    expect(logs.some((line) => line.startsWith('::warning title=Roadmap Drift'))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('passes deterministic offline self-test', async () => {
    expect(await runOfflineSelfTest()).toBe(0);
  });
});
