#!/usr/bin/env node
/**
 * Automated cross-repository SHA pin synchronization for Qedium.
 *
 * Resolves the latest commit SHA of `Qedium/.github` touching the watched
 * control-plane paths (`.github/workflows`, `.github/actions`, and the exact
 * cross-repo scripts loaded by reusable `workflow_call` workflows) and
 * scans `.github/workflows/*.ya?ml` plus nested `.github/actions/<name>/action.ya?ml`
 * across `lean-init-ide`, `lean4-wasm`, and `lean-techcore` for:
 *   - `uses: Qedium/.github/.github/(workflows|actions)/...@<40-char-SHA>`
 *   - `control_plane_ref: <40-char-SHA>`
 *
 * `Qedium/.github` itself is intentionally excluded to prevent a self-churn
 * fixed-point loop where sync PRs advance `main` and re-invalidate pins.
 *
 * In `--apply` mode (requiring `QEDIUM_ORG_SYNC_TOKEN` with `Contents`,
 * `Pull requests`, and `Workflows` write permissions), creates or updates a
 * governance-compliant bilingual PR on `chore/sync-cross-repo-pins` and enables
 * `--auto --squash` merge. When `QEDIUM_ORG_SYNC_TOKEN` is unset, safely
 * degrades to a read-only drift report so scheduled CI never fails spuriously.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const ORG = 'Qedium';
export const CONTROL_PLANE_REPO = `${ORG}/.github`;
export const ACTIONS_DIR = '.github/actions';
export const CONTROL_PLANE_SCRIPTS: readonly string[] = Object.freeze([
  'scripts/auto-merge-policy.ts',
  'scripts/domino-leaf-batch.ts',
  'scripts/pr-refresh-policy.ts',
  'scripts/upsert-pr-summary.ts',
  'scripts/lib/org-label-catalog.ts',
  'scripts/lib/pr-diff-policy.ts',
]);
export const CONTROL_PLANE_WATCHED_PATHS: readonly string[] = Object.freeze([
  '.github/workflows',
  ACTIONS_DIR,
  ...CONTROL_PLANE_SCRIPTS,
]);
export const REPO_SCAN_DIRS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'lean-init-ide': Object.freeze(['.github/workflows', ACTIONS_DIR]),
  'lean4-wasm': Object.freeze(['.github/workflows', ACTIONS_DIR]),
  'lean-techcore': Object.freeze(['.github/workflows', ACTIONS_DIR]),
});
export const TARGET_REPOS: readonly string[] = Object.freeze(Object.keys(REPO_SCAN_DIRS));
export const REPOS_REQUIRING_GATE_LABEL: ReadonlySet<string> = new Set([
  'lean-init-ide',
  'lean4-wasm',
]);

export function scanDirsForRepo(repo: string): readonly string[] {
  return REPO_SCAN_DIRS[repo] ?? ['.github/workflows', ACTIONS_DIR];
}
export const SYNC_BRANCH = 'chore/sync-cross-repo-pins';
export const PR_TITLE = 'chore(pins): sync Qedium/.github SHA pins to latest main';

const SHA40_RE = /^[0-9a-f]{40}$/;
const ORG_USES_RE =
  /^(\s*-?\s*uses:\s*Qedium\/\.github\/\.github\/(?:workflows|actions)\/[^\s@#]+@)([0-9a-f]{40})(.*)$/gm;
const CONTROL_PLANE_REF_RE = /^(\s*control_plane_ref:\s*['"]?)([0-9a-f]{40})(['"]?.*)$/gm;

export interface PinUpdateResult {
  readonly content: string;
  readonly changed: boolean;
  readonly replacements: number;
  readonly previousShas: readonly string[];
}

export function replaceControlPlanePins(content: string, targetSha: string): PinUpdateResult {
  if (!SHA40_RE.test(targetSha)) {
    throw new Error(`Invalid target 40-char commit SHA: ${targetSha}`);
  }
  const previous = new Set<string>();
  let replacements = 0;

  const replaceMatch = (_full: string, prefix: string, oldSha: string, suffix: string): string => {
    if (oldSha === targetSha) return `${prefix}${oldSha}${suffix}`;
    previous.add(oldSha);
    replacements += 1;
    return `${prefix}${targetSha}${suffix}`;
  };

  let next = content.replace(ORG_USES_RE, replaceMatch);
  next = next.replace(CONTROL_PLANE_REF_RE, replaceMatch);

  return {
    content: next,
    changed: replacements > 0,
    replacements,
    previousShas: [...previous].sort(),
  };
}

export function buildSyncPrBody(repo: string, targetSha: string, files: readonly string[]): string {
  const shortSha = targetSha.slice(0, 7);
  const fileList = files.map((file) => `- \`${file}\``).join('\n');
  return [
    '<details>',
    '<summary>简体中文</summary>',
    '',
    '## 变更摘要',
    `- 自动将 \`${ORG}/${repo}\` 中引用的 \`${CONTROL_PLANE_REPO}\` 40 位 SHA 锁定同步至最新控制面提交（\`${shortSha}\`）。`,
    '',
    '变更文件：',
    fileList,
    '',
    '</details>',
    '',
    '## Summary',
    `- Automatically sync \`${CONTROL_PLANE_REPO}\` 40-char SHA pins in \`${ORG}/${repo}\` to the latest control-plane commit (\`${targetSha}\`).`,
    '',
    'Updated files:',
    fileList,
    '',
    '## Verification',
    `- [x] Confirmed target SHA \`${targetSha}\` is the latest commit on \`${CONTROL_PLANE_REPO}\` touching watched control-plane paths (\`${CONTROL_PLANE_WATCHED_PATHS.join('`, `')}\`).`,
    '- [x] Updated only control-plane SHA references under `.github/workflows/*.ya?ml` and `.github/actions/*/action.ya?ml`.',
    '',
  ].join('\n');
}

function githubHeaders(token: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'qedium-pin-autosync',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export class GitHubHttpError extends Error {
  readonly status: number;

  constructor(status: number, url: string, body: string) {
    super(`GitHub API ${status} for ${url}: ${body}`);
    this.name = 'GitHubHttpError';
    this.status = status;
  }
}

async function fetchJson<T>(url: string, token: string | undefined): Promise<T> {
  const res = await fetch(url, { headers: githubHeaders(token) });
  if (!res.ok) {
    throw new GitHubHttpError(res.status, url, await res.text());
  }
  return (await res.json()) as T;
}

export interface CommitSummary {
  readonly sha: string;
  readonly commit?: {
    readonly committer?: { readonly date?: string };
    readonly author?: { readonly date?: string };
  };
}

export type JsonFetcher = <T>(url: string, token: string | undefined) => Promise<T>;

export async function resolveControlPlaneSha(
  token: string | undefined,
  fetchImpl: JsonFetcher = fetchJson,
): Promise<string> {
  let bestSha = '';
  let bestTime = -1;

  for (const path of CONTROL_PLANE_WATCHED_PATHS) {
    const url = `https://api.github.com/repos/${CONTROL_PLANE_REPO}/commits?sha=main&path=${encodeURIComponent(path)}&per_page=1`;
    const commits = await fetchImpl<readonly CommitSummary[]>(url, token);
    const latest = commits[0];
    if (!latest) continue;
    if (!SHA40_RE.test(latest.sha)) {
      throw new Error(`Unexpected SHA from ${CONTROL_PLANE_REPO} (${path}): ${latest.sha}`);
    }
    const rawDate = latest.commit?.committer?.date ?? latest.commit?.author?.date ?? '';
    const parsedTime = Date.parse(rawDate);
    const effectiveTime = Number.isNaN(parsedTime) ? 0 : parsedTime;
    if (bestSha === '' || effectiveTime > bestTime) {
      bestSha = latest.sha;
      bestTime = effectiveTime;
    }
  }

  if (!bestSha) {
    throw new Error(
      `Could not resolve any commit for ${CONTROL_PLANE_REPO} watched paths: ${CONTROL_PLANE_WATCHED_PATHS.join(', ')}`,
    );
  }
  return bestSha;
}

