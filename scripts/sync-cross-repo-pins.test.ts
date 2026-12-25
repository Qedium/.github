import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildPushArgs,
  buildSyncPrBody,
  CONTROL_PLANE_SCRIPTS,
  CONTROL_PLANE_WATCHED_PATHS,
  GitHubHttpError,
  listLocalYamlTargets,
  replaceControlPlanePins,
  resolveControlPlaneSha,
  scanDirsForRepo,
  scanRemoteDrift,
  TARGET_REPOS,
  type JsonFetcher,
} from './sync-cross-repo-pins.ts';

const OLD_SHA = '12dbcbf78d38ddc2e5e484d612506fe633928190';
const NEW_SHA = '3e3076109cf40caf3c05d146baeaf3ef38ede8f2';
const ACTIONS_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SCRIPTS_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('replaceControlPlanePins', () => {
  it('updates both reusable workflow uses and control_plane_ref pins', () => {
    const sample = [
      'jobs:',
      '  auto-merge:',
      `    uses: Qedium/.github/.github/workflows/auto-merge.yml@${OLD_SHA} # main`,
      '    with:',
      '      pr_number: "1"',
      `      control_plane_ref: ${OLD_SHA}`,
    ].join('\n');

    const res = replaceControlPlanePins(sample, NEW_SHA);
    expect(res.changed).toBe(true);
    expect(res.replacements).toBe(2);
    expect(res.previousShas).toEqual([OLD_SHA]);
    expect(res.content).toContain(`auto-merge.yml@${NEW_SHA} # main`);
    expect(res.content).toContain(`control_plane_ref: ${NEW_SHA}`);
    expect(res.content).not.toContain(OLD_SHA);
  });

  it('does not touch third-party action SHAs or already-synced pins', () => {
    const sample = [
      '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7',
      `    uses: Qedium/.github/.github/workflows/auto-merge.yml@${NEW_SHA} # main`,
      `      control_plane_ref: '${NEW_SHA}'`,
    ].join('\n');

    const res = replaceControlPlanePins(sample, NEW_SHA);
    expect(res.changed).toBe(false);
    expect(res.replacements).toBe(0);
    expect(res.content).toBe(sample);
  });

  it('rejects non-40-char target SHAs', () => {
    expect(() => replaceControlPlanePins('', 'main')).toThrow(/Invalid target 40-char/);
  });
});

describe('buildSyncPrBody', () => {
  it('generates bilingual summary with checked verification boxes', () => {
    const body = buildSyncPrBody('lean-init-ide', NEW_SHA, ['.github/workflows/auto-merge.yml']);
    expect(body).toContain('<summary>简体中文</summary>');
    expect(body).toContain('## Summary');
    expect(body).toContain('## Verification');
    expect(body).toContain('- [x] ');
    expect(body).toContain(NEW_SHA);
    expect(body).toContain('.github/actions/*/action.ya?ml');
  });
});

describe('buildPushArgs', () => {
  it('uses explicit remote SHA for --force-with-lease when remote branch exists', () => {
    expect(buildPushArgs('chore/sync-cross-repo-pins', NEW_SHA)).toEqual([
      'push',
      `--force-with-lease=refs/heads/chore/sync-cross-repo-pins:${NEW_SHA}`,
      'origin',
      'HEAD:refs/heads/chore/sync-cross-repo-pins',
    ]);
  });

  it('uses plain branch push when remote branch does not exist yet', () => {
    expect(buildPushArgs('chore/sync-cross-repo-pins', '')).toEqual([
      'push',
      'origin',
      'HEAD:refs/heads/chore/sync-cross-repo-pins',
    ]);
  });
});

describe('TARGET_REPOS', () => {
  it('covers child repositories including .github/actions and excludes .github self-sync', () => {
    expect(TARGET_REPOS).toContain('lean-init-ide');
    expect(TARGET_REPOS).toContain('lean4-wasm');
    expect(TARGET_REPOS).toContain('lean-techcore');
    expect(TARGET_REPOS).not.toContain('.github');

    for (const repo of TARGET_REPOS) {
      expect(scanDirsForRepo(repo)).toEqual(['.github/workflows', '.github/actions']);
    }
  });
});

