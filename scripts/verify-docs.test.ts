import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { verifyOrgControlPlane } from './verify-docs.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const VALID_AUTO_BLOCK = [
  '<!-- AUTO:START -->',
  '- https://github.com/Qedium/lean-init-ide/discussions/74',
  '- https://github.com/Qedium/lean-init-ide/discussions/75',
  '- https://github.com/Qedium/lean-init-ide/discussions/154',
  '- https://github.com/Qedium/lean-init-ide/discussions/155',
  '<!-- AUTO:END -->',
].join('\n');

describe('verifyOrgControlPlane', () => {
  it('passes on the current Qedium/.github repository', () => {
    expect(verifyOrgControlPlane(REPO_ROOT)).toEqual([]);
  });

  it('catches broken links, empty link targets, placeholders, legacy org names, and missing workflow permissions', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'qedium-org-docs-'));
    try {
      mkdirSync(join(tmp, '.github', 'workflows'), { recursive: true });
      writeFileSync(
        join(tmp, 'README.md'),
        [
          '# Docs',
          'See [missing](NOPE.md), ![diagram](missing.svg), [empty](), and lean-online.',
          'TODO: replace https://example.com with real link.',
        ].join('\n'),
      );
      writeFileSync(join(tmp, 'GOVERNANCE.md'), '# Governance\n');
      writeFileSync(
        join(tmp, '.github', 'workflows', 'bad.yml'),
        'name: Bad\non: workflow_dispatch\njobs: {}\n',
      );

      const errors = verifyOrgControlPlane(tmp);
      expect(errors.some((e) => e.includes('存在断链 (NOPE.md)'))).toBe(true);
      expect(errors.some((e) => e.includes('存在断链 (missing.svg)'))).toBe(true);
      expect(errors.some((e) => e.includes('存在空链接目标'))).toBe(true);
      expect(errors.some((e) => e.includes('占位符 (TODO:)'))).toBe(true);
      expect(errors.some((e) => e.includes('占位符 (example.com)'))).toBe(true);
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

  it('enforces bilingual H2 heading parity and valid AUTO sync markers on profile READMEs', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'qedium-org-parity-'));
    try {
      mkdirSync(join(tmp, 'profile'), { recursive: true });
      writeFileSync(
        join(tmp, 'profile', 'README.md'),
        [
          '# Qedium',
          '## Architecture',
          '```bash',
          '## comment inside code fence should not count',
          '```',
          '## Roadmap',
          VALID_AUTO_BLOCK,
        ].join('\n'),
      );
      writeFileSync(
        join(tmp, 'profile', 'README.zh-CN.md'),
        [
          '# Qedium',
          '## 架构',
          '<!-- AUTO:END -->',
          '<!-- AUTO:START -->',
          '- https://github.com/Qedium/lean-init-ide/discussions/74',
          '- https://github.com/Qedium/lean-init-ide/discussions/75',
          '- https://github.com/Qedium/lean-init-ide/discussions/154',
          '- https://github.com/Qedium/lean-init-ide/discussions/155',
        ].join('\n'),
      );

      const errors = verifyOrgControlPlane(tmp);
      expect(errors.some((e) => e.includes('## 二级标题数量不一致（en=2, zh=1）'))).toBe(true);
      expect(errors.some((e) => e.includes('自动同步标记顺序错误'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ignores placeholders inside HTML comments, code fences, and AUTO blocks', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'qedium-org-placeholders-'));
    try {
      mkdirSync(join(tmp, 'profile'), { recursive: true });
      writeFileSync(
        join(tmp, 'profile', 'README.md'),
        [
          '# Qedium',
          '<!-- TODO: internal template comment -->',
          '## Overview',
          '```text',
          'TBD placeholder inside code block',
          '```',
          '<!-- AUTO:START -->',
          '- [Roadmap & Public TODO](https://github.com/Qedium/lean-init-ide/discussions/74)',
          '- https://github.com/Qedium/lean-init-ide/discussions/75',
          '- https://github.com/Qedium/lean-init-ide/discussions/154',
          '- https://github.com/Qedium/lean-init-ide/discussions/155',
          '<!-- AUTO:END -->',
        ].join('\n'),
      );
      writeFileSync(
        join(tmp, 'profile', 'README.zh-CN.md'),
        [
          '# Qedium',
          '## 概览',
          '<!-- AUTO:START -->',
          '- [Roadmap & Public TODO](https://github.com/Qedium/lean-init-ide/discussions/74)',
          '- https://github.com/Qedium/lean-init-ide/discussions/75',
          '- https://github.com/Qedium/lean-init-ide/discussions/154',
          '- https://github.com/Qedium/lean-init-ide/discussions/155',
          '<!-- AUTO:END -->',
        ].join('\n'),
      );

      expect(verifyOrgControlPlane(tmp)).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
