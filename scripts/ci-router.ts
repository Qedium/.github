#!/usr/bin/env node
/**
 * Fail-closed CI manifest router (Node 24+ native TS, zero external runtime deps).
 *
 * Schema: `qedium-ci-routes-v1`
 * Reads `.github/ci-routes.json` and computes per-lane booleans from changed files.
 * Any ambiguity (missing diff bounds, git diff failure, unknown top-level path,
 * workflow/manifest edits, or `push`/`merge_group`/`workflow_dispatch` events)
 * fails closed by enabling ALL lanes (`mode: "full"`).
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const CI_ROUTES_SCHEMA = 'qedium-ci-routes-v1';

const DEFAULT_ALWAYS_FULL_EVENTS: readonly string[] = Object.freeze([
  'push',
  'merge_group',
  'workflow_dispatch',
]);

const BUILTIN_ALWAYS_FULL_PATHS: readonly string[] = Object.freeze([
  '.github/ci-routes.json',
  '.github/workflows/**',
]);

const ZERO_SHA_RE = /^0+$/;

export type LaneConfig =
  | readonly string[]
  | {
      readonly paths: readonly string[];
      readonly always?: boolean;
    };

export interface CiRouteManifest {
  readonly schema: typeof CI_ROUTES_SCHEMA;
  readonly always_full_events: readonly string[];
  readonly always_full_paths: readonly string[];
  readonly known_top_level_paths: readonly string[];
  readonly lanes: Readonly<Record<string, LaneConfig>>;
}

export interface CiRouteResult {
  readonly schema: typeof CI_ROUTES_SCHEMA;
  readonly mode: 'full' | 'routed';
  readonly full: boolean;
  readonly reason: string;
  readonly event: string;
  readonly changedCount: number;
  readonly lanes: Readonly<Record<string, boolean>>;
}

export function normalizeRepoPath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
}

/**
 * Deterministic glob matcher supporting `*`, `?`, `**`, `** /`, and `/**`.
 */
export function globToRegExp(pattern: string): RegExp {
  const normalized = normalizeRepoPath(pattern);
  let regex = '^';
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i] ?? '';
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          // `**/` matches zero or more directory prefixes
          regex += '(?:.+/)?';
          i += 3;
          continue;
        }
        regex += '.*';
        i += 2;
        continue;
      }
      regex += '[^/]*';
      i += 1;
      continue;
    }

    if (ch === '?') {
      regex += '[^/]';
      i += 1;
      continue;
    }

    if (/[.+^${}()|[\]\\]/.test(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
    i += 1;
  }

  regex += '$';
  return new RegExp(regex);
}

export function matchesGlob(filePath: string, pattern: string): boolean {
  const normalizedFile = normalizeRepoPath(filePath);
  if (!normalizedFile) return false;
  return globToRegExp(pattern).test(normalizedFile);
}

export function matchesAnyGlob(filePath: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchesGlob(filePath, pattern));
}

export function topLevelSegment(filePath: string): string {
  const normalized = normalizeRepoPath(filePath);
  const slashIndex = normalized.indexOf('/');
  return slashIndex === -1 ? normalized : normalized.slice(0, slashIndex);
}

export function parseManifest(raw: unknown): CiRouteManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('CI route manifest must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== CI_ROUTES_SCHEMA) {
    throw new Error(
      `Unsupported CI route manifest schema '${String(obj.schema ?? '')}'; expected '${CI_ROUTES_SCHEMA}'`,
    );
  }

  const readStringArray = (field: string): string[] => {
    const value = obj[field];
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
      throw new Error(`Manifest field '${field}' must be an array of strings`);
    }
    return value.map((item) => item.trim()).filter(Boolean);
  };

  const always_full_events = readStringArray('always_full_events');
  const always_full_paths = readStringArray('always_full_paths');
  const known_top_level_paths = readStringArray('known_top_level_paths');

  const rawLanes = obj.lanes;
  if (!rawLanes || typeof rawLanes !== 'object' || Array.isArray(rawLanes)) {
    throw new Error("Manifest field 'lanes' must be an object");
  }

  const lanes: Record<string, LaneConfig> = {};
  for (const [laneName, config] of Object.entries(rawLanes as Record<string, unknown>)) {
    if (Array.isArray(config) && config.every((item) => typeof item === 'string')) {
      lanes[laneName] = config;
    } else if (
      config &&
      typeof config === 'object' &&
      'paths' in config &&
      Array.isArray((config as { readonly paths?: unknown }).paths) &&
      (config as { readonly paths: unknown[] }).paths.every((item) => typeof item === 'string')
    ) {
      const typed = config as { readonly paths: string[]; readonly always?: boolean };
      lanes[laneName] = {
        paths: typed.paths,
        always: Boolean(typed.always),
      };
    } else {
      throw new Error(`Invalid lane config for '${laneName}'`);
    }
  }

  return {
    schema: CI_ROUTES_SCHEMA,
    always_full_events,
    always_full_paths,
    known_top_level_paths,
    lanes,
  };
}