interface ContentEntry {
  readonly name: string;
  readonly path: string;
  readonly type: string;
}

function isWorkflowYaml(name: string): boolean {
  return /\.ya?ml$/.test(name);
}

function isActionYaml(name: string): boolean {
  return /^action\.ya?ml$/.test(name);
}

async function listRemoteTargetPaths(
  repo: string,
  dir: string,
  token: string | undefined,
  fetchImpl: JsonFetcher,
): Promise<string[]> {
  let entries: ContentEntry[];
  try {
    entries = await fetchImpl<ContentEntry[]>(
      `https://api.github.com/repos/${ORG}/${repo}/contents/${dir}`,
      token,
    );
  } catch (err) {
    if (err instanceof GitHubHttpError && err.status === 404) return [];
    throw err;
  }

  const targets: string[] = [];
  const isActionsRoot = dir === ACTIONS_DIR;
  for (const entry of entries) {
    if (entry.type === 'file') {
      if (isActionsRoot ? isActionYaml(entry.name) : isWorkflowYaml(entry.name)) {
        targets.push(entry.path);
      }
      continue;
    }
    if (isActionsRoot && entry.type === 'dir') {
      let children: ContentEntry[];
      try {
        children = await fetchImpl<ContentEntry[]>(
          `https://api.github.com/repos/${ORG}/${repo}/contents/${entry.path}`,
          token,
        );
      } catch (err) {
        if (err instanceof GitHubHttpError && err.status === 404) continue;
        throw err;
      }
      for (const child of children) {
        if (child.type === 'file' && isActionYaml(child.name)) {
          targets.push(child.path);
        }
      }
    }
  }
  return targets;
}

