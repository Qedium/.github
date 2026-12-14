import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { auditGithubDir, auditWorkflowContent } from './check-actions-runtime.ts';

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));

describe('auditWorkflowContent', () => {
  it('accepts 40-char SHA pinned Node 24+ actions and local/docker actions', () => {
    const yaml = `
steps:
  - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7
  - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7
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
  - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v4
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

describe('auditGithubDir', () => {
  it('verifies all workflows and actions in Qedium/.github pass SHA + Node 24 checks', () => {
    const { filesCount, errors } = auditGithubDir(ROOT_DIR);
    expect(filesCount).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});