function allLanesTrue(manifest: CiRouteManifest): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const laneName of Object.keys(manifest.lanes)) {
    out[laneName] = true;
  }
  return out;
}

export function evaluateCiRoutes(options: {
  readonly manifest: CiRouteManifest;
  readonly event: string;
  readonly changedFiles: readonly string[] | null;
  readonly diffError?: string;
}): CiRouteResult {
  const { manifest, event, changedFiles, diffError } = options;
  const normalizedEvent = event.trim();
  const fullEvents = new Set([...DEFAULT_ALWAYS_FULL_EVENTS, ...manifest.always_full_events]);

  if (!normalizedEvent) {
    return {
      schema: CI_ROUTES_SCHEMA,
      mode: 'full',
      full: true,
      reason: 'missing event name (fail-closed)',
      event: normalizedEvent,
      changedCount: changedFiles?.length ?? 0,
      lanes: allLanesTrue(manifest),
    };
  }

  if (fullEvents.has(normalizedEvent)) {
    return {
      schema: CI_ROUTES_SCHEMA,
      mode: 'full',
      full: true,
      reason: `always-full event '${normalizedEvent}'`,
      event: normalizedEvent,
      changedCount: changedFiles?.length ?? 0,
      lanes: allLanesTrue(manifest),
    };
  }

  if (changedFiles === null) {
    return {
      schema: CI_ROUTES_SCHEMA,
      mode: 'full',
      full: true,
      reason: diffError ? `diff unavailable: ${diffError}` : 'missing diff bounds (fail-closed)',
      event: normalizedEvent,
      changedCount: 0,
      lanes: allLanesTrue(manifest),
    };
  }

  const normalizedFiles = changedFiles.map(normalizeRepoPath).filter(Boolean);
  const fullPathPatterns = [...BUILTIN_ALWAYS_FULL_PATHS, ...manifest.always_full_paths];
  const knownTopLevel = new Set(
    manifest.known_top_level_paths.map((entry) => normalizeRepoPath(entry).replace(/\/+$/, '')),
  );

  for (const file of normalizedFiles) {
    if (matchesAnyGlob(file, fullPathPatterns)) {
      return {
        schema: CI_ROUTES_SCHEMA,
        mode: 'full',
        full: true,
        reason: `always-full path touched: ${file}`,
        event: normalizedEvent,
        changedCount: normalizedFiles.length,
        lanes: allLanesTrue(manifest),
      };
    }

    const top = topLevelSegment(file);
    if (!knownTopLevel.has(top)) {
      return {
        schema: CI_ROUTES_SCHEMA,
        mode: 'full',
        full: true,
        reason: `unknown top-level path '${top}' (${file})`,
        event: normalizedEvent,
        changedCount: normalizedFiles.length,
        lanes: allLanesTrue(manifest),
      };
    }
  }

  const lanes: Record<string, boolean> = {};
  for (const [laneName, config] of Object.entries(manifest.lanes)) {
    const patterns = 'paths' in config ? config.paths : config;
    const always = 'paths' in config ? Boolean(config.always) : false;
    lanes[laneName] = always || normalizedFiles.some((file) => matchesAnyGlob(file, patterns));
  }

  return {
    schema: CI_ROUTES_SCHEMA,
    mode: 'routed',
    full: false,
    reason:
      normalizedFiles.length === 0
        ? 'no changed files detected'
        : `routed ${normalizedFiles.length} changed file(s)`,
    event: normalizedEvent,
    changedCount: normalizedFiles.length,
    lanes,
  };
}

