#!/usr/bin/env node
/**
 * Qedium/.github 组织控制面文档与工作流治理门禁（零外部依赖，Node 24+ 原生运行）：
 * 1. 所有 Markdown 文档非空且不含断链；
 * 2. 禁止残留旧组织名 `lean-online`；
 * 3. `.github/workflows/*.yml` 均显式声明顶层 `permissions:`；
 * 4. `GOVERNANCE.md` 明确记录定时同步工作流白名单例外。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'coverage', 'dist']);
const SELF_FILES = new Set(['scripts/verify-docs.ts', 'scripts/verify-docs.test.ts']);
const LEGACY_ORG_NAME = 'lean-online';

const rel = (rootDir: string, abs: string): string => relative(rootDir, abs).split('\\').join('/');

const walk = (dir: string, predicate: (name: string) => boolean, out: string[] = []): string[] => {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const abs = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(abs, predicate, out);
    } else if (predicate(entry.name)) {
      out.push(abs);
    }
  }
  return out;
};

const stripCodeFences = (markdown: string): string => markdown.replace(/```[\s\S]*?```/g, '');

export function verifyOrgControlPlane(rootDir: string): string[] {
  const errors: string[] = [];

  const mdFiles = walk(rootDir, (name) => name.endsWith('.md')).sort();
  for (const abs of mdFiles) {
    const file = rel(rootDir, abs);
    const content = readFileSync(abs, 'utf8');
    if (content.trim() === '') {
      errors.push(`${file}: 文档为空`);
      continue;
    }
    const prose = stripCodeFences(content);
    for (const match of prose.matchAll(/(?<!!)\[[^\]\n]+\]\(([^)\s]+)\)/g)) {
      const raw = match[1] ?? '';
      if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(raw)) continue;
      const target = raw.split('#')[0]?.split('?')[0] ?? '';
      if (!target) continue;
      if (!existsSync(resolve(dirname(abs), target))) {
        errors.push(`${file}: 存在断链 (${raw})`);
      }
    }
  }

  const textFiles = walk(rootDir, (name) => /\.(?:md|ya?ml|json|ts|mjs|js|jsonc)$/i.test(name))
    .map((abs) => rel(rootDir, abs))
    .filter((file) => !SELF_FILES.has(file))
    .sort();
  for (const file of textFiles) {
    const content = readFileSync(resolve(rootDir, file), 'utf8');
    if (content.includes(LEGACY_ORG_NAME)) {
      errors.push(`${file}: 仍包含旧组织名 \`${LEGACY_ORG_NAME}\``);
    }
  }

  const wfDir = resolve(rootDir, '.github/workflows');
  const workflows = walk(wfDir, (name) => /\.ya?ml$/i.test(name)).sort();
  for (const abs of workflows) {
    const file = rel(rootDir, abs);
    const content = readFileSync(abs, 'utf8');
    if (!/^permissions:/m.test(content)) {
      errors.push(`${file}: 缺少顶层显式 permissions 声明`);
    }
  }

  const governancePath = resolve(rootDir, 'GOVERNANCE.md');
  if (existsSync(governancePath)) {
    const governance = readFileSync(governancePath, 'utf8');
    if (!governance.includes('org-sync.yml') || !governance.includes('sponsors.yml')) {
      errors.push('GOVERNANCE.md: 未说明 org-sync.yml / sponsors.yml 定时同步白名单例外');
    }
  }

  return errors;
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const errors = verifyOrgControlPlane(rootDir);
  if (errors.length > 0) {
    console.error(`verify-docs: 发现 ${errors.length} 处问题`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log('verify-docs: Qedium/.github 文档与工作流治理校验通过');
}