export async function scanRemoteDrift(
  repo: string,
  targetSha: string,
  token: string | undefined,
  fetchImpl: JsonFetcher = fetchJson,
): Promise<readonly { path: string; replacements: number; previousShas: readonly string[] }[]> {
  const drifts: { path: string; replacements: number; previousShas: readonly string[] }[] = [];
  for (const dir of scanDirsForRepo(repo)) {
    const filePaths = await listRemoteTargetPaths(repo, dir, token, fetchImpl);
    for (const filePath of filePaths) {
      const fileData = await fetchImpl<{ content?: string }>(
        `https://api.github.com/repos/${ORG}/${repo}/contents/${filePath}`,
        token,
      );
      const decoded = Buffer.from(fileData.content ?? '', 'base64').toString('utf8');
      const result = replaceControlPlanePins(decoded, targetSha);
      if (result.changed) {
        drifts.push({
          path: filePath,
          replacements: result.replacements,
          previousShas: result.previousShas,
        });
      }
    }
  }
  return drifts;
}

export function buildPushArgs(branch: string, remoteSha: string): string[] {
  const trimmed = remoteSha.trim();
  if (SHA40_RE.test(trimmed)) {
    return [
      'push',
      `--force-with-lease=refs/heads/${branch}:${trimmed}`,
      'origin',
      `HEAD:refs/heads/${branch}`,
    ];
  }
  return ['push', 'origin', `HEAD:refs/heads/${branch}`];
}

