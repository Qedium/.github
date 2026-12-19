import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  auditArchitectureDrift,
  renderArchDriftMarkdown,
  type AuditPullRequest,
} from './arch-drift-audit.ts';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const AUDIT_SCRIPT = resolve(SCRIPT_DIR, 'arch-drift-audit.ts');

const NOW = '2026-12-19T00:00:00.000Z';

function makePr(overrides: Partial<AuditPullRequest> & { number: number }): AuditPullRequest {
  return {
    title: `feat: change ${overrides.number}`,
    mergedAt: '2026-12-15T12:00:00.000Z',
    labels: ['review:fast'],
    filesChanged: [`src/feature-${overrides.number}.ts`],
    additions: 20,
    deletions: 5,
    ...overrides,
  };
}

describe('arch-drift-audit', () => {
  it('handles zero merged PRs cleanly without NaN', () => {
    const report = auditArchitectureDrift({ pullRequests: [], issues: [], now: NOW });
    expect(report.humanReview).toEqual({
      totalMergedPrs: 0,
      humanGatedPrs: 0,
      humanReviewRate: 0,
      status: 'empty',
    });
    expect(report.falsePositiveCandidates).toEqual([]);
    expect(report.driftSignals.coreFileHotspots).toEqual([]);
    expect(report.driftSignals.oversizedPrs).toEqual([]);
    expect(report.driftSignals.staleLocks).toEqual([]);

    const md = renderArchDriftMarkdown(report);
    expect(md).toContain('NO_DATA (0 merged PRs)');
    expect(md).toContain('**0 / 0** (0.00%)');
  });

  it('classifies healthy (<2%), watch (2%-5%), and alert (>5%) human-review rates', () => {
    const healthyPrs = [
      makePr({
        number: 1,
        labels: ['review:deep'],
        filesChanged: ['core/kernel.ts'],
        additions: 150,
        deletions: 40,
      }),
      ...Array.from({ length: 59 }, (_, i) => makePr({ number: i + 2 })),
    ];
    const healthy = auditArchitectureDrift({ pullRequests: healthyPrs, issues: [], now: NOW });
    expect(healthy.humanReview.totalMergedPrs).toBe(60);
    expect(healthy.humanReview.humanGatedPrs).toBe(1);
    expect(healthy.humanReview.humanReviewRate).toBeCloseTo(1 / 60, 6);
    expect(healthy.humanReview.status).toBe('healthy');

    const watchPrs = [
      makePr({ number: 1, labels: [{ name: 'impact:tcb' }] }),
      ...Array.from({ length: 19 }, (_, i) => makePr({ number: i + 2 })),
    ];
    const watch = auditArchitectureDrift({ pullRequests: watchPrs, issues: [], now: NOW });
    expect(watch.humanReview.humanReviewRate).toBeCloseTo(0.05, 6);
    expect(watch.humanReview.status).toBe('watch');

    const alertPrs = [
      makePr({ number: 1, labels: ['human:architecture'] }),
      ...Array.from({ length: 18 }, (_, i) => makePr({ number: i + 2 })),
    ];
    const alert = auditArchitectureDrift({ pullRequests: alertPrs, issues: [], now: NOW });
    expect(alert.humanReview.humanReviewRate).toBeCloseTo(1 / 19, 6);
    expect(alert.humanReview.status).toBe('alert');
    expect(renderArchDriftMarkdown(alert)).toContain('ALERT (>5% escalation)');
  });

  it('excludes merged PRs outside the 14-day audit window', () => {
    const prs = [
      makePr({ number: 1, mergedAt: '2026-12-01T00:00:00.000Z', labels: ['review:deep'] }),
      makePr({ number: 2, mergedAt: '2026-12-10T00:00:00.000Z', labels: ['review:fast'] }),
    ];
    const report = auditArchitectureDrift({ pullRequests: prs, issues: [], now: NOW });
    expect(report.humanReview.totalMergedPrs).toBe(1);
    expect(report.humanReview.humanGatedPrs).toBe(0);
    expect(report.humanReview.status).toBe('healthy');
  });

  it('detects false-positive human-gate candidates without flagging large core diffs', () => {
    const prs = [
      makePr({
        number: 10,
        title: 'docs: update architecture guide',
        labels: ['review:deep'],
        filesChanged: ['docs/architecture.md', 'README.md'],
        additions: 120,
        deletions: 10,
      }),
      makePr({
        number: 11,
        title: 'test: add regression tests',
        labels: ['review:deep'],
        filesChanged: ['scripts/foo.test.ts'],
        additions: 60,
        deletions: 0,
      }),
      makePr({
        number: 12,
        title: 'refactor: rename helper',
        labels: ['impact:tcb'],
        filesChanged: ['src/helper.ts'],
        additions: 15,
        deletions: 10,
      }),
      makePr({
        number: 13,
        title: 'feat: rewrite runtime verifier core',
        labels: ['impact:tcb'],
        filesChanged: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'],
        additions: 220,
        deletions: 90,
      }),
    ];

    const report = auditArchitectureDrift({ pullRequests: prs, issues: [], now: NOW });
    expect(report.humanReview.humanGatedPrs).toBe(4);
    expect(report.falsePositiveCandidates.map((c) => c.number)).toEqual([10, 11, 12]);
    expect(report.falsePositiveCandidates[0]?.reason).toContain('docs/tests-only');
  });

  it('flags core-file hotspots, oversized PR churn, and stale locks > 7 days', () => {
    const prs = [
      makePr({
        number: 1,
        filesChanged: ['scripts/core.ts', 'src/a.ts'],
        additions: 400,
        deletions: 150,
      }),
      makePr({ number: 2, filesChanged: ['scripts/core.ts', 'src/b.ts'] }),
      makePr({ number: 3, filesChanged: ['scripts/core.ts', 'src/c.ts'] }),
    ];
    const issues = [
      {
        number: 101,
        title: 'Stale lane task',
        labels: ['status:in-progress', 'lane:agent-1'],
        updatedAt: '2026-12-08T00:00:00.000Z',
        url: 'https://github.com/Qedium/.github/issues/101',
      },
      {
        number: 102,
        title: 'Stale architecture decision',
        labels: [{ name: 'human:architecture' }],
        createdAt: '2026-12-10T00:00:00.000Z',
      },
      {
        number: 103,
        title: 'Fresh in-progress task',
        labels: ['status:in-progress'],
        updatedAt: '2026-12-17T00:00:00.000Z',
      },
      {
        number: 104,
        title: 'Old unlabeled issue',
        labels: ['enhancement'],
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ];

    const report = auditArchitectureDrift({ pullRequests: prs, issues, now: NOW });
    expect(report.driftSignals.coreFileHotspots).toEqual([
      { path: 'scripts/core.ts', touchCount: 3 },
    ]);
    expect(report.driftSignals.oversizedPrs).toEqual([
      { number: 1, title: 'feat: change 1', totalChurn: 550, fileCount: 2 },
    ]);
    expect(report.driftSignals.staleLocks.map((s) => s.number)).toEqual([101, 102]);
    expect(report.driftSignals.staleLocks[0]?.ageDays).toBe(11);
    expect(report.driftSignals.staleLocks[1]?.ageDays).toBe(9);

    const md = renderArchDriftMarkdown(report);
    expect(md).toContain('`scripts/core.ts`: 3 PRs');
    expect(md).toContain('550 lines (2 files)');
    expect(md).toContain('[#101](https://github.com/Qedium/.github/issues/101)');
  });

  it('supports CLI execution with --input and --format json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arch-drift-cli-'));
    try {
      const inputFile = join(dir, 'metrics.json');
      writeFileSync(
        inputFile,
        JSON.stringify({
          pullRequests: [makePr({ number: 5, labels: ['review:deep'] })],
          issues: [],
        }),
      );
      const proc = spawnSync(
        process.execPath,
        [AUDIT_SCRIPT, '--input', inputFile, '--now', NOW, '--format', 'json'],
        { encoding: 'utf8' },
      );
      expect(proc.status).toBe(0);
      const parsed = JSON.parse(proc.stdout);
      expect(parsed.humanReview.totalMergedPrs).toBe(1);
      expect(parsed.humanReview.humanGatedPrs).toBe(1);
      expect(parsed.humanReview.status).toBe('alert');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
