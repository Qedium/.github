#!/usr/bin/env node
/**
 * Generic CI anti-tamper gate (Anti-Tamper Gate):
 * Prevents automated agents or accidental PR edits from loosening protected workflows,
 * lint/coverage configs, verification scripts, or governance gates.
 *
 * Any pull_request modifying a protected path is blocked unless:
 *   - a maintainer adds the `allow-gate-edit` label, or
 *   - the PR matches an explicitly configured bot exemption.
 *
 * Supports configuring protected paths via `--protected-paths` (comma-separated paths
 * or prefixes ending with `/`) and/or `--config` / `--protected-paths-file` (JSON or
 * newline-delimited list with `#` comments).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { isAgentBotAuthor, isMaintenanceBotAuthor, parseAuthorList } from './check-pr-body.ts';

export const GATE_OVERRIDE_LABEL = 'allow-gate-edit';

export const HARD_LOCKED_PREFIXES: readonly string[] = Object.freeze([
  '.github/workflows/',
  '.github/actions/',
]);

export const TRUSTED_HUMAN_ASSOCIATIONS: ReadonlySet<string> = new Set([
  'OWNER',
  'MEMBER',
  'COLLABORATOR',
]);

export const DEFAULT_PROTECTED_PREFIXES: readonly string[] = Object.freeze([
  ...HARD_LOCKED_PREFIXES,
]);

export const DEFAULT_PROTECTED_EXACT: readonly string[] = Object.freeze([
  'AGENTS.md',
  'eslint.config.js',
  'eslint.config.mjs',
  'vitest.config.ts',
  'tsconfig.json',
]);

export interface BotExemption {
  readonly author: string;
  readonly branch?: string;
  readonly branchPrefix?: string;
  readonly paths: readonly string[];
  readonly reason?: string;
}

export interface AntiTamperConfig {
  readonly exact: ReadonlySet<string>;
  readonly prefixes: readonly string[];
  readonly regexes: readonly RegExp[];
  readonly botExemptions: readonly BotExemption[];
}

export interface AntiTamperVerdict {
  readonly ok: boolean;
  readonly bypassed: boolean;
  readonly bypassReason?: string;
  readonly protectedHits: readonly string[];
  readonly reason?: string;
}

export interface AntiTamperCliArgs {
  readonly base: string;
  readonly repo: string;
  readonly pathsFile: string;
  readonly protectedPaths: string;
  readonly configFile: string;
  readonly eventName: string;
  readonly labelsJson: string;
  readonly author: string;
  readonly authorAssociation: string;
  readonly agentBots: string;
  readonly headRef: string;
}

export const normalizeRepoPath = (rawPath: string): string =>
  String(rawPath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');

/**
 * Parse comma-separated or newline-delimited protected path entries.
 * Entries ending with `/` are treated as directory prefixes; others are exact paths.
 */
export function parseProtectedPathEntries(entries: readonly string[]): {
  readonly exact: string[];
  readonly prefixes: string[];
} {
  const exact: string[] = [];
  const prefixes: string[] = [];
  for (const raw of entries) {
    const normalized = normalizeRepoPath(raw);
    if (!normalized || normalized.startsWith('#')) continue;
    if (normalized.endsWith('/')) {
      prefixes.push(normalized);
    } else {
      exact.push(normalized);
    }
  }
  return { exact, prefixes };
}

interface RawJsonConfig {
  readonly exact?: readonly string[];
  readonly prefixes?: readonly string[];
  readonly regexes?: readonly string[];
  readonly botExemptions?: readonly BotExemption[];
}

/**
 * Build an `AntiTamperConfig` from defaults, an optional config file (JSON or plain text),
 * and an optional comma-separated `--protected-paths` override list.
 */