describe('CONTROL_PLANE_WATCHED_PATHS', () => {
  it('replaces whole-directory scripts watch with exact cross-repo control-plane scripts', () => {
    expect(CONTROL_PLANE_WATCHED_PATHS).not.toContain('scripts');
    expect(CONTROL_PLANE_WATCHED_PATHS).not.toContain('scripts/**');
    expect(CONTROL_PLANE_WATCHED_PATHS).toContain('.github/workflows');
    expect(CONTROL_PLANE_WATCHED_PATHS).toContain('.github/actions');

    const expectedScripts = [
      'scripts/auto-merge-policy.ts',
      'scripts/domino-leaf-batch.ts',
      'scripts/pr-refresh-policy.ts',
      'scripts/upsert-pr-summary.ts',
      'scripts/lib/org-label-catalog.ts',
      'scripts/lib/pr-diff-policy.ts',
    ];
    expect(CONTROL_PLANE_SCRIPTS).toEqual(expectedScripts);
    for (const script of expectedScripts) {
      expect(CONTROL_PLANE_WATCHED_PATHS).toContain(script);
    }

    const repoOnlyScripts = [
      'scripts/arch-drift-audit.ts',
      'scripts/check-pr-body.ts',
      'scripts/kofi-append.ts',
      'scripts/sync-cross-repo-pins.ts',
      'scripts/sync-org-profile.ts',
      'scripts/sync-roadmap-drift.ts',
      'scripts/trae-hook-guard.mjs',
      'scripts/trae-hook-guard.d.mts',
      'scripts/verify-docs.ts',
      'scripts/verify-live-refs.ts',
      'scripts/auto-merge-policy.test.ts',
      'scripts/sync-cross-repo-pins.test.ts',
      'scripts/workflow-contracts.test.ts',
    ];
    const matchesWatchedPath = (file: string): boolean =>
      CONTROL_PLANE_WATCHED_PATHS.some(
        (watched) => file === watched || file.startsWith(`${watched}/`),
      );

    for (const script of expectedScripts) {
      expect(matchesWatchedPath(script), `${script} should trigger pin sync`).toBe(true);
    }
    for (const script of repoOnlyScripts) {
      expect(matchesWatchedPath(script), `${script} must not trigger pin sync`).toBe(false);
    }
  });

  it('matches all scripts sparse-checked out by reusable workflow_call workflows', () => {
    const workflowsDir = join(process.cwd(), '.github', 'workflows');
    const referencedScripts = new Set<string>();
    for (const file of readdirSync(workflowsDir)) {
      if (!/\.ya?ml$/.test(file)) continue;
      const content = readFileSync(join(workflowsDir, file), 'utf8');
      if (!/^on:\s*\r?\n\s+workflow_call:/m.test(content)) continue;
      for (const match of content.matchAll(/\bscripts\/[A-Za-z0-9._/-]+\.(?:ts|mjs|js)\b/g)) {
        referencedScripts.add(match[0]);
      }
    }
    expect([...CONTROL_PLANE_SCRIPTS].sort()).toEqual([...referencedScripts].sort());
  });
});

