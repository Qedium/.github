#!/usr/bin/env node
/**
 * Universal GitHub Actions runtime, supply-chain hygiene, and SHA pinning gate:
 * 1. All external `uses:` references must be pinned to a full 40-char (SHA-1) or 64-char (SHA-256)
 *    commit SHA (mutable tags such as `@v4` or `@main` are rejected).
 * 2. Deprecated Node 20 major versions of official `actions/*` are rejected via trailing `# vN`
 *    version comments.
 * 3. Workflow supply-chain hygiene (after stripping comments): top-level `permissions:`,
 *    `timeout-minutes:` on workflows with `runs-on:`, forbidding `pull_request_target`, and
 *    requiring explicit `persist-credentials: false` on every `actions/checkout@` step.
 * 4. Optional upstream tag cross-check via `git ls-remote --tags` (degrades to warning when
 *    offline; disable via `--skip-pin-check` or `SKIP_PIN_CHECK=1`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const SHA_REF_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const USES_RE = /^\s*(?:-\s*)?uses:\s*['"]?([^\s'"#]+)['"]?(?:\s*#\s*(.*))?$/;
const TAG_COMMENT_RE = /^(v[0-9][0-9A-Za-z.\-_]*)\b/;
const TOP_LEVEL_PERMISSIONS_RE = /^permissions:[ \t]*(?:\S|$)/m;
const RUNS_ON_RE = /^[ \t]*runs-on:[ \t]*\S/m;
const TIMEOUT_MINUTES_RE = /^[ \t]*timeout-minutes:[ \t]*\d+/m;
const PULL_REQUEST_TARGET_RE =
  /(?:^|\n)[ \t]*(?:on:[ \t]*\[[^\]]*\b|on:[ \t]*|-[ \t]*)?pull_request_target[ \t]*(?::|,|\]|\r?$)/m;
const CHECKOUT_ACTION_RE = /(?:^|\/)checkout@/;
const PERSIST_CRED_FALSE_RE = /persist-credentials:[ \t]*false/;

/** Minimum major version with native Node 24+ runtime support for official actions. */
export const MIN_NODE24_MAJOR: Readonly<Record<string, number>> = Object.freeze({
  'actions/checkout': 6,
  'actions/setup-node': 6,
  'actions/cache': 5,
  'actions/upload-artifact': 6,
  'actions/download-artifact': 7,
  'actions/github-script': 8,
  'actions/setup-python': 6,
});

export interface PinTask {
  readonly file: string;
  readonly line: number;
  readonly repo: string;
  readonly pin: string;
  readonly tag: string;
}