export function loadAntiTamperConfig(options: {
  readonly protectedPaths?: string;
  readonly configFile?: string;
}): AntiTamperConfig {
  const exactSet = new Set<string>(DEFAULT_PROTECTED_EXACT.map(normalizeRepoPath));
  const prefixSet = new Set<string>(DEFAULT_PROTECTED_PREFIXES.map(normalizeRepoPath));
  const regexes: RegExp[] = [];
  const botExemptions: BotExemption[] = [];

  if (options.configFile) {
    const raw = readFileSync(options.configFile, 'utf8').trim();
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as RawJsonConfig;
      for (const entry of parsed.exact ?? []) {
        const norm = normalizeRepoPath(entry);
        if (norm) exactSet.add(norm);
      }
      for (const entry of parsed.prefixes ?? []) {
        const norm = normalizeRepoPath(entry);
        if (norm) prefixSet.add(norm.endsWith('/') ? norm : `${norm}/`);
      }
      for (const pattern of parsed.regexes ?? []) {
        regexes.push(new RegExp(pattern));
      }
      for (const exemption of parsed.botExemptions ?? []) {
        const branch = exemption.branch?.trim();
        const branchPrefix = exemption.branchPrefix?.trim();
        if (!branch && !branchPrefix) {
          // Fail closed: require an explicit branch or branchPrefix on every bot exemption.
          continue;
        }
        botExemptions.push({
          author: exemption.author.trim().toLowerCase(),
          ...(branch ? { branch } : {}),
          ...(branchPrefix ? { branchPrefix } : {}),
          paths: exemption.paths.map(normalizeRepoPath).filter(Boolean),
          ...(exemption.reason ? { reason: exemption.reason } : {}),
        });
      }
    } else {
      const lines = raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));
      const parsed = parseProtectedPathEntries(lines);
      for (const item of parsed.exact) exactSet.add(item);
      for (const item of parsed.prefixes) prefixSet.add(item);
    }
  }

  if (options.protectedPaths) {
    const parts = options.protectedPaths
      .split(/[,\r\n]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    const parsed = parseProtectedPathEntries(parts);
    for (const item of parsed.exact) exactSet.add(item);
    for (const item of parsed.prefixes) prefixSet.add(item);
  }

  return {
    exact: exactSet,
    prefixes: [...prefixSet].sort(),
    regexes,
    botExemptions,
  };
}

export function createDefaultConfig(): AntiTamperConfig {
  return loadAntiTamperConfig({});
}

export function isProtectedGatePath(
  rawPath: string,
  config: AntiTamperConfig = createDefaultConfig(),
): boolean {
  const path = normalizeRepoPath(rawPath);
  if (!path) return false;
  // Explicit exact entries take precedence over the *.test.* exemption.
  if (config.exact.has(path)) return true;
  // Ordinary unit test files are allowed so contributors can add tests freely.
  if (/\.test\.[cm]?[jt]sx?$/i.test(path)) return false;
  if (config.prefixes.some((prefix) => path.startsWith(prefix))) return true;
  return config.regexes.some((re) => re.test(path));
}

