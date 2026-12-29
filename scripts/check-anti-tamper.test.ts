import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateAntiTamper,
  isProtectedGatePath,
  loadAntiTamperConfig,
  parseCliArgs,
  parseLabels,
} from './check-anti-tamper.ts';

describe('isProtectedGatePath', () => {
  it('protects default workflow/action prefixes and core configs while allowing ordinary test files', () => {
    expect(isProtectedGatePath('.github/workflows/ci.yml')).toBe(true);
    expect(isProtectedGatePath('.github/actions/pr-governance/action.yml')).toBe(true);
    expect(isProtectedGatePath('AGENTS.md')).toBe(true);
    expect(isProtectedGatePath('tsconfig.json')).toBe(true);
    expect(isProtectedGatePath('src/index.ts')).toBe(false);
    expect(isProtectedGatePath('.github/workflows/helper.test.ts')).toBe(false);
  });

  it('gives explicit exact entries priority over the *.test.* exemption', () => {
    const config = loadAntiTamperConfig({
      protectedPaths: 'scripts/guard.test.ts,scripts/security/',
    });
    expect(isProtectedGatePath('scripts/guard.test.ts', config)).toBe(true);
    expect(isProtectedGatePath('scripts/security/check.ts', config)).toBe(true);
    expect(isProtectedGatePath('scripts/security/check.test.ts', config)).toBe(false);
  });
});