export type UpstreamTagsResult =
  | {
      readonly ok: true;
      readonly byTag: ReadonlyMap<string, string>;
      readonly tagOfSha: ReadonlyMap<string, string>;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export type FetchTagsFn = (repo: string) => UpstreamTagsResult;

export interface PinVerificationResult {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

export interface GithubDirAuditResult {
  readonly filesCount: number;
  readonly pinsChecked: number;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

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

function stripYamlComments(content: string): string {
  return content.replace(/^[ \t]*#.*/gm, '');
}

function extractStepBlock(lines: readonly string[], startIndex: number): string {
  const startLine = lines[startIndex] ?? '';
  const keyCol = startLine.indexOf('uses:');
  const block: string[] = [];
  for (let j = startIndex + 1; j < lines.length; j += 1) {
    const line = lines[j] ?? '';
    if (!line.trim()) continue;
    const indent = line.search(/\S/);
    if (indent < keyCol) break;
    block.push(line);
  }
  return block.join('\n');
}

function majorOf(tag: string): string {
  return (tag.match(/^v\d+/i)?.[0] ?? tag).toLowerCase();
}

export function fetchUpstreamTags(repo: string): UpstreamTagsResult {
  try {
    const out = execFileSync('git', ['ls-remote', '--tags', `https://github.com/${repo}`], {
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const byTag = new Map<string, string>();
    const tagOfSha = new Map<string, string>();
    for (const line of out.split('\n')) {
      const [sha, refName] = line.split('\t');
      if (!sha || !refName || !SHA_REF_RE.test(sha)) continue;
      const m = refName.match(/^refs\/tags\/(.+?)(\^\{\})?$/);
      if (!m || !m[1]) continue;
      const tag = m[1];
      if (m[2] || !byTag.has(tag)) {
        byTag.set(tag, sha);
        if (!tagOfSha.has(sha)) tagOfSha.set(sha, tag);
      }
    }
    return { ok: true, byTag, tagOfSha };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg.split('\n')[0] ?? 'unknown error' };
  }
}

/**
 * Audit `uses:` references in a single workflow or composite action YAML string.
 */
export function auditWorkflowContent(content: string, fileLabel: string): string[] {
  const errors: string[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? '';
    if (/^\s*#/.test(raw)) continue;
    const match = USES_RE.exec(raw);
    if (!match || !match[1]) continue;

    const target = match[1];
    const comment = (match[2] ?? '').trim();

    if (target.startsWith('./') || target.startsWith('docker://')) continue;

    const atIndex = target.lastIndexOf('@');
    if (atIndex <= 0) {
      errors.push(`${fileLabel}:${i + 1} missing ref on ${target}`);
      continue;
    }

    const actionPath = target.slice(0, atIndex);
    const ref = target.slice(atIndex + 1);
    const repoKey = actionPath.split('/').slice(0, 2).join('/').toLowerCase();
    const minMajor = MIN_NODE24_MAJOR[repoKey];

    if (!SHA_REF_RE.test(ref)) {
      const tagMajorMatch = /^v(\d+)(?:\.|$)/i.exec(ref);
      const node20Hint =
        minMajor !== undefined && tagMajorMatch && Number(tagMajorMatch[1]) < minMajor
          ? ` (deprecated Node 20 major; minimum required is v${minMajor}+)`
          : '';
      errors.push(
        `${fileLabel}:${i + 1} must pin full 40-char SHA-1 or 64-char SHA-256; mutable ref forbidden: ${target}${node20Hint}`,
      );
      continue;
    }

    if (minMajor !== undefined && comment) {
      const commentMajor = /\bv(\d+)(?:\.|\b)/i.exec(comment);
      if (commentMajor && Number(commentMajor[1]) < minMajor) {
        errors.push(
          `${fileLabel}:${i + 1} annotated version v${commentMajor[1]} is below Node 24 minimum (${repoKey} requires >= v${minMajor})`,
        );
      }
    }
  }

  return errors;
}

/**
 * Audit supply-chain hygiene baseline for a workflow YAML file under `.github/workflows/`.
 */
export function auditWorkflowHygiene(content: string, fileLabel: string): string[] {
  const errors: string[] = [];
  const stripped = stripYamlComments(content);

  if (!TOP_LEVEL_PERMISSIONS_RE.test(stripped)) {
    errors.push(`${fileLabel}: missing top-level permissions: least-privilege declaration`);
  }
  if (RUNS_ON_RE.test(stripped) && !TIMEOUT_MINUTES_RE.test(stripped)) {
    errors.push(`${fileLabel}: workflow with runs-on: must declare timeout-minutes:`);
  }
  if (PULL_REQUEST_TARGET_RE.test(stripped)) {
    errors.push(`${fileLabel}: pull_request_target is forbidden (high-risk supply-chain trigger)`);
  }

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? '';
    if (/^\s*#/.test(raw)) continue;
    const match = USES_RE.exec(raw);
    if (!match || !match[1]) continue;
    const target = match[1];
    if (!CHECKOUT_ACTION_RE.test(target)) continue;
    const stepBody = extractStepBlock(lines, i);
    if (!PERSIST_CRED_FALSE_RE.test(stepBody)) {
      errors.push(
        `${fileLabel}:${i + 1} ${target} step must explicitly set persist-credentials: false`,
      );
    }
  }

  return errors;
}

/**
 * Extract pinned SHA entries with trailing `# v...` comments for upstream tag verification.
 */
export function extractPinTasks(content: string, fileLabel: string): PinTask[] {
  const tasks: PinTask[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? '';
    if (/^\s*#/.test(raw)) continue;
    const match = USES_RE.exec(raw);
    if (!match || !match[1]) continue;
    const target = match[1];
    const comment = (match[2] ?? '').trim();
    if (target.startsWith('./') || target.startsWith('docker://')) continue;
    const atIndex = target.lastIndexOf('@');
    if (atIndex <= 0) continue;
    const actionPath = target.slice(0, atIndex);
    const pin = target.slice(atIndex + 1);
    if (!SHA_REF_RE.test(pin)) continue;
    const tagMatch = TAG_COMMENT_RE.exec(comment);
    if (!tagMatch || !tagMatch[1]) continue;
    const parts = actionPath.split('/');
    if (parts.length < 2 || !parts[0] || !parts[1]) continue;
    tasks.push({
      file: fileLabel,
      line: i + 1,
      repo: `${parts[0]}/${parts[1]}`,
      pin,
      tag: tagMatch[1],
    });
  }
  return tasks;
}

/**
 * Verify that each pinned SHA matches a published upstream tag with the same major version.
 */
export function verifyPinnedActionTags(
  tasks: readonly PinTask[],
  options: { readonly fetchTags?: FetchTagsFn } = {},
): PinVerificationResult {
  const fetchTags = options.fetchTags ?? fetchUpstreamTags;
  const errors: string[] = [];
  const warnings: string[] = [];
  const cache = new Map<string, UpstreamTagsResult>();

  for (const task of tasks) {
    let info = cache.get(task.repo);
    if (!info) {
      info = fetchTags(task.repo);
      cache.set(task.repo, info);
    }
    if (!info.ok) {
      warnings.push(
        `${task.file}:${task.line} unable to verify upstream tag for ${task.repo} (${info.error}); skipped`,
      );
      continue;
    }

    const exact = info.byTag.get(task.tag);
    if (exact) {
      if (exact === task.pin) continue;
      const actual = info.tagOfSha.get(task.pin);
      if (!actual) {
        errors.push(
          `${task.file}:${task.line} ${task.repo}@${task.pin.slice(0, 12)}... is not any published tag commit on ${task.repo} (comment says ${task.tag})`,
        );
      } else if (majorOf(actual) === majorOf(task.tag)) {
        warnings.push(
          `${task.file}:${task.line} ${task.repo} pin resolves to ${actual}, while comment only specifies ${task.tag}`,
        );
      } else {
        errors.push(
          `${task.file}:${task.line} ${task.repo} pin resolves to ${actual}, mismatching comment major ${task.tag}`,
        );
      }
      continue;
    }

    const actual = info.tagOfSha.get(task.pin);
    if (actual) {
      errors.push(
        `${task.file}:${task.line} ${task.repo} has no tag ${task.tag}; pin resolves to ${actual}`,
      );
    } else {
      warnings.push(
        `${task.file}:${task.line} tag ${task.tag} not found on ${task.repo}, and pin ${task.pin.slice(0, 12)}... origin could not be confirmed`,
      );
    }
  }

  return { errors, warnings };
}

export function auditGithubDir(
  rootDir: string,
  options: {
    readonly skipPinCheck?: boolean;
    readonly fetchTags?: FetchTagsFn;
  } = {},
): GithubDirAuditResult {
  const skipPinCheck = options.skipPinCheck ?? process.env.SKIP_PIN_CHECK === '1';
  const fetchTags = options.fetchTags ?? fetchUpstreamTags;

  const githubDir = join(rootDir, '.github');
  const workflowFiles = collectYamlFiles(join(githubDir, 'workflows'));
  const actionFiles = collectYamlFiles(join(githubDir, 'actions'));
  const files = [...workflowFiles, ...actionFiles];
  const workflowSet = new Set(workflowFiles);
  const errors: string[] = [];
  const warnings: string[] = [];
  const pinTasks: PinTask[] = [];

  for (const file of files) {
    const rel = relative(rootDir, file).replace(/\\/g, '/');
    const content = readFileSync(file, 'utf8');
    errors.push(...auditWorkflowContent(content, rel));
    if (workflowSet.has(file)) {
      errors.push(...auditWorkflowHygiene(content, rel));
    }
    if (!skipPinCheck) {
      pinTasks.push(...extractPinTasks(content, rel));
    }
  }

  if (!skipPinCheck && pinTasks.length > 0) {
    const pinResult = verifyPinnedActionTags(pinTasks, { fetchTags });
    errors.push(...pinResult.errors);
    warnings.push(...pinResult.warnings);
  }

  return { filesCount: files.length, pinsChecked: pinTasks.length, errors, warnings };
}

function parseCliArgs(argv: readonly string[]): {
  readonly rootDir: string;
  readonly skipPinCheck: boolean;
} {
  let rootDir = process.cwd();
  let skipPinCheck = process.env.SKIP_PIN_CHECK === '1';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root' && argv[i + 1]) {
      rootDir = resolve(argv[++i] ?? '.');
    } else if (arg === '--skip-pin-check') {
      skipPinCheck = true;
    }
  }

  return { rootDir, skipPinCheck };
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  const { rootDir, skipPinCheck } = parseCliArgs(process.argv.slice(2));
  const { filesCount, pinsChecked, errors, warnings } = auditGithubDir(rootDir, { skipPinCheck });
  if (warnings.length > 0) {
    console.warn('[Actions Runtime Gate Warnings]');
    for (const warn of warnings) console.warn(`  ~ ${warn}`);
  }
  if (errors.length > 0) {
    console.error(
      '[Actions Runtime Gate Blocked] Non-compliant GitHub Actions references or hygiene issues found:',
    );
    for (const err of errors) console.error(`  - ${err}`);
    console.error(
      'Upgrade to Node 24+ action majors, pin full 40-char SHA-1 or 64-char SHA-256 commit SHAs, and satisfy least-privilege permissions and persist-credentials: false.',
    );
    process.exit(1);
  }
  console.log(
    `Actions Runtime Gate: passed (${filesCount} workflow/action file(s), ${pinsChecked} upstream pin mapping(s) verified).`,
  );
}