export function isHardLockedPath(rawPath: string): boolean {
  const path = normalizeRepoPath(rawPath);
  if (!path) return false;
  return HARD_LOCKED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export function evaluateAntiTamper(options: {
  readonly changedPaths: readonly string[];
  readonly labels?: readonly string[];
  readonly eventName?: string;
  readonly author?: string;
  readonly authorAssociation?: string;
  readonly extraAgentBots?: readonly string[];
  readonly headRef?: string;
  readonly config?: AntiTamperConfig;
}): AntiTamperVerdict {
  const config = options.config ?? createDefaultConfig();
  const eventName = options.eventName ?? 'pull_request';
  const normalizedPaths = [
    ...new Set(options.changedPaths.map(normalizeRepoPath).filter(Boolean)),
  ].sort();
  const protectedHits = normalizedPaths.filter((file) => isProtectedGatePath(file, config));

  if (eventName !== 'pull_request' || protectedHits.length === 0) {
    return { ok: true, bypassed: false, protectedHits };
  }

  const labelSet = new Set((options.labels ?? []).map((item) => item.trim().toLowerCase()));
  if (labelSet.has(GATE_OVERRIDE_LABEL)) {
    return {
      ok: true,
      bypassed: true,
      bypassReason: GATE_OVERRIDE_LABEL,
      protectedHits,
    };
  }

  const normalizedAuthor = (options.author ?? '').trim().toLowerCase();
  const normalizedAssociation = (options.authorAssociation ?? '').trim().toUpperCase();
  const normalizedHeadRef = (options.headRef ?? '').trim();
  const isTrustedHuman =
    normalizedAuthor.length > 0 &&
    !isMaintenanceBotAuthor(normalizedAuthor) &&
    !isAgentBotAuthor(normalizedAuthor, options.extraAgentBots) &&
    TRUSTED_HUMAN_ASSOCIATIONS.has(normalizedAssociation);

  if (isTrustedHuman && protectedHits.every((file) => !isHardLockedPath(file))) {
    return {
      ok: true,
      bypassed: true,
      bypassReason: `trusted-human-non-workflow:${normalizedAssociation.toLowerCase()}`,
      protectedHits,
    };
  }

  for (const exemption of config.botExemptions) {
    const exactBranch = exemption.branch?.trim() ?? '';
    const branchPrefix = exemption.branchPrefix?.trim() ?? '';
    const branchMatched =
      (exactBranch.length > 0 && normalizedHeadRef === exactBranch) ||
      (branchPrefix.length > 0 && normalizedHeadRef.startsWith(branchPrefix));
    const allowedPaths = new Set(exemption.paths.map(normalizeRepoPath));
    if (
      normalizedAuthor === exemption.author.trim().toLowerCase() &&
      branchMatched &&
      protectedHits.every((file) => allowedPaths.has(file))
    ) {
      return {
        ok: true,
        bypassed: true,
        bypassReason: exemption.reason ?? `bot-exemption:${exemption.author}`,
        protectedHits,
      };
    }
  }

  const fileList = protectedHits.map((file) => `  - ${file}`).join('\n');
  const reason = [
    `[Anti-Tamper Review Required] This PR modifies protected CI/governance files that require maintainer approval (\`${GATE_OVERRIDE_LABEL}\` label):`,
    fileList,
    '',
    'Welcome! External contributors do not have permission to add repository labels themselves — here is what to do:',
    `1. If you intentionally updated CI/gate rules, no extra action is needed: a maintainer will review your changes and add the \`${GATE_OVERRIDE_LABEL}\` label so CI can proceed.`,
    '2. If this is a regular feature, bugfix, docs, or test PR (ordinary source, docs, and `*.test.*` files are never blocked) and a protected file was touched by mistake, please restore it with `git checkout origin/main -- <files>` and fix the underlying code/test directly.',
    '',
    `[防篡改门禁提示] 受保护的 CI/门禁文件需由仓库维护者审阅并添加 \`${GATE_OVERRIDE_LABEL}\` 标签后放行（普通业务代码、文档与 \`*.test.*\` 单测不会被拦截）：`,
    `1. 若你是有意改进 CI/门禁规则的外部贡献者，请等待维护者审阅并代为打上 \`${GATE_OVERRIDE_LABEL}\` 标签即可；`,
    '2. 若你是普通功能/修复 PR（或自动化 Agent）误改了门禁文件，请用 `git checkout origin/main -- <上述文件>` 还原并回到业务代码本身修复问题。',
  ].join('\n');

  return { ok: false, bypassed: false, protectedHits, reason };
}

export function parseLabels(rawJson: string): string[] {
  const trimmed = rawJson.trim();
  if (!trimmed) return [];
  const parsed: unknown = JSON.parse(trimmed);
  if (!Array.isArray(parsed)) {
    throw new Error('--labels-json / PR_LABELS_JSON must be a JSON array');
  }
  return parsed.map((item) => {
    if (typeof item === 'string') return item;
    if (item && typeof item === 'object' && 'name' in item) {
      return String((item as { readonly name?: unknown }).name ?? '');
    }
    return '';
  });
}

export function collectChangedPaths(options: {
  readonly base?: string;
  readonly repo?: string;
  readonly pathsFile?: string;
  readonly head?: string;
}): string[] {
  if (options.pathsFile) {
    return readFileSync(options.pathsFile, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  if (!options.base) {
    throw new Error('check-anti-tamper: must provide --base <sha> or --paths-file <file>');
  }
  const head = options.head ?? 'HEAD';
  const cwd = options.repo || process.cwd();
  const execOpts = {
    encoding: 'utf8' as const,
    maxBuffer: 16 * 1024 * 1024,
    cwd,
  };
  let stdout: string;
  try {
    stdout = execFileSync('git', ['diff', '--name-only', `${options.base}...${head}`], execOpts);
  } catch {
    stdout = execFileSync('git', ['diff', '--name-only', `${options.base}..${head}`], execOpts);
  }
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function parseCliArgs(argv: readonly string[]): AntiTamperCliArgs {
  let base = '';
  let repo = process.cwd();
  let pathsFile = '';
  let protectedPaths = '';
  let configFile = '';
  let eventName = process.env.GITHUB_EVENT_NAME ?? 'pull_request';
  let labelsJson = process.env.PR_LABELS_JSON ?? '[]';
  let author = process.env.PR_AUTHOR ?? '';
  let authorAssociation = process.env.PR_AUTHOR_ASSOCIATION ?? '';
  let agentBots = process.env.PR_AGENT_BOTS ?? '';
  let headRef = process.env.PR_HEAD_REF ?? process.env.GITHUB_HEAD_REF ?? '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base' && argv[i + 1]) base = argv[++i] ?? '';
    else if (arg === '--repo' && argv[i + 1]) repo = resolve(argv[++i] ?? '.');
    else if (arg === '--paths-file' && argv[i + 1]) pathsFile = argv[++i] ?? '';
    else if (arg === '--protected-paths' && argv[i + 1]) protectedPaths = argv[++i] ?? '';
    else if ((arg === '--config' || arg === '--protected-paths-file') && argv[i + 1]) {
      configFile = argv[++i] ?? '';
    } else if (arg === '--event' && argv[i + 1]) eventName = argv[++i] ?? '';
    else if (arg === '--labels-json' && argv[i + 1]) labelsJson = argv[++i] ?? '[]';
    else if (arg === '--author' && argv[i + 1]) author = argv[++i] ?? '';
    else if (arg === '--author-association' && argv[i + 1]) {
      authorAssociation = argv[++i] ?? '';
    } else if (arg === '--agent-bots' && argv[i + 1]) agentBots = argv[++i] ?? '';
    else if (arg === '--head-ref' && argv[i + 1]) headRef = argv[++i] ?? '';
  }

  return {
    base,
    repo,
    pathsFile,
    protectedPaths,
    configFile,
    eventName,
    labelsJson,
    author,
    authorAssociation,
    agentBots,
    headRef,
  };
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  const args = parseCliArgs(process.argv.slice(2));
  const config = loadAntiTamperConfig({
    protectedPaths: args.protectedPaths,
    configFile: args.configFile,
  });
  const changedPaths = collectChangedPaths({
    base: args.base,
    repo: args.repo,
    pathsFile: args.pathsFile,
  });
  const labels = parseLabels(args.labelsJson);
  const verdict = evaluateAntiTamper({
    changedPaths,
    labels,
    eventName: args.eventName,
    author: args.author,
    authorAssociation: args.authorAssociation,
    extraAgentBots: parseAuthorList(args.agentBots),
    headRef: args.headRef,
    config,
  });

  if (!verdict.ok) {
    process.stderr.write(`${verdict.reason}\n`);
    process.exit(1);
  }

  if (verdict.bypassed) {
    process.stdout.write(
      `Anti-Tamper Gate: bypassed via \`${verdict.bypassReason}\` (${verdict.protectedHits.length} protected file(s)).\n`,
    );
  } else {
    process.stdout.write(
      `Anti-Tamper Gate: passed (${changedPaths.length} changed file(s) checked, no protected gate touched).\n`,
    );
  }
}