describe('resolveControlPlaneSha', () => {
  it('picks the latest commit across watched control-plane paths instead of main HEAD', async () => {
    const requestedUrls: string[] = [];
    const responses: Record<string, unknown> = {
      [encodeURIComponent('.github/workflows')]: [
        { sha: NEW_SHA, commit: { committer: { date: '2026-12-20T01:00:00Z' } } },
      ],
      [encodeURIComponent('.github/actions')]: [
        { sha: ACTIONS_SHA, commit: { committer: { date: '2026-12-22T12:00:00Z' } } },
      ],
      [encodeURIComponent('scripts/domino-leaf-batch.ts')]: [
        { sha: SCRIPTS_SHA, commit: { committer: { date: '2026-12-21T08:00:00Z' } } },
      ],
    };

    const fakeFetch: JsonFetcher = async <T>(url: string): Promise<T> => {
      requestedUrls.push(url);
      for (const [encodedPath, payload] of Object.entries(responses)) {
        if (url.includes(`path=${encodedPath}`)) {
          return payload as T;
        }
      }
      if (url.includes('path=scripts%2F')) {
        return [] as T;
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const sha = await resolveControlPlaneSha('token', fakeFetch);
    expect(sha).toBe(ACTIONS_SHA);
    expect(requestedUrls).toHaveLength(CONTROL_PLANE_WATCHED_PATHS.length);
    for (const url of requestedUrls) {
      expect(url).not.toMatch(/\/commits\/main$/);
      expect(url).not.toContain('path=scripts&');
      expect(url).toContain('per_page=1');
    }
  });

  it('picks a newer commit when any cross-repo control-plane script changes', async () => {
    const scriptCommitFetch: JsonFetcher = async <T>(url: string): Promise<T> => {
      if (url.includes(`path=${encodeURIComponent('scripts/upsert-pr-summary.ts')}`)) {
        return [{ sha: SCRIPTS_SHA, commit: { committer: { date: '2026-12-24T09:00:00Z' } } }] as T;
      }
      if (url.includes(`path=${encodeURIComponent('.github/workflows')}`)) {
        return [{ sha: NEW_SHA, commit: { committer: { date: '2026-12-20T01:00:00Z' } } }] as T;
      }
      return [] as T;
    };
    await expect(resolveControlPlaneSha(undefined, scriptCommitFetch)).resolves.toBe(SCRIPTS_SHA);
  });

  it('skips watched paths with no commit history and throws if none exist', async () => {
    const partialFetch: JsonFetcher = async <T>(url: string): Promise<T> => {
      if (url.includes(`path=${encodeURIComponent('scripts/auto-merge-policy.ts')}`)) {
        return [{ sha: SCRIPTS_SHA, commit: { author: { date: '2026-12-19T00:00:00Z' } } }] as T;
      }
      return [] as T;
    };
    await expect(resolveControlPlaneSha(undefined, partialFetch)).resolves.toBe(SCRIPTS_SHA);

    const emptyFetch: JsonFetcher = async <T>(): Promise<T> => [] as T;
    await expect(resolveControlPlaneSha(undefined, emptyFetch)).rejects.toThrow(
      /Could not resolve any commit/,
    );
  });
});

describe('composite action scanning', () => {
  it('detects pin drift inside nested .github/actions/*/action.yml and action.yaml files', async () => {
    const wfYaml = `uses: Qedium/.github/.github/workflows/auto-merge.yml@${NEW_SHA}\n`;
    const actionYml = `runs:\n  using: composite\n  steps:\n    - uses: Qedium/.github/.github/actions/node-pnpm@${OLD_SHA}\n`;
    const actionYaml = `runs:\n  using: composite\n  steps:\n    - uses: Qedium/.github/.github/actions/actionlint@${OLD_SHA}\n`;

    const encode = (text: string) => ({ content: Buffer.from(text, 'utf8').toString('base64') });

    const table: Record<string, unknown> = {
      'contents/.github/workflows': [
        { name: 'ci.yml', path: '.github/workflows/ci.yml', type: 'file' },
      ],
      'contents/.github/workflows/ci.yml': encode(wfYaml),
      'contents/.github/actions': [
        { name: 'setup-foo', path: '.github/actions/setup-foo', type: 'dir' },
        { name: 'lint-bar', path: '.github/actions/lint-bar', type: 'dir' },
        { name: 'README.md', path: '.github/actions/README.md', type: 'file' },
      ],
      'contents/.github/actions/setup-foo': [
        { name: 'action.yml', path: '.github/actions/setup-foo/action.yml', type: 'file' },
        { name: 'helper.sh', path: '.github/actions/setup-foo/helper.sh', type: 'file' },
      ],
      'contents/.github/actions/setup-foo/action.yml': encode(actionYml),
      'contents/.github/actions/lint-bar': [
        { name: 'action.yaml', path: '.github/actions/lint-bar/action.yaml', type: 'file' },
      ],
      'contents/.github/actions/lint-bar/action.yaml': encode(actionYaml),
    };

    const fakeFetch: JsonFetcher = async <T>(url: string): Promise<T> => {
      for (const [suffix, value] of Object.entries(table)) {
        if (url.endsWith(suffix)) return value as T;
      }
      throw new GitHubHttpError(404, url, 'Not Found');
    };

    const drifts = await scanRemoteDrift('lean-init-ide', NEW_SHA, undefined, fakeFetch);
    expect(drifts).toEqual([
      {
        path: '.github/actions/setup-foo/action.yml',
        replacements: 1,
        previousShas: [OLD_SHA],
      },
      {
        path: '.github/actions/lint-bar/action.yaml',
        replacements: 1,
        previousShas: [OLD_SHA],
      },
    ]);
  });

  it('ignores 404 when a child repo has no .github/actions directory', async () => {
    const fakeFetch: JsonFetcher = async <T>(url: string): Promise<T> => {
      if (url.endsWith('contents/.github/workflows')) return [] as T;
      throw new GitHubHttpError(404, url, 'Not Found');
    };
    const drifts = await scanRemoteDrift('lean-techcore', NEW_SHA, undefined, fakeFetch);
    expect(drifts).toEqual([]);
  });

  it('discovers and updates local nested .github/actions/*/action.yml and .yaml files', () => {
    const root = mkdtempSync(join(tmpdir(), 'qedium-pin-test-'));
    try {
      mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
      mkdirSync(join(root, '.github', 'actions', 'my-action'), { recursive: true });
      mkdirSync(join(root, '.github', 'actions', 'alt-action'), { recursive: true });
      writeFileSync(
        join(root, '.github', 'workflows', 'ci.yml'),
        `uses: Qedium/.github/.github/workflows/auto-merge.yml@${OLD_SHA}\n`,
      );
      writeFileSync(
        join(root, '.github', 'actions', 'README.md'),
        `uses: Qedium/.github/.github/actions/node-pnpm@${OLD_SHA}\n`,
      );
      writeFileSync(
        join(root, '.github', 'actions', 'my-action', 'action.yml'),
        `uses: Qedium/.github/.github/actions/node-pnpm@${OLD_SHA}\n`,
      );
      writeFileSync(
        join(root, '.github', 'actions', 'alt-action', 'action.yaml'),
        `uses: Qedium/.github/.github/actions/actionlint@${OLD_SHA}\n`,
      );

      const targets = listLocalYamlTargets(root, ['.github/workflows', '.github/actions']).sort();
      expect(targets).toEqual([
        '.github/actions/alt-action/action.yaml',
        '.github/actions/my-action/action.yml',
        '.github/workflows/ci.yml',
      ]);

      for (const rel of targets) {
        const full = join(root, rel);
        const res = replaceControlPlanePins(readFileSync(full, 'utf8'), NEW_SHA);
        expect(res.changed).toBe(true);
        expect(res.content).toContain(NEW_SHA);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