export function resolveGitChangedFiles(
  base: string,
  head: string,
  cwd = process.cwd(),
): { readonly files: string[] | null; readonly error?: string } {
  const trimmedBase = base.trim();
  const trimmedHead = head.trim();
  if (!trimmedBase || !trimmedHead || ZERO_SHA_RE.test(trimmedBase)) {
    return { files: null, error: 'missing or zero base/head SHA' };
  }

  try {
    const output = execFileSync('git', ['diff', '--name-only', `${trimmedBase}...${trimmedHead}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const files = output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    return { files };
  } catch (err) {
    const firstLine = String(err instanceof Error ? err.message : err).split('\n')[0] ?? 'git diff';
    return { files: null, error: firstLine };
  }
}

export function formatGitHubOutputs(result: CiRouteResult): string {
  const lanesJson = JSON.stringify(result.lanes);
  const lines: string[] = [
    `mode=${result.mode}`,
    `full=${result.full ? 'true' : 'false'}`,
    `reason=${result.reason.replace(/[\r\n]+/g, ' ')}`,
    `changed_count=${result.changedCount}`,
    `lanes-json=${lanesJson}`,
    `lanes_json=${lanesJson}`,
    `routes_json=${JSON.stringify(result)}`,
  ];

  for (const [laneName, enabled] of Object.entries(result.lanes)) {
    const safeKey = laneName.replace(/[^A-Za-z0-9_]/g, '_');
    lines.push(`${safeKey}=${enabled ? 'true' : 'false'}`);
    lines.push(`lane_${safeKey}=${enabled ? 'true' : 'false'}`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatStepSummaryMarkdown(result: CiRouteResult): string {
  const rows = Object.entries(result.lanes).map(
    ([laneName, enabled]) => `| \`${laneName}\` | ${enabled ? 'run' : 'skip'} |`,
  );
  return [
    '### CI Route Decision',
    '',
    `- **Mode**: \`${result.mode}\` (\`full=${String(result.full)}\`)`,
    `- **Event**: \`${result.event || 'unknown'}\``,
    `- **Changed files**: ${result.changedCount}`,
    `- **Reason**: ${result.reason}`,
    '',
    '| Lane | Decision |',
    '| --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

export interface CliArgs {
  readonly manifestPath: string;
  readonly event: string;
  readonly base: string;
  readonly head: string;
  readonly githubOutput: string;
  readonly writeStepSummary: boolean;
  readonly stepSummaryFile: string;
  readonly json: boolean;
}

export function parseCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): CliArgs {
  let manifestPath = '.github/ci-routes.json';
  let event = (env.GITHUB_EVENT_NAME ?? '').trim();
  let base = '';
  let head = '';
  let githubOutput = (env.GITHUB_OUTPUT ?? '').trim();
  let writeStepSummary = false;
  let stepSummaryFile = (env.GITHUB_STEP_SUMMARY ?? '').trim();
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const next = argv[i + 1] ?? '';
    switch (arg) {
      case '--manifest':
        manifestPath = next;
        i += 1;
        break;
      case '--event':
        event = next;
        i += 1;
        break;
      case '--base':
        base = next;
        i += 1;
        break;
      case '--head':
        head = next;
        i += 1;
        break;
      case '--github-output':
        githubOutput = next;
        i += 1;
        break;
      case '--write-step-summary':
        writeStepSummary = true;
        break;
      case '--step-summary-file':
        stepSummaryFile = next;
        writeStepSummary = true;
        i += 1;
        break;
      case '--json':
        json = true;
        break;
      default:
        break;
    }
  }

  return {
    manifestPath,
    event,
    base,
    head,
    githubOutput,
    writeStepSummary,
    stepSummaryFile,
    json,
  };
}

function main(): number {
  const args = parseCliArgs(process.argv.slice(2), process.env);
  const rawManifest: unknown = JSON.parse(readFileSync(resolve(args.manifestPath), 'utf8'));
  const manifest = parseManifest(rawManifest);

  const fullEvents = new Set([...DEFAULT_ALWAYS_FULL_EVENTS, ...manifest.always_full_events]);
  let changedFiles: string[] | null = null;
  let diffError: string | undefined;

  if (!fullEvents.has(args.event.trim()) && args.event.trim()) {
    const diff = resolveGitChangedFiles(args.base, args.head);
    changedFiles = diff.files;
    diffError = diff.error;
  }

  const result = evaluateCiRoutes({
    manifest,
    event: args.event,
    changedFiles,
    diffError,
  });

  if (args.githubOutput) {
    appendFileSync(args.githubOutput, formatGitHubOutputs(result), 'utf8');
  }

  if (args.writeStepSummary && args.stepSummaryFile) {
    appendFileSync(args.stepSummaryFile, formatStepSummaryMarkdown(result), 'utf8');
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      `[ci-router] mode=${result.mode} full=${String(result.full)} reason="${result.reason}" lanes=${JSON.stringify(result.lanes)}\n`,
    );
  }
  return 0;
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  try {
    const code = main();
    if (code !== 0) process.exit(code);
  } catch (err) {
    process.stderr.write(`[ci-router] Fatal error: ${String(err)}\n`);
    process.exit(1);
  }
}