describe('evaluateAntiTamper', () => {
  it('blocks pull_request modifying protected files unless allow-gate-edit label is present', () => {
    const blocked = evaluateAntiTamper({
      changedPaths: ['src/app.ts', '.github/workflows/ci.yml'],
      labels: ['enhancement'],
      eventName: 'pull_request',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.bypassed).toBe(false);
    expect(blocked.protectedHits).toEqual(['.github/workflows/ci.yml']);
    expect(blocked.reason).toContain('allow-gate-edit');

    const allowed = evaluateAntiTamper({
      changedPaths: ['.github/workflows/ci.yml'],
      labels: ['ALLOW-GATE-EDIT'],
      eventName: 'pull_request',
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.bypassed).toBe(true);
    expect(allowed.bypassReason).toBe('allow-gate-edit');
  });

  it('allows non-pull_request events and configured bot exemptions', () => {
    const nonPr = evaluateAntiTamper({
      changedPaths: ['.github/workflows/ci.yml'],
      eventName: 'push',
    });
    expect(nonPr.ok).toBe(true);
    expect(nonPr.bypassed).toBe(false);

    const root = mkdtempSync(join(tmpdir(), 'qedium-anti-tamper-'));
    try {
      const configPath = join(root, 'anti-tamper.json');
      writeFileSync(
        configPath,
        JSON.stringify({
          exact: ['config/perf-baseline.json'],
          prefixes: ['scripts/e2e/'],
          regexes: ['^scripts/verify-[^/]+\\.ts$'],
          botExemptions: [
            {
              author: 'github-actions[bot]',
              branch: 'chore/perf-baseline-sync',
              paths: ['config/perf-baseline.json'],
              reason: 'perf-baseline-bot',
            },
          ],
        }),
      );
      const config = loadAntiTamperConfig({ configFile: configPath });

      expect(isProtectedGatePath('scripts/verify-docs.ts', config)).toBe(true);
      expect(isProtectedGatePath('scripts/e2e/smoke.mjs', config)).toBe(true);

      const botOk = evaluateAntiTamper({
        changedPaths: ['config/perf-baseline.json'],
        eventName: 'pull_request',
        author: 'github-actions[bot]',
        headRef: 'chore/perf-baseline-sync',
        config,
      });
      expect(botOk.ok).toBe(true);
      expect(botOk.bypassed).toBe(true);
      expect(botOk.bypassReason).toBe('perf-baseline-bot');

      const botBlockedOtherFile = evaluateAntiTamper({
        changedPaths: ['config/perf-baseline.json', '.github/workflows/ci.yml'],
        eventName: 'pull_request',
        author: 'github-actions[bot]',
        headRef: 'chore/perf-baseline-sync',
        config,
      });
      expect(botBlockedOtherFile.ok).toBe(false);

      // branchPrefix exemption (e.g. dependabot[bot] npm bumps) stays fail-closed on author, prefix, and paths.
      const prefixConfigPath = join(root, 'anti-tamper-prefix.json');
      writeFileSync(
        prefixConfigPath,
        JSON.stringify({
          exact: ['package.json', 'pnpm-lock.yaml'],
          botExemptions: [
            {
              author: 'dependabot[bot]',
              branchPrefix: 'dependabot/npm_and_yarn/',
              paths: ['package.json', 'pnpm-lock.yaml'],
              reason: 'dependabot-npm-lockfile',
            },
            {
              author: 'dependabot[bot]',
              branch: '   ',
              branchPrefix: '',
              paths: ['.github/workflows/ci.yml'],
              reason: 'invalid-empty-matcher',
            },
          ],
        }),
      );
      const prefixConfig = loadAntiTamperConfig({ configFile: prefixConfigPath });
      expect(prefixConfig.botExemptions).toHaveLength(1);

      const depOk = evaluateAntiTamper({
        changedPaths: ['package.json', 'pnpm-lock.yaml'],
        eventName: 'pull_request',
        author: 'dependabot[bot]',
        headRef: 'dependabot/npm_and_yarn/vite-8.4.6',
        config: prefixConfig,
      });
      expect(depOk.ok).toBe(true);
      expect(depOk.bypassed).toBe(true);
      expect(depOk.bypassReason).toBe('dependabot-npm-lockfile');

      expect(
        evaluateAntiTamper({
          changedPaths: ['package.json'],
          eventName: 'pull_request',
          author: 'alice',
          headRef: 'dependabot/npm_and_yarn/vite-8.4.6',
          config: prefixConfig,
        }).ok,
      ).toBe(false);

      expect(
        evaluateAntiTamper({
          changedPaths: ['package.json'],
          eventName: 'pull_request',
          author: 'dependabot[bot]',
          headRef: 'dependabot/github_actions/actions-checkout-7',
          config: prefixConfig,
        }).ok,
      ).toBe(false);

      expect(
        evaluateAntiTamper({
          changedPaths: ['package.json', '.github/workflows/ci.yml'],
          eventName: 'pull_request',
          author: 'dependabot[bot]',
          headRef: 'dependabot/npm_and_yarn/vite-8.4.6',
          config: prefixConfig,
        }).ok,
      ).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('parseLabels and parseCliArgs', () => {
  it('parses label string and object arrays', () => {
    expect(parseLabels('["allow-gate-edit", {"name": "ci"}]')).toEqual(['allow-gate-edit', 'ci']);
    expect(parseLabels('')).toEqual([]);
    expect(() => parseLabels('{}')).toThrow(/JSON array/);
  });

  it('parses all supported CLI flags', () => {
    const args = parseCliArgs([
      '--base',
      'origin/main',
      '--repo',
      '.',
      '--protected-paths',
      'config/a.json,scripts/ci/',
      '--labels-json',
      '["allow-gate-edit"]',
      '--author',
      'alice',
      '--head-ref',
      'feat/demo',
    ]);
    expect(args.base).toBe('origin/main');
    expect(args.protectedPaths).toBe('config/a.json,scripts/ci/');
    expect(args.labelsJson).toBe('["allow-gate-edit"]');
    expect(args.author).toBe('alice');
    expect(args.headRef).toBe('feat/demo');
  });

  it('parses human-vs-bot dual-track CLI flags', () => {
    const args = parseCliArgs([
      '--author',
      '3y3y3y-huaiji',
      '--author-association',
      'OWNER',
      '--agent-bots',
      'custom-bot',
    ]);
    expect(args.authorAssociation).toBe('OWNER');
    expect(args.agentBots).toBe('custom-bot');
  });
});

describe('human-vs-bot dual-track anti-tamper', () => {
  it('allows trusted humans to edit non-workflow everyday configs while still hard-locking workflows/actions', () => {
    const ownerTsconfig = evaluateAntiTamper({
      changedPaths: ['tsconfig.json', 'eslint.config.mjs'],
      eventName: 'pull_request',
      author: '3y3y3y-huaiji',
      authorAssociation: 'OWNER',
    });
    expect(ownerTsconfig.ok).toBe(true);
    expect(ownerTsconfig.bypassed).toBe(true);
    expect(ownerTsconfig.bypassReason).toBe('trusted-human-non-workflow:owner');

    const ownerWorkflow = evaluateAntiTamper({
      changedPaths: ['.github/workflows/ci.yml'],
      eventName: 'pull_request',
      author: '3y3y3y-huaiji',
      authorAssociation: 'OWNER',
    });
    expect(ownerWorkflow.ok).toBe(false);

    const ownerAction = evaluateAntiTamper({
      changedPaths: ['tsconfig.json', '.github/actions/pr-governance/action.yml'],
      eventName: 'pull_request',
      author: '3y3y3y-huaiji',
      authorAssociation: 'MEMBER',
    });
    expect(ownerAction.ok).toBe(false);
  });

  it('keeps full anti-tamper lock on agent bots, external contributors, and missing authorAssociation', () => {
    for (const sample of [
      { author: 'qedium-agent[bot]', authorAssociation: 'OWNER' },
      { author: 'androidpoeple-agent-bot', authorAssociation: 'COLLABORATOR' },
      { author: 'external-alice', authorAssociation: 'FIRST_TIME_CONTRIBUTOR' },
      { author: 'external-alice', authorAssociation: '' },
      { author: '', authorAssociation: 'OWNER' },
    ]) {
      const verdict = evaluateAntiTamper({
        changedPaths: ['tsconfig.json'],
        eventName: 'pull_request',
        ...sample,
      });
      expect(verdict.ok, JSON.stringify(sample)).toBe(false);
    }
  });
});
