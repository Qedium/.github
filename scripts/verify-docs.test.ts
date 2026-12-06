import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { verifyOrgControlPlane } from './verify-docs.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('verifyOrgControlPlane', () => {
  it('passes on the current Qedium/.github repository', () => {
    expect(verifyOrgControlPlane(REPO_ROOT)).toEqual([]);
  });

  it('catches broken links, legacy org names, and missing workflow permissions', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'qedium-org-docs-'));
    try {
      mkdirSync(join(tmp, '.github', 'workflows'), { recursive: true });
      writeFileSync(join(tmp, 'README.md'), 'See [missing](NOPE.md) and lean-online.\n');
      writeFileSync(join(tmp, 'GOVERNANCE.md'), '# Governance\n');
      writeFileSync(
        join(tmp, '.github', 'workflows', 'bad.yml'),
        'name: Bad\non: workflow_dispatch\njobs: {}\n',
      );

      const errors = verifyOrgControlPlane(tmp);
      expect(errors.some((e) => e.includes('存在断链'))).toBe(true);
      expect(errors.some((e) => e.includes('旧组织名'))).toBe(true);
      expect(errors.some((e) => e.includes('缺少顶层显式 permissions'))).toBe(true);
      expect(errors.some((e) => e.includes('org-sync.yml'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
