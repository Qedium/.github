import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  auditGithubDir,
  auditWorkflowContent,
  auditWorkflowHygiene,
  extractPinTasks,
  verifyPinnedActionTags,
} from './check-actions-runtime.ts';

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const VALID_SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1';
const OTHER_SHA = '949feb2413d6458794dcd2491c4babbbce0c15c1';

describe('auditWorkflowContent', () => {
  it('accepts 40-char SHA pinned Node 24+ actions and local/docker actions', () => {
    const yaml = `
steps:
  - uses: actions/checkout@${VALID_SHA} # v7
  - uses: actions/setup-node@${OTHER_SHA} # v7
  - uses: actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4.2.2
  - uses: ./.github/actions/node-pnpm
  - uses: docker://alpine:3.21
`;
    expect(auditWorkflowContent(yaml, '.github/workflows/ci.yml')).toEqual([]);
  });

  it('rejects mutable tags and Node 20 legacy majors', () => {
    const yaml = `
steps:
  - uses: actions/checkout@v4
  - uses: actions/setup-node@${OTHER_SHA} # v4
  - uses: some/action
`;
    const errors = auditWorkflowContent(yaml, '.github/workflows/bad.yml');
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('40 位完整 commit SHA');
    expect(errors[0]).toContain('Node 20');
    expect(errors[1]).toContain('低于 Node 24 最低要求');
    expect(errors[2]).toContain('缺少版本引用');
  });
});

describe('auditWorkflowHygiene', () => {
  it('rejects commented permissions, missing timeout, pull_request_target, and missing persist-credentials', () => {
    const badYaml = `
# permissions: read-all
on:
  pull_request_target:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${VALID_SHA} # v7
`;
    const errors = auditWorkflowHygiene(badYaml, '.github/workflows/bad.yml');
    expect(errors.some((e) => e.includes('permissions:'))).toBe(true);
    expect(errors.some((e) => e.includes('timeout-minutes:'))).toBe(true);
    expect(errors.some((e) => e.includes('pull_request_target'))).toBe(true);
    expect(errors.some((e) => e.includes('persist-credentials: false'))).toBe(true);
  });

  it('accepts compliant workflows and reusable-workflow-only callers', () => {
    const goodYaml = `
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@${VALID_SHA} # v7
        with:
          persist-credentials: false
`;
    const reusableCallerYaml = `
permissions:
  contents: read
jobs:
  call:
    uses: Qedium/.github/.github/workflows/ci.yml@${VALID_SHA}
`;
    expect(auditWorkflowHygiene(goodYaml, '.github/workflows/good.yml')).toEqual([]);
    expect(auditWorkflowHygiene(reusableCallerYaml, '.github/workflows/call.yml')).toEqual([]);
  });
});

describe('verifyPinnedActionTags', () => {
  it('catches major tag mismatch and degrades gracefully when offline', () => {
    const yaml = `
steps:
  - uses: actions/checkout@${VALID_SHA} # v7
  - uses: actions/setup-node@${OTHER_SHA} # v7
`;
    const tasks = extractPinTasks(yaml, '.github/workflows/ci.yml');
    expect(tasks).toHaveLength(2);

    const res = verifyPinnedActionTags(tasks, {
      fetchTags: (repo) => {
        if (repo === 'actions/checkout') {
          return {
            ok: true,
            byTag: new Map([
              ['v7', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
              ['v4', VALID_SHA],
            ]),
            tagOfSha: new Map([[VALID_SHA, 'v4']]),
          };
        }
        return {
          ok: true,
          byTag: new Map([['v7', OTHER_SHA]]),
          tagOfSha: new Map([[OTHER_SHA, 'v7']]),
        };
      },
    });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toContain('主版本不一致');

    const offline = verifyPinnedActionTags(tasks, {
      fetchTags: () => ({ ok: false, error: 'network down' }),
    });
    expect(offline.errors).toEqual([]);
    expect(offline.warnings).toHaveLength(2);
  });
});

describe('auditGithubDir', () => {
  it('verifies all workflows and actions in Qedium/.github pass SHA, Node 24, and hygiene checks', () => {
    const { filesCount, errors } = auditGithubDir(ROOT_DIR, { skipPinCheck: true });
    expect(filesCount).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});
