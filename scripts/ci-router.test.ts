import { describe, expect, it } from 'vitest';
import {
  CI_ROUTES_SCHEMA,
  evaluateCiRoutes,
  formatGitHubOutputs,
  formatStepSummaryMarkdown,
  matchesGlob,
  parseCliArgs,
  parseManifest,
  type CiRouteManifest,
} from './ci-router.ts';

const SAMPLE_MANIFEST: CiRouteManifest = parseManifest({
  schema: CI_ROUTES_SCHEMA,
  always_full_events: ['push', 'merge_group', 'workflow_dispatch'],
  always_full_paths: ['package.json', 'pnpm-lock.yaml', 'config/**'],
  known_top_level_paths: [
    'src',
    'docs',
    'tests',
    'package.json',
    'pnpm-lock.yaml',
    'config',
    'README.md',
  ],
  lanes: {
    docs: ['docs/**', 'README.md'],
    frontend: ['src/**', 'tests/**'],
    wasm: { paths: ['src/runtime/**'], always: false },
  },
});

describe('matchesGlob', () => {
  it('supports single-segment *, ?, and multi-segment ** globs deterministically', () => {
    expect(matchesGlob('docs/guide/intro.md', 'docs/**')).toBe(true);
    expect(matchesGlob('docs/intro.md', 'docs/**')).toBe(true);
    expect(matchesGlob('src/a/b/c.test.ts', 'src/**/*.test.ts')).toBe(true);
    expect(matchesGlob('src/c.test.ts', 'src/**/*.test.ts')).toBe(true);
    expect(matchesGlob('src/c.ts', 'src/**/*.test.ts')).toBe(false);
    expect(matchesGlob('a/b.ts', 'a/*.ts')).toBe(true);
    expect(matchesGlob('a/x/b.ts', 'a/*.ts')).toBe(false);
    expect(matchesGlob('README.md', 'README.??')).toBe(true);
  });
});

describe('evaluateCiRoutes (fail-closed)', () => {
  it('routes narrow PR changes to only matching lanes', () => {
    const result = evaluateCiRoutes({
      manifest: SAMPLE_MANIFEST,
      event: 'pull_request',
      changedFiles: ['docs/OPERATIONS.md', 'README.md'],
    });
    expect(result.mode).toBe('routed');
    expect(result.full).toBe(false);
    expect(result.lanes).toEqual({
      docs: true,
      frontend: false,
      wasm: false,
    });
  });

  it('fails closed on push, merge_group, and workflow_dispatch events', () => {
    for (const event of ['push', 'merge_group', 'workflow_dispatch']) {
      const result = evaluateCiRoutes({
        manifest: SAMPLE_MANIFEST,
        event,
        changedFiles: ['README.md'],
      });
      expect(result.mode).toBe('full');
      expect(result.full).toBe(true);
      expect(result.lanes).toEqual({ docs: true, frontend: true, wasm: true });
    }
  });

  it('fails closed on unknown top-level paths', () => {
    const result = evaluateCiRoutes({
      manifest: SAMPLE_MANIFEST,
      event: 'pull_request',
      changedFiles: ['new-top-dir/file.ts'],
    });
    expect(result.mode).toBe('full');
    expect(result.full).toBe(true);
    expect(result.reason).toContain('unknown top-level path');
  });

  it('fails closed on workflow edits, manifest edits, or always_full_paths', () => {
    for (const file of ['.github/workflows/ci.yml', '.github/ci-routes.json', 'package.json']) {
      const result = evaluateCiRoutes({
        manifest: SAMPLE_MANIFEST,
        event: 'pull_request',
        changedFiles: [file],
      });
      expect(result.mode).toBe('full');
      expect(result.full).toBe(true);
      expect(result.reason).toContain('always-full path');
    }
  });

  it('fails closed when diff bounds are missing or git diff fails', () => {
    const result = evaluateCiRoutes({
      manifest: SAMPLE_MANIFEST,
      event: 'pull_request',
      changedFiles: null,
      diffError: 'missing or zero base/head SHA',
    });
    expect(result.mode).toBe('full');
    expect(result.full).toBe(true);
    expect(result.reason).toContain('diff unavailable');
  });

  it('formats GitHub Actions outputs (including lanes-json), step summary markdown, and parses CLI flags', () => {
    const result = evaluateCiRoutes({
      manifest: SAMPLE_MANIFEST,
      event: 'pull_request',
      changedFiles: ['src/runtime/worker.ts'],
    });
    const out = formatGitHubOutputs(result);
    expect(out).toContain('mode=routed\n');
    expect(out).toContain('full=false\n');
    expect(out).toContain('lanes-json={"docs":false,"frontend":true,"wasm":true}\n');
    expect(out).toContain('frontend=true\n');
    expect(out).toContain('lane_wasm=true\n');
    expect(out).toContain('docs=false\n');

    const summary = formatStepSummaryMarkdown(result);
    expect(summary).toContain('### CI Route Decision');
    expect(summary).toContain('| `frontend` | run |');
    expect(summary).toContain('| `docs` | skip |');

    const args = parseCliArgs(
      [
        '--manifest',
        'custom.json',
        '--event',
        'pull_request',
        '--base',
        'aaa',
        '--head',
        'bbb',
        '--write-step-summary',
        '--json',
      ],
      { GITHUB_STEP_SUMMARY: '/tmp/summary.md' },
    );
    expect(args).toEqual({
      manifestPath: 'custom.json',
      event: 'pull_request',
      base: 'aaa',
      head: 'bbb',
      githubOutput: '',
      writeStepSummary: true,
      stepSummaryFile: '/tmp/summary.md',
      json: true,
    });
  });

  it('rejects manifests with wrong schema version', () => {
    expect(() =>
      parseManifest({
        schema: 'wrong-v0',
        always_full_events: [],
        always_full_paths: [],
        known_top_level_paths: [],
        lanes: {},
      }),
    ).toThrow(/Unsupported CI route manifest schema/);
  });
});
