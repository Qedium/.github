import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  auditGithubDir,
  auditWorkflowContent,
  auditWorkflowHygiene,
  extractPinTasks,
  verifyPinnedActionTags,
} from './check-actions-runtime.ts';

const SHA40 = '3d3c42e5aac5ba805825da76410c181273ba90b1';
const SHA40_ALT = '949feb2413d6458794dcd2491c4babbbce0c15c1';
const SHA64 = 'a'.repeat(64);

describe('auditWorkflowContent', () => {
  it('accepts full 40-char SHA-1, 64-char SHA-256, local actions, and docker refs', () => {
    const yaml = [
      'steps:',
      `  - uses: actions/checkout@${SHA40} # v7`,
      `  - uses: actions/setup-node@${SHA64} # v7`,
      '  - uses: ./.github/actions/node-pnpm',
      '  - uses: docker://alpine:3.20',
    ].join('\n');

    expect(auditWorkflowContent(yaml, '.github/workflows/ci.yml')).toEqual([]);
  });

  it('rejects mutable tags, missing refs, and deprecated Node 20 major annotations', () => {
    const yaml = [
      'steps:',
      '  - uses: actions/checkout@v4',
      '  - uses: actions/setup-node',
      `  - uses: actions/setup-node@${SHA40_ALT} # v4`,
    ].join('\n');

    const errors = auditWorkflowContent(yaml, '.github/workflows/bad.yml');
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('mutable ref forbidden');
    expect(errors[0]).toContain('deprecated Node 20 major');
    expect(errors[1]).toContain('missing ref');
    expect(errors[2]).toContain('below Node 24 minimum');
  });
});

describe('auditWorkflowHygiene', () => {
  it('passes for least-privilege workflow with timeout and persist-credentials: false', () => {
    const yaml = [
      'name: CI',
      'on: push',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  test:',
      '    runs-on: ubuntu-latest',
      '    timeout-minutes: 10',
      '    steps:',
      `      - uses: actions/checkout@${SHA40} # v7`,
      '        with:',
      '          persist-credentials: false',
    ].join('\n');

    expect(auditWorkflowHygiene(yaml, '.github/workflows/ci.yml')).toEqual([]);
  });

  it('reports missing permissions, missing timeout-minutes, pull_request_target, and persist-credentials', () => {
    const yaml = [
      'name: Unsafe',
      'on: pull_request_target',
      'jobs:',
      '  test:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      `      - uses: actions/checkout@${SHA40} # v7`,
    ].join('\n');

    const errors = auditWorkflowHygiene(yaml, '.github/workflows/unsafe.yml');
    expect(errors).toHaveLength(4);
    expect(errors.join('\n')).toContain('missing top-level permissions');
    expect(errors.join('\n')).toContain('timeout-minutes');
    expect(errors.join('\n')).toContain('pull_request_target');
    expect(errors.join('\n')).toContain('persist-credentials: false');
  });
});

describe('verifyPinnedActionTags', () => {
  it('detects SHA/tag mismatch and warns on offline lookup failures', () => {
    const yaml = `      - uses: actions/checkout@${SHA40} # v7\n`;
    const tasks = extractPinTasks(yaml, '.github/workflows/ci.yml');
    expect(tasks).toHaveLength(1);

    const exact = verifyPinnedActionTags(tasks, {
      fetchTags: () => ({
        ok: true,
        byTag: new Map([['v7', SHA40]]),
        tagOfSha: new Map([[SHA40, 'v7']]),
      }),
    });
    expect(exact.errors).toEqual([]);
    expect(exact.warnings).toEqual([]);

    const mismatch = verifyPinnedActionTags(tasks, {
      fetchTags: () => ({
        ok: true,
        byTag: new Map([['v7', SHA40_ALT]]),
        tagOfSha: new Map([[SHA40, 'v6']]),
      }),
    });
    expect(mismatch.errors).toHaveLength(1);
    expect(mismatch.errors[0]).toContain('mismatching comment major');

    const offline = verifyPinnedActionTags(tasks, {
      fetchTags: () => ({ ok: false, error: 'network unavailable' }),
    });
    expect(offline.errors).toEqual([]);
    expect(offline.warnings).toHaveLength(1);
  });
});

describe('auditGithubDir', () => {
  it('scans both workflows and composite actions and skips pin check when requested', () => {
    const root = mkdtempSync(join(tmpdir(), 'qedium-actions-runtime-'));
    try {
      mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
      mkdirSync(join(root, '.github', 'actions', 'sample'), { recursive: true });
      writeFileSync(
        join(root, '.github', 'workflows', 'ci.yml'),
        [
          'name: CI',
          'on: push',
          'permissions:',
          '  contents: read',
          'jobs:',
          '  build:',
          '    runs-on: ubuntu-latest',
          '    timeout-minutes: 5',
          '    steps:',
          `      - uses: actions/checkout@${SHA40} # v7`,
          '        with:',
          '          persist-credentials: false',
        ].join('\n'),
      );
      writeFileSync(
        join(root, '.github', 'actions', 'sample', 'action.yml'),
        [
          'runs:',
          '  using: composite',
          '  steps:',
          `    - uses: actions/setup-node@${SHA40_ALT} # v7`,
        ].join('\n'),
      );

      const res = auditGithubDir(root, { skipPinCheck: true });
      expect(res.filesCount).toBe(2);
      expect(res.pinsChecked).toBe(0);
      expect(res.errors).toEqual([]);
      expect(res.warnings).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
