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

  it('catches profile bilingual discussion drift and stale closed issue links', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'qedium-org-profile-'));
    try {
      mkdirSync(join(tmp, 'profile'), { recursive: true });
      writeFileSync(
        join(tmp, 'profile', 'README.md'),
        [
          '# Qedium',
          '- https://github.com/Qedium/lean-init-ide/discussions/74',
          '- https://github.com/Qedium/lean-init-ide/issues/96',
        ].join('\n'),
      );
      writeFileSync(
        join(tmp, 'profile', 'README.zh-CN.md'),
        ['# Qedium', '- https://github.com/Qedium/lean-init-ide/discussions/74'].join('\n'),
      );
      writeFileSync(join(tmp, 'SUPPORT.md'), '# Support\n');

      const errors = verifyOrgControlPlane(tmp);
      expect(errors.some((e) => e.includes('issues/96'))).toBe(true);
      expect(errors.some((e) => e.includes('discussions/154'))).toBe(true);
      expect(errors.some((e) => e.includes('SUPPORT.md'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