function runCmd(cmd: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): string {
  return execFileSync(cmd, [...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function listLocalYamlTargets(repoDir: string, scanDirs: readonly string[]): string[] {
  const targets: string[] = [];
  for (const relDir of scanDirs) {
    const scanDir = join(repoDir, relDir);
    if (!existsSync(scanDir)) continue;
    const isActionsRoot = relDir === ACTIONS_DIR;
    for (const entry of readdirSync(scanDir, { withFileTypes: true })) {
      if (entry.isFile()) {
        if (isActionsRoot ? isActionYaml(entry.name) : isWorkflowYaml(entry.name)) {
          targets.push(`${relDir}/${entry.name}`);
        }
        continue;
      }
      if (isActionsRoot && entry.isDirectory()) {
        const nestedDir = join(scanDir, entry.name);
        for (const child of readdirSync(nestedDir, { withFileTypes: true })) {
          if (child.isFile() && isActionYaml(child.name)) {
            targets.push(`${relDir}/${entry.name}/${child.name}`);
          }
        }
      }
    }
  }
  return targets;
}

function applyRepoSync(repo: string, targetSha: string, syncToken: string): void {
  const fullRepo = `${ORG}/${repo}`;
  const workRoot = mkdtempSync(join(tmpdir(), `qedium-pin-${repo}-`));
  const repoDir = join(workRoot, repo);
  const env: NodeJS.ProcessEnv = { ...process.env, GH_TOKEN: syncToken };

  try {
    const cloneUrl = `https://x-access-token:${syncToken}@github.com/${fullRepo}.git`;
    runCmd('git', ['clone', '--depth', '1', '--branch', 'main', cloneUrl, repoDir], workRoot, env);
    runCmd('git', ['config', 'user.name', 'github-actions[bot]'], repoDir, env);
    runCmd(
      'git',
      ['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'],
      repoDir,
      env,
    );
    runCmd('git', ['checkout', '-B', SYNC_BRANCH], repoDir, env);

    const updatedFiles: string[] = [];
    for (const relPath of listLocalYamlTargets(repoDir, scanDirsForRepo(repo))) {
      const fullPath = join(repoDir, relPath);
      const original = readFileSync(fullPath, 'utf8');
      const result = replaceControlPlanePins(original, targetSha);
      if (result.changed) {
        writeFileSync(fullPath, result.content, 'utf8');
        updatedFiles.push(relPath);
      }
    }

    if (updatedFiles.length === 0) {
      console.log(`[pin-sync] ${fullRepo}: already up to date (${targetSha.slice(0, 7)}).`);
      return;
    }

    runCmd('git', ['add', ...updatedFiles], repoDir, env);
    runCmd('git', ['commit', '-m', PR_TITLE], repoDir, env);
    const remoteLine = runCmd('git', ['ls-remote', '--heads', 'origin', SYNC_BRANCH], repoDir, env);
    const remoteSha = remoteLine.split(/\s+/)[0] ?? '';
    runCmd('git', buildPushArgs(SYNC_BRANCH, remoteSha), repoDir, env);

    const body = buildSyncPrBody(repo, targetSha, updatedFiles);
    const existingRaw = runCmd(
      'gh',
      ['pr', 'list', '-R', fullRepo, '--head', SYNC_BRANCH, '--state', 'open', '--json', 'url'],
      repoDir,
      env,
    );
    const existing = JSON.parse(existingRaw) as { url: string }[];

    let prUrl: string;
    if (existing.length > 0 && existing[0]) {
      prUrl = existing[0].url;
      runCmd(
        'gh',
        ['pr', 'edit', prUrl, '-R', fullRepo, '--title', PR_TITLE, '--body', body],
        repoDir,
        env,
      );
      console.log(`[pin-sync] ${fullRepo}: updated ${prUrl}`);
    } else {
      const args = [
        'pr',
        'create',
        '-R',
        fullRepo,
        '--base',
        'main',
        '--head',
        SYNC_BRANCH,
        '--title',
        PR_TITLE,
        '--body',
        body,
      ];
      if (REPOS_REQUIRING_GATE_LABEL.has(repo)) {
        args.push('--label', 'allow-gate-edit');
      }
      prUrl = runCmd('gh', args, repoDir, env);
      console.log(`[pin-sync] ${fullRepo}: created ${prUrl}`);
    }

    runCmd('gh', ['pr', 'merge', prUrl, '-R', fullRepo, '--auto', '--squash'], repoDir, env);
    console.log(`[pin-sync] ${fullRepo}: enabled squash auto-merge on ${prUrl}`);
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const readToken = process.env.GITHUB_TOKEN || process.env.QEDIUM_ORG_SYNC_TOKEN;
  const syncToken = process.env.QEDIUM_ORG_SYNC_TOKEN;
  const targetSha = await resolveControlPlaneSha(readToken);

  console.log(`Target ${CONTROL_PLANE_REPO} control-plane SHA: \`${targetSha}\`\n`);

  const driftedRepos: string[] = [];
  for (const repo of TARGET_REPOS) {
    const drifts = await scanRemoteDrift(repo, targetSha, readToken);
    if (drifts.length === 0) {
      console.log(`- \`${ORG}/${repo}\`: up to date`);
      continue;
    }
    driftedRepos.push(repo);
    const details = drifts
      .map(
        (d) =>
          `\`${d.path}\` (${d.replacements} pin(s): ${d.previousShas.map((s) => s.slice(0, 7)).join(', ')} -> ${targetSha.slice(0, 7)})`,
      )
      .join('; ');
    console.log(`- \`${ORG}/${repo}\`: drift detected — ${details}`);
  }

  if (!apply) return;
  if (driftedRepos.length === 0) {
    console.log('\n[pin-sync] All target repositories are already synchronized.');
    return;
  }
  if (!syncToken) {
    console.log(
      '\n[pin-sync] QEDIUM_ORG_SYNC_TOKEN is not configured; degraded safely to read-only drift report.',
    );
    return;
  }
  for (const repo of driftedRepos) {
    applyRepoSync(repo, targetSha, syncToken);
  }
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectRun) {
  await main();
}
