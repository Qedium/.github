#!/usr/bin/env node
/**
 * GitHub Actions 运行时与版本锁定门禁（零外部依赖，Node 24+ 原生运行）：
 * 1. 所有外部 `uses:` 必须锁定到 40 位完整 commit SHA（拒绝 `@v4`、`@main` 等可变引用）；
 * 2. 拒绝已废弃 Node.js 20 时代的官方 `actions/*` 主版本（通过行尾版本注释 `# vN` 校验）。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const SHA40_RE = /^[0-9a-f]{40}$/i;
const USES_RE = /^\s*(?:-\s*)?uses:\s*['"]?([^\s'"#]+)['"]?(?:\s*#\s*(.*))?$/;

/** 官方 actions/* 要求达到原生 Node 24 支持的最低主版本号 */
export const MIN_NODE24_MAJOR: Readonly<Record<string, number>> = Object.freeze({
  'actions/checkout': 6,
  'actions/setup-node': 6,
  'actions/cache': 5,
  'actions/upload-artifact': 6,
  'actions/download-artifact': 7,
  'actions/github-script': 8,
  'actions/setup-python': 6,
  'actions/attest-build-provenance': 4,
});

function collectYamlFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectYamlFiles(full, out);
    } else if (/\.ya?ml$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * 审计单个 YAML 文本中的 `uses:` 引用。
 */
export function auditWorkflowContent(content: string, fileLabel: string): string[] {
  const errors: string[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? '';
    if (/^\s*#/.test(raw)) continue;
    const match = USES_RE.exec(raw);
    if (!match) continue;

    const target = match[1] ?? '';
    const comment = (match[2] ?? '').trim();

    // 跳过本地复用工作流/组合 Action（./.github/...）与容器镜像（docker://...）
    if (target.startsWith('./') || target.startsWith('docker://')) continue;

    const atIndex = target.lastIndexOf('@');
    if (atIndex <= 0) {
      errors.push(`${fileLabel}:${i + 1} 缺少版本引用：${target}`);
      continue;
    }

    const actionPath = target.slice(0, atIndex);
    const ref = target.slice(atIndex + 1);
    const repoKey = actionPath.split('/').slice(0, 2).join('/');
    const minMajor = MIN_NODE24_MAJOR[repoKey];

    if (!SHA40_RE.test(ref)) {
      const tagMajorMatch = /^v(\d+)(?:\.|$)/i.exec(ref);
      const node20Hint =
        minMajor !== undefined && tagMajorMatch && Number(tagMajorMatch[1]) < minMajor
          ? `（且 ${ref} 属于已废弃的 Node 20 版本，最低需 v${minMajor}+）`
          : '';
      errors.push(
        `${fileLabel}:${i + 1} 必须锁定 40 位完整 commit SHA，禁止可变引用 ${target}${node20Hint}`,
      );
      continue;
    }

    if (minMajor !== undefined && comment) {
      const commentMajor = /\bv(\d+)(?:\.|\b)/i.exec(comment);
      if (commentMajor && Number(commentMajor[1]) < minMajor) {
        errors.push(
          `${fileLabel}:${i + 1} 标注版本 v${commentMajor[1]} 低于 Node 24 最低要求（${repoKey} 需 >= v${minMajor}）`,
        );
      }
    }
  }

  return errors;
}

export interface AuditResult {
  readonly filesCount: number;
  readonly errors: readonly string[];
}

export function auditGithubDir(rootDir: string): AuditResult {
  const githubDir = join(rootDir, '.github');
  const files = [
    ...collectYamlFiles(join(githubDir, 'workflows')),
    ...collectYamlFiles(join(githubDir, 'actions')),
  ];
  const errors: string[] = [];
  for (const file of files) {
    const rel = relative(rootDir, file).replace(/\\/g, '/');
    const content = readFileSync(file, 'utf8');
    errors.push(...auditWorkflowContent(content, rel));
  }
  return { filesCount: files.length, errors };
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  const rootDir = process.cwd();
  const { filesCount, errors } = auditGithubDir(rootDir);
  if (errors.length > 0) {
    console.error('[Actions Runtime Gate Blocked] 发现不合规的 GitHub Actions 引用：');
    for (const err of errors) console.error(`  - ${err}`);
    console.error(
      '请升级至原生 Node 24 版本并锁定 40 位完整 commit SHA（例如 actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7）。',
    );
    process.exit(1);
  }
  console.log(
    `Actions Runtime Gate: 通过（共检查 ${filesCount} 个工作流/Action 文件，全部为全 SHA 锁定且符合 Node 24 要求）。`,
  );
}
