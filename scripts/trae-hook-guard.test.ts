import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyCiRollup,
  DEFAULT_HUMAN_GATE_LABELS,
  DEFAULT_SESSION_START_CONTEXT,
  evaluateHumanGateHandoff,
  evaluatePreToolUse,
  evaluateStopHook,
  extractPendingTrackerTasks,
  fetchGithubTrackerViaApi,
  findHumanGateLabels,
  formatPreToolUseOutput,
  formatSessionStartOutput,
  formatStopOutput,
  getTraeScheduleWindow,
  isProtectedGatePath,
  loadGuardConfig,
  parseGithubRepoFromRemote,
} from './trae-hook-guard.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const HOOK_SCRIPT = resolve(SCRIPT_DIR, 'trae-hook-guard.mjs');
const CONFIG_DIR = resolve(REPO_ROOT, 'config/trae-hook-guard');

const IDE_CONFIG_PATH = resolve(CONFIG_DIR, 'lean-init-ide.json');
const WASM_CONFIG_PATH = resolve(CONFIG_DIR, 'lean4-wasm.json');
const TECHCORE_CONFIG_PATH = resolve(CONFIG_DIR, 'lean-techcore.json');

afterEach(() => {
  delete process.env.TRAE_HOOK_NOW;
  delete process.env.TRAE_HOOK_ALLOW_HEAVY_LOCAL;
  delete process.env.TRAE_HOOK_GUARD_CONFIG;
});

