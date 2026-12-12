#!/usr/bin/env node
/**
 * Qedium/.github 组织控制面文档与工作流治理门禁（零外部依赖，Node 24+ 原生运行）：
 * 1. 所有 Markdown 文档非空、无相对路径断链（含图片链接）与空链接目标、无明显残留占位符；
 * 2. 禁止残留旧组织名 `lean-online`；
 * 3. `.github/workflows/*.yml` 均显式声明顶层 `permissions:`；
 * 4. `GOVERNANCE.md` 明确记录定时同步工作流白名单例外；
 * 5. `profile/README.md` 与 `profile/README.zh-CN.md` 的 `##` 二级标题数量一致、均保留合法的
 *    `<!-- AUTO:START -->` / `<!-- AUTO:END -->` 自动同步标记，且 GitHub Discussions / Issues 入口完全对齐；
 * 6. 禁止组织主页与 `SUPPORT.md` 引用已关闭/已迁移的历史 Issue 或 Discussion。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'coverage', 'dist']);
const SELF_FILES = new Set([
  'scripts/verify-docs.ts',
  'scripts/verify-docs.test.ts',
  'scripts/verify-live-refs.ts',
  'scripts/verify-live-refs.test.ts',
]);
const LEGACY_ORG_NAME = 'lean-online';
const AUTO_START = '<!-- AUTO:START -->';
const AUTO_END = '<!-- AUTO:END -->';

const PLACEHOLDER_PATTERNS: readonly { readonly label: string; readonly regex: RegExp }[] = [
  { label: 'TODO:', regex: /\bTODO\s*:/i },
  { label: '[TODO]/[TBD]/[FIXME]', regex: /\[(?:TODO|TBD|FIXME|Insert\b[^\]]*|待补充|待填写)\]/i },
  { label: 'TBD/FIXME/XXX/PLACEHOLDER', regex: /\b(?:TBD|FIXME|XXX|PLACEHOLDER)\b/ },
  { label: 'Lorem ipsum', regex: /\bLorem ipsum\b/i },
  { label: 'example.com', regex: /https?:\/\/example\.com\b/i },
];

const REQUIRED_PROFILE_DISCUSSIONS = [
  'https://github.com/Qedium/lean-init-ide/discussions/74',
  'https://github.com/Qedium/lean-init-ide/discussions/75',
  'https://github.com/Qedium/lean-init-ide/discussions/154',
  'https://github.com/Qedium/lean-init-ide/discussions/155',
] as const;

const REQUIRED_SUPPORT_DISCUSSIONS = [
  'https://github.com/Qedium/lean-init-ide/discussions',
  'https://github.com/Qedium/lean-init-ide/discussions/154',
  'https://github.com/Qedium/lean-init-ide/discussions/155',
] as const;

const FORBIDDEN_CLOSED_REFS = [
  'https://github.com/Qedium/lean-init-ide/issues/76',
  'https://github.com/Qedium/lean-init-ide/issues/77',
  'https://github.com/Qedium/lean-init-ide/issues/96',
  'https://github.com/Qedium/lean-init-ide/issues/97',
  'https://github.com/Qedium/lean4-wasm/issues/7',
  'https://github.com/Qedium/lean-init-ide/discussions/81',
  'https://github.com/Qedium/lean-init-ide/discussions/84',
] as const;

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

const stripAutoBlock = (markdown: string): string => {
  const start = markdown.indexOf(AUTO_START);
  const end = markdown.indexOf(AUTO_END);
  if (start === -1 || end === -1 || end < start) return markdown;
  return `${markdown.slice(0, start)}\n${markdown.slice(end + AUTO_END.length)}`;
};

const stripHtmlComments = (markdown: string): string => {
  let cur = markdown;
  for (;;) {
    const start = cur.indexOf('<!--');
    if (start === -1) break;
    const end = cur.indexOf('-->', start + 4);
    if (end === -1) {
      cur = cur.slice(0, start);
      break;
    }
    cur = cur.slice(0, start) + cur.slice(end + 3);
  }
  return cur;
};

const extractH2Headings = (markdown: string): string[] => {
  const prose = stripCodeFences(markdown);
  return [...prose.matchAll(/^##\s+(.+)$/gm)].map((match) => (match[1] ?? '').trim());
};

const checkAutoMarkers = (file: string, content: string): string[] => {
  const errors: string[] = [];
  const start = content.indexOf(AUTO_START);
  const end = content.indexOf(AUTO_END);
  if (start === -1 || end === -1) {
    errors.push(`${file}: 缺少自动同步标记 ${AUTO_START} / ${AUTO_END}`);
    return errors;
  }
  if (
    content.indexOf(AUTO_START, start + AUTO_START.length) !== -1 ||
    content.indexOf(AUTO_END, end + AUTO_END.length) !== -1
  ) {
    errors.push(`${file}: 存在重复的自动同步标记 ${AUTO_START} / ${AUTO_END}`);
  }
  if (end < start) {
    errors.push(`${file}: 自动同步标记顺序错误（${AUTO_END} 位于 ${AUTO_START} 之前）`);
  }
  return errors;
};

const extractOrgTrackerUrls = (markdown: string): Set<string> => {
  const prose = stripCodeFences(markdown);
  const urls = new Set<string>();
  for (const match of prose.matchAll(
    /https:\/\/github\.com\/Qedium\/[A-Za-z0-9_.-]+\/(?:discussions|issues)(?:\/[A-Za-z0-9_./-]+)?/g,
  )) {
    const url = (match[0] ?? '').replace(/[.,;:!?)]+$/, '');
    if (url) urls.add(url);
  }
  return urls;
};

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

    if (/!?\[[^\]\n]+\]\(\s*\)/.test(prose)) {
      errors.push(`${file}: 存在空链接目标`);
    }

    for (const match of prose.matchAll(/!?\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const raw = (match[1] ?? '').replace(/^<|>$/g, '');
      if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(raw)) continue;
      const target = raw.split('#')[0]?.split('?')[0] ?? '';
      if (!target) continue;
      if (!existsSync(resolve(dirname(abs), target))) {
        errors.push(`${file}: 存在断链 (${raw})`);
      }
    }

    const manualProse = stripHtmlComments(stripAutoBlock(prose));
    for (const { label, regex } of PLACEHOLDER_PATTERNS) {
      if (regex.test(manualProse)) {
        errors.push(`${file}: 存在未清理的占位符 (${label})`);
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

  const profileEnPath = resolve(rootDir, 'profile/README.md');
  const profileZhPath = resolve(rootDir, 'profile/README.zh-CN.md');
  if (existsSync(profileEnPath) && existsSync(profileZhPath)) {
    const enContent = readFileSync(profileEnPath, 'utf8');
    const zhContent = readFileSync(profileZhPath, 'utf8');

    errors.push(...checkAutoMarkers('profile/README.md', enContent));
    errors.push(...checkAutoMarkers('profile/README.zh-CN.md', zhContent));

    const enH2 = extractH2Headings(enContent);
    const zhH2 = extractH2Headings(zhContent);
    if (enH2.length === 0 || zhH2.length === 0 || enH2.length !== zhH2.length) {
      errors.push(
        `profile/README.md 与 profile/README.zh-CN.md 的 ## 二级标题数量不一致（en=${enH2.length}, zh=${zhH2.length}）`,
      );
    }

    const enUrls = extractOrgTrackerUrls(enContent);
    const zhUrls = extractOrgTrackerUrls(zhContent);

    for (const url of enUrls) {
      if (!zhUrls.has(url)) {
        errors.push(`profile/README.zh-CN.md: 缺少英文主页引用的社区链接 ${url}`);
      }
    }
    for (const url of zhUrls) {
      if (!enUrls.has(url)) {
        errors.push(`profile/README.md: 缺少中文主页引用的社区链接 ${url}`);
      }
    }

    for (const required of REQUIRED_PROFILE_DISCUSSIONS) {
      if (!enUrls.has(required)) {
        errors.push(`profile/README.md: 缺少核心社区 Discussion 入口 ${required}`);
      }
      if (!zhUrls.has(required)) {
        errors.push(`profile/README.zh-CN.md: 缺少核心社区 Discussion 入口 ${required}`);
      }
    }

    for (const [label, content] of [
      ['profile/README.md', enContent],
      ['profile/README.zh-CN.md', zhContent],
    ] as const) {
      for (const forbidden of FORBIDDEN_CLOSED_REFS) {
        if (content.includes(forbidden)) {
          errors.push(`${label}: 仍引用已关闭或已迁移的历史工单/讨论 ${forbidden}`);
        }
      }
    }
  }

  const supportPath = resolve(rootDir, 'SUPPORT.md');
  if (existsSync(supportPath)) {
    const supportContent = readFileSync(supportPath, 'utf8');
    const supportUrls = extractOrgTrackerUrls(supportContent);
    for (const required of REQUIRED_SUPPORT_DISCUSSIONS) {
      if (!supportUrls.has(required)) {
        errors.push(`SUPPORT.md: 缺少社区 Discussion 分流入口 ${required}`);
      }
    }
    for (const forbidden of FORBIDDEN_CLOSED_REFS) {
      if (supportContent.includes(forbidden)) {
        errors.push(`SUPPORT.md: 仍引用已关闭或已迁移的历史工单/讨论 ${forbidden}`);
      }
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