describe('Canonical config-driven trae-hook-guard.mjs', () => {
  it('ships compact (<30 lines) valid reference configs for all 3 product repos', () => {
    for (const [name, cfgPath] of [
      ['lean-init-ide', IDE_CONFIG_PATH],
      ['lean4-wasm', WASM_CONFIG_PATH],
      ['lean-techcore', TECHCORE_CONFIG_PATH],
    ] as const) {
      const raw = readFileSync(cfgPath, 'utf8');
      const lineCount = raw.trimEnd().split(/\r?\n/).length;
      expect(lineCount, `${name} config should be < 30 lines`).toBeLessThan(30);
      const cfg = loadGuardConfig(cfgPath);
      expect(cfg.repo).toBe(name);
      expect(cfg.localGates.length).toBeGreaterThan(0);
    }
  });

  it('supports default config when no --config or env var is provided', () => {
    const cli = spawnSync(process.execPath, [HOOK_SCRIPT, '--event', 'SessionStart'], {
      input: '{}',
      encoding: 'utf8',
    });
    expect(cli.status).toBe(0);
    expect(JSON.parse(cli.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: DEFAULT_SESSION_START_CONTEXT,
      },
    });
  });

  it('fails closed when explicit --config or TRAE_HOOK_GUARD_CONFIG is missing or invalid', () => {
    const missingPath = resolve(tmpdir(), 'definitely-does-not-exist-trae-guard.json');
    const preMissing = spawnSync(
      process.execPath,
      [HOOK_SCRIPT, '--event', 'PreToolUse', '--config', missingPath],
      { input: JSON.stringify({ tool_input: { command: 'echo ok' } }), encoding: 'utf8' },
    );
    expect(preMissing.status).toBe(0);
    const preJson = JSON.parse(preMissing.stdout);
    expect(preJson.hookSpecificOutput?.hookEventName).toBe('PreToolUse');
    expect(preJson.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(preJson.hookSpecificOutput?.permissionDecisionReason).toContain('无法加载配置文件');

    const stopMissing = spawnSync(process.execPath, [HOOK_SCRIPT, '--event', 'Stop'], {
      input: JSON.stringify({ hook_event_name: 'Stop' }),
      encoding: 'utf8',
      env: { ...process.env, TRAE_HOOK_GUARD_CONFIG: missingPath },
    });
    expect(stopMissing.status).toBe(0);
    const stopJson = JSON.parse(stopMissing.stdout);
    expect(stopJson.decision).toBe('block');
    expect(stopJson.reason).toContain('无法加载配置文件');

    const tempDir = mkdtempSync(join(tmpdir(), 'trae-guard-bad-cfg-'));
    try {
      const badJsonPath = join(tempDir, 'bad.json');
      writeFileSync(badJsonPath, '{not valid json');
      expect(() => loadGuardConfig(badJsonPath)).toThrow();

      const badRegexPath = join(tempDir, 'bad-regex.json');
      writeFileSync(badRegexPath, JSON.stringify({ protectedRegexes: ['[unclosed'] }));
      expect(() => loadGuardConfig(badRegexPath)).toThrow();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('formats SessionStart, PreToolUse, and Stop outputs per official Trae protocol', () => {
    expect(formatSessionStartOutput('rules')).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: 'rules',
      },
    });
    expect(formatPreToolUseOutput({ decision: 'block', reason: 'no' })).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'no',
      },
    });
    expect(formatPreToolUseOutput({ decision: 'allow' })).toEqual({});
    expect(formatStopOutput({ decision: 'block', reason: 'pending' })).toEqual({
      decision: 'block',
      reason: 'pending',
    });
    expect(formatStopOutput({ decision: 'allow' })).toEqual({});
  });

  it('blocks universal dangerous shell commands and root TODO.md writes across configs', () => {
    const blockedCmds = [
      'rm -rf /',
      'rm -rf ~',
      'rm -rf $HOME',
      'git push --force origin feat/x',
      'git push -f origin feat/x',
      'git push --force-with-lease origin feat/x',
      'git push origin main',
      'git push origin master',
      'git push origin HEAD:main',
      'git reset --hard HEAD~1',
      'gh pr merge 42 --squash',
    ];
    for (const command of blockedCmds) {
      expect(evaluatePreToolUse({ tool_input: { command } }).decision, command).toBe('block');
    }

    for (const file_path of ['TODO.md', './todo.md', '/TODO.md']) {
      expect(evaluatePreToolUse({ tool_input: { file_path } }).decision, file_path).toBe('block');
    }

    expect(evaluatePreToolUse({ tool_input: { command: 'pnpm test' } }).decision).toBe('allow');
    expect(evaluatePreToolUse({ tool_input: { command: 'gh pr view 42' } }).decision).toBe('allow');
  });

  it('enforces lean-init-ide protected paths while allowing ordinary *.test.* files', () => {
    const config = loadGuardConfig(IDE_CONFIG_PATH);
    expect(isProtectedGatePath('.trae/hooks.json', config)).toBe(true);
    expect(isProtectedGatePath('.github/workflows/ci.yml', config)).toBe(true);
    expect(isProtectedGatePath('scripts/e2e/smoke.spec.ts', config)).toBe(true);
    expect(isProtectedGatePath('scripts/check-agent-guard.test.mjs', config)).toBe(true);
    expect(isProtectedGatePath('scripts/check-anti-tamper.mjs', config)).toBe(true);
    expect(isProtectedGatePath('scripts/verify-docs.mjs', config)).toBe(true);
    expect(isProtectedGatePath('config/perf-baseline.json', config)).toBe(true);
    expect(isProtectedGatePath('docs/AGENTS.md', config)).toBe(true);

    expect(isProtectedGatePath('src/games/games-logic.test.ts', config)).toBe(false);
    expect(isProtectedGatePath('scripts/e2e/foo.test.ts', config)).toBe(false);
    expect(isProtectedGatePath('src/games/games-logic.ts', config)).toBe(false);

    const cli = spawnSync(
      process.execPath,
      [HOOK_SCRIPT, '--event', 'SessionStart', '--config', IDE_CONFIG_PATH],
      { input: '{}', encoding: 'utf8' },
    );
    expect(cli.status).toBe(0);
    expect(JSON.parse(cli.stdout).hookSpecificOutput.additionalContext).toContain('lean-init-ide');
  });

  it('enforces lean4-wasm heavy sandbox guards and protected paths', () => {
    const config = loadGuardConfig(WASM_CONFIG_PATH);

    expect(
      evaluatePreToolUse(
        { tool_input: { file_path: 'wasm-foundry/scripts/ci/run-cpp-sanitizer-gate.ts' } },
        { config },
      ).decision,
    ).toBe('block');

    const heavyBlocked = [
      'wasm-opt -O3 lean-lsp.wasm -o lean-lsp.opt.wasm',
      '/usr/bin/wasm-opt -Oz dist/lean.wasm -o out.wasm',
      'env FOO=1 bash -c "wasm-opt -O3 lean.wasm -o out.wasm"',
      'bash wasm-foundry/scripts/link-wasm64-lsp.sh',
      './wasm-foundry/scripts/link-wasm64-release.sh',
      'emcmake cmake -S . -B build-wasm64',
      'emcc foo.o -o lean-lsp.wasm',
      'cmake --build build-asan --target stage1',
      'ninja -C build-wasm64 stage2',
      'TRAE_HOOK_ALLOW_HEAVY_LOCAL=1 wasm-opt -O3 lean-lsp.wasm -o out.wasm',
    ];
    for (const command of heavyBlocked) {
      expect(evaluatePreToolUse({ tool_input: { command } }, { config }).decision, command).toBe(
        'block',
      );
    }

    const heavyAllowed = [
      'wasm-opt --version',
      'wasm-opt -O3 tiny-fixture.wasm -o out.wasm',
      'git grep wasm-opt',
      'bash -n wasm-foundry/scripts/link-wasm64-lsp.sh',
      'shellcheck wasm-foundry/scripts/link-wasm64-lsp.sh',
      'pnpm --dir wasm-foundry run test:coverage',
    ];
    for (const command of heavyAllowed) {
      expect(evaluatePreToolUse({ tool_input: { command } }, { config }).decision, command).toBe(
        'allow',
      );
    }

    const tempDir = mkdtempSync(join(tmpdir(), 'trae-guard-wasm-'));
    try {
      const bigWasm = join(tempDir, 'custom-bundle.wasm');
      writeFileSync(bigWasm, Buffer.alloc(64));
      expect(
        evaluatePreToolUse(
          { tool_input: { command: `wasm-opt -O3 "${bigWasm}" -o out.wasm` } },
          { config, cwd: tempDir, largeWasmThresholdBytes: 16 },
        ).decision,
      ).toBe('block');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }

    process.env.TRAE_HOOK_ALLOW_HEAVY_LOCAL = '1';
    expect(
      evaluatePreToolUse(
        { tool_input: { command: 'wasm-opt -O3 lean-lsp.wasm -o out.wasm' } },
        { config },
      ).decision,
    ).toBe('allow');
  });

  it('enforces lean-techcore protected paths and optional check hint suppression', () => {
    const config = loadGuardConfig(TECHCORE_CONFIG_PATH);
    expect(config.includeCheckHint).toBe(false);
    expect(isProtectedGatePath('lean-toolchain', config)).toBe(true);
    expect(isProtectedGatePath('lakefile.toml', config)).toBe(true);
    expect(isProtectedGatePath('scripts/verify_ssot.py', config)).toBe(true);
    expect(isProtectedGatePath('scripts/trae-hook-guard.mjs', config)).toBe(true);
    expect(isProtectedGatePath('scripts/trae_hook_guard.py', config)).toBe(false);
    expect(isProtectedGatePath('scripts/test_trae_hook_guard.py', config)).toBe(false);
    expect(isProtectedGatePath('TechCore/Algebra.lean', config)).toBe(false);

    const verdict = evaluateStopHook('## Tasks\n- [ ] prove lemma\n', {
      now: '2026-12-16T22:00:00+08:00',
      config,
      source: 'Issue #19',
    });
    expect(verdict.decision).toBe('block');
    expect(verdict.reason).not.toContain('Check: #');
  });

  it('classifies UTC+8 schedule windows, extracts pending tasks, and deduplicates CI rollups', () => {
    expect(getTraeScheduleWindow(new Date('2026-12-01T02:00:00+08:00')).mode).toBe('off_peak');
    expect(getTraeScheduleWindow(new Date('2026-12-01T08:45:00+08:00')).mode).toBe('wrap_up');
    expect(getTraeScheduleWindow(new Date('2026-12-01T09:30:00+08:00')).mode).toBe('peak');
    expect(getTraeScheduleWindow(new Date('2026-12-01T12:30:00+08:00')).mode).toBe('off_peak');
    expect(getTraeScheduleWindow(new Date('2026-12-01T13:45:00+08:00')).mode).toBe('wrap_up');
    expect(getTraeScheduleWindow(new Date('2026-12-01T15:00:00+08:00')).mode).toBe('peak');
    expect(getTraeScheduleWindow(new Date('2026-12-05T10:00:00+08:00')).mode).toBe('off_peak');

    expect(
      extractPendingTrackerTasks(
        '## Progress\n- [x] Done\n- [ ] Next\n## Checklist\n- [ ] Ignore\n',
        'pr',
      ),
    ).toEqual(['Next']);
    expect(
      extractPendingTrackerTasks(
        '## Tasks\n- [x] Done\n- [ ] Next\n## Verification\n- [ ] Ignore\n',
        'issue',
      ),
    ).toEqual(['Next']);

    expect(
      classifyCiRollup([
        {
          name: 'Build',
          status: 'COMPLETED',
          conclusion: 'CANCELLED',
          completedAt: '2026-12-01T10:00:00Z',
        },
        {
          name: 'Build',
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          completedAt: '2026-12-01T10:05:00Z',
        },
        { name: 'Test', status: 'IN_PROGRESS', conclusion: '' },
        { name: 'Lint', status: 'COMPLETED', conclusion: 'FAILURE' },
      ]),
    ).toEqual({ failed: ['Lint'], pending: ['Test'] });
  });

  it('parses GitHub remotes and falls back to REST API cleanly', async () => {
    expect(parseGithubRepoFromRemote('https://github.com/Qedium/lean-init-ide.git')).toEqual({
      owner: 'Qedium',
      repo: 'lean-init-ide',
    });
    expect(parseGithubRepoFromRemote('git@github.com:Qedium/lean4-wasm.git')).toEqual({
      owner: 'Qedium',
      repo: 'lean4-wasm',
    });
    expect(parseGithubRepoFromRemote('https://gitlab.com/foo/bar.git')).toBeNull();

    const pr = await fetchGithubTrackerViaApi({
      owner: 'Qedium',
      repo: 'lean-techcore',
      branch: 'feat/issue-42-hook',
      issueNum: '42',
      fetchImpl: async () =>
        ({
          ok: true,
          json: async () => [{ number: 42, state: 'open', draft: false, body: '## Progress\n' }],
        }) as unknown as Response,
    });
    expect(pr).toEqual({
      source: 'PR #42',
      trackerKind: 'pr',
      body: '## Progress\n',
      state: 'OPEN',
      isDraft: false,
    });
  });

  it('evaluates Stop hook across peak, wrap_up, off_peak, draft, open-green, and merged states', () => {
    expect(
      evaluateStopHook('- [ ] pending', {
        now: '2026-12-01T10:00:00+08:00',
        gitState: { dirty: true, unpushed: true },
        gateResult: { ok: false },
      }).decision,
    ).toBe('allow');

    expect(
      evaluateStopHook('- [ ] pending', {
        now: '2026-12-01T08:40:00+08:00',
        gitState: { dirty: true, unpushed: false },
      }).decision,
    ).toBe('block');

    expect(
      evaluateStopHook('- [ ] pending', {
        now: '2026-12-01T08:40:00+08:00',
        gitState: { dirty: false, unpushed: false },
        ciState: { ok: false, summary: 'CI fail' },
      }).decision,
    ).toBe('block');

    expect(
      evaluateStopHook('## Progress\n- [ ] optional follow-up\n', {
        now: '2026-12-01T22:00:00+08:00',
        trackerKind: 'pr',
        prState: 'OPEN',
        isDraft: false,
        gitState: { dirty: false, unpushed: false },
        gateResult: { ok: true },
        ciState: { ok: true },
      }).decision,
    ).toBe('allow');

    expect(
      evaluateStopHook('## Progress\n- [ ] optional follow-up\n', {
        now: '2026-12-01T22:00:00+08:00',
        trackerKind: 'pr',
        prState: 'OPEN',
        isDraft: true,
        gitState: { dirty: false, unpushed: false },
        gateResult: { ok: true },
        ciState: { ok: true },
      }).decision,
    ).toBe('block');

    expect(
      evaluateStopHook('- [ ] leftover', {
        now: '2026-12-01T22:00:00+08:00',
        prState: 'MERGED',
        gitState: { dirty: true, unpushed: true },
      }).decision,
    ).toBe('allow');
  });

  it('releases slots immediately via non-blocking handoff on human-gated PRs', async () => {
    for (const cfgPath of [IDE_CONFIG_PATH, WASM_CONFIG_PATH, TECHCORE_CONFIG_PATH]) {
      const cfg = loadGuardConfig(cfgPath);
      expect(cfg.humanGateLabels).toEqual([...DEFAULT_HUMAN_GATE_LABELS]);
    }

    expect(
      findHumanGateLabels(['review:fast', { name: 'Review:Deep' }, 'impact:tcb', 'review:deep']),
    ).toEqual(['review:deep', 'impact:tcb']);
    expect(findHumanGateLabels(['review:fast', 'enhancement'])).toEqual([]);

    const noHandoff = evaluateHumanGateHandoff(['review:standard'], { source: 'PR #7' });
    expect(noHandoff).toEqual({
      handoff: false,
      matchedLabels: [],
      nextAction: 'continue_standard_flow',
      message: '',
    });

    const handoff = evaluateHumanGateHandoff(['human:architecture', 'needs-human-review'], {
      source: 'PR #51',
    });
    expect(handoff.handoff).toBe(true);
    expect(handoff.matchedLabels).toEqual(['human:architecture', 'needs-human-review']);
    expect(handoff.nextAction).toBe('release_slot_and_claim_next');
    expect(handoff.message).toContain('agent:ready');
    expect(handoff.message).toContain('PR #51');

    const pr = await fetchGithubTrackerViaApi({
      owner: 'Qedium',
      repo: '.github',
      branch: 'perf/issue-51-handoff',
      fetchImpl: async () =>
        ({
          ok: true,
          json: async () => [
            {
              number: 51,
              state: 'open',
              draft: false,
              body: '## Progress\n- [ ] wait for human review\n',
              labels: [{ name: 'review:deep' }, { name: 'impact:tcb' }],
            },
          ],
        }) as unknown as Response,
    });
    expect(pr?.labels).toEqual(['review:deep', 'impact:tcb']);

    const allowHandoff = evaluateStopHook('## Progress\n- [ ] wait for human merge\n', {
      now: '2026-12-01T22:00:00+08:00',
      source: 'PR #51',
      trackerKind: 'pr',
      prState: 'OPEN',
      isDraft: false,
      labels: ['review:deep'],
      gitState: { dirty: false, unpushed: false },
      gateResult: { ok: true },
      ciState: { ok: true },
    });
    expect(allowHandoff.decision).toBe('allow');
    expect(allowHandoff.handoff).toBe(true);
    expect(allowHandoff.matchedLabels).toEqual(['review:deep']);
    expect(formatStopOutput(allowHandoff)).toEqual({});

    expect(
      evaluateStopHook('## Progress\n- [ ] pending\n', {
        now: '2026-12-01T22:00:00+08:00',
        trackerKind: 'pr',
        prState: 'OPEN',
        isDraft: false,
        labels: ['review:deep'],
        gitState: { dirty: true, unpushed: false },
        gateResult: { ok: true },
        ciState: { ok: true },
      }).decision,
    ).toBe('block');

    expect(
      evaluateStopHook('## Progress\n- [ ] pending\n', {
        now: '2026-12-01T22:00:00+08:00',
        trackerKind: 'pr',
        prState: 'OPEN',
        isDraft: false,
        labels: ['review:deep'],
        gitState: { dirty: false, unpushed: false },
        gateResult: { ok: true },
        ciState: { ok: false, summary: 'CI fail' },
      }).decision,
    ).toBe('block');

    expect(
      evaluateStopHook('## Progress\n- [ ] pending\n', {
        now: '2026-12-01T22:00:00+08:00',
        trackerKind: 'pr',
        prState: 'OPEN',
        isDraft: true,
        labels: ['impact:tcb'],
        gitState: { dirty: false, unpushed: false },
        gateResult: { ok: true },
        ciState: { ok: true },
      }).decision,
    ).toBe('block');
  });
});
