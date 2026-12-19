#!/usr/bin/env node
/**
 * Biweekly architecture drift & human-review rate audit (zero-dep, Node 24+ native TS).
 *
 * Computes:
 *   1. Human-review rate (`review:deep` / `impact:tcb` / `human:architecture` / `needs-human-review`)
 *      against target (<2%) and escalation threshold (>5%).
 *   2. Potential false-positive candidates for biweekly allowlist tuning (docs/test-only or small diffs).
 *   3. Architecture drift signals: repeatedly touched core files, oversized PR churn, and stale
 *      `status:in-progress` / `human:architecture` locks (>7 days).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const HUMAN_GATE_LABELS: readonly string[] = Object.freeze([
  'review:deep',
  'impact:tcb',
  'human:architecture',
  'needs-human-review',
]);

export const STALE_LOCK_LABELS: readonly string[] = Object.freeze([
  'status:in-progress',
  'human:architecture',
]);

const DAY_MS = 24 * 60 * 60 * 1000;

export interface AuditLabelLike {
  readonly name: string;
}

export type AuditLabelInput = string | AuditLabelLike;

export interface AuditPullRequest {
  readonly number: number;
  readonly title: string;
  readonly mergedAt: string;
  readonly labels?: readonly AuditLabelInput[];
  readonly filesChanged?: readonly string[];
  readonly additions?: number;
  readonly deletions?: number;
  readonly url?: string;
}

export interface AuditIssue {
  readonly number: number;
  readonly title: string;
  readonly labels?: readonly AuditLabelInput[];
  readonly updatedAt?: string;
  readonly createdAt?: string;
  readonly url?: string;
}

export interface AuditThresholds {
  readonly windowDays: number;
  readonly targetHumanReviewRate: number;
  readonly alertHumanReviewRate: number;
  readonly falsePositiveMaxChurn: number;
  readonly coreFileTouchThreshold: number;
  readonly oversizedPrChurn: number;
  readonly staleLockDays: number;
}

export const DEFAULT_AUDIT_THRESHOLDS: Readonly<AuditThresholds> = Object.freeze({
  windowDays: 14,
  targetHumanReviewRate: 0.02,
  alertHumanReviewRate: 0.05,
  falsePositiveMaxChurn: 80,
  coreFileTouchThreshold: 3,
  oversizedPrChurn: 500,
  staleLockDays: 7,
});

export interface HumanReviewAuditSummary {
  readonly totalMergedPrs: number;
  readonly humanGatedPrs: number;
  readonly humanReviewRate: number;
  readonly status: 'empty' | 'healthy' | 'watch' | 'alert';
}

export interface FalsePositiveCandidate {
  readonly number: number;
  readonly title: string;
  readonly matchedLabels: readonly string[];
  readonly reason: string;
  readonly totalChurn: number;
  readonly fileCount: number;
  readonly url?: string;
}

export interface CoreFileHotspot {
  readonly path: string;
  readonly touchCount: number;
}

export interface OversizedPrSignal {
  readonly number: number;
  readonly title: string;
  readonly totalChurn: number;
  readonly fileCount: number;
  readonly url?: string;
}

export interface StaleLockSignal {
  readonly number: number;
  readonly title: string;
  readonly labels: readonly string[];
  readonly ageDays: number;
  readonly url?: string;
}

export interface ArchDriftReport {
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly windowDays: number;
  readonly thresholds: Readonly<AuditThresholds>;
  readonly humanReview: HumanReviewAuditSummary;
  readonly falsePositiveCandidates: readonly FalsePositiveCandidate[];
  readonly driftSignals: {
    readonly coreFileHotspots: readonly CoreFileHotspot[];
    readonly oversizedPrs: readonly OversizedPrSignal[];
    readonly staleLocks: readonly StaleLockSignal[];
  };
}

export interface AuditInput {
  readonly pullRequests: readonly AuditPullRequest[];
  readonly issues: readonly AuditIssue[];
  readonly now?: Date | string;
  readonly thresholds?: Partial<AuditThresholds>;
}

const normalizeLabels = (labels?: readonly AuditLabelInput[]): string[] => {
  if (!Array.isArray(labels)) return [];
  const out = new Set<string>();
  for (const item of labels) {
    if (typeof item === 'string') {
      const trimmed = item.trim().toLowerCase();
      if (trimmed) out.add(trimmed);
    } else if (item && typeof item === 'object' && typeof item.name === 'string') {
      const trimmed = item.name.trim().toLowerCase();
      if (trimmed) out.add(trimmed);
    }
  }
  return [...out];
};

const isDocOrTestPath = (rawPath: string): boolean => {
  const path = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  if (!path) return false;
  if (path.endsWith('.md') || path.endsWith('.mdx') || path.endsWith('.txt')) return true;
  if (path.startsWith('docs/') || path.startsWith('governance/') || path.startsWith('profile/')) {
    return true;
  }
  if (/(?:^|\/)(?:tests?|__tests__|__mocks__)\//.test(path)) return true;
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)) return true;
  return false;
};

const LOW_RISK_TITLE_RE = /^(?:docs|test|tests|refactor|chore|style)(?:\([^)]+\))?!?:/i;

const resolveNow = (now?: Date | string): Date => {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now;
  if (typeof now === 'string' && now.trim()) {
    const parsed = new Date(now.trim());
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
};

export function auditArchitectureDrift(input: AuditInput): ArchDriftReport {
  const thresholds: AuditThresholds = {
    windowDays: input.thresholds?.windowDays ?? DEFAULT_AUDIT_THRESHOLDS.windowDays,
    targetHumanReviewRate:
      input.thresholds?.targetHumanReviewRate ?? DEFAULT_AUDIT_THRESHOLDS.targetHumanReviewRate,
    alertHumanReviewRate:
      input.thresholds?.alertHumanReviewRate ?? DEFAULT_AUDIT_THRESHOLDS.alertHumanReviewRate,
    falsePositiveMaxChurn:
      input.thresholds?.falsePositiveMaxChurn ?? DEFAULT_AUDIT_THRESHOLDS.falsePositiveMaxChurn,
    coreFileTouchThreshold:
      input.thresholds?.coreFileTouchThreshold ?? DEFAULT_AUDIT_THRESHOLDS.coreFileTouchThreshold,
    oversizedPrChurn:
      input.thresholds?.oversizedPrChurn ?? DEFAULT_AUDIT_THRESHOLDS.oversizedPrChurn,
    staleLockDays: input.thresholds?.staleLockDays ?? DEFAULT_AUDIT_THRESHOLDS.staleLockDays,
  };

  const endDate = resolveNow(input.now);
  const startMs = endDate.getTime() - thresholds.windowDays * DAY_MS;
  const endMs = endDate.getTime();
  const humanGateSet = new Set(HUMAN_GATE_LABELS);
  const staleLockSet = new Set(STALE_LOCK_LABELS);

  const inWindowPrs = input.pullRequests.filter((pr) => {
    const mergedMs = Date.parse(pr.mergedAt);
    return Number.isFinite(mergedMs) && mergedMs >= startMs && mergedMs <= endMs;
  });

  let humanGatedPrs = 0;
  const falsePositiveCandidates: FalsePositiveCandidate[] = [];
  const fileTouchCounts = new Map<string, number>();
  const oversizedPrs: OversizedPrSignal[] = [];

  for (const pr of inWindowPrs) {
    const labels = normalizeLabels(pr.labels);
    const matchedLabels = labels.filter((label) => humanGateSet.has(label));
    const files = (pr.filesChanged ?? []).map((f) => f.trim()).filter(Boolean);
    const uniqueFiles = [...new Set(files)];
    const totalChurn = Math.max(0, pr.additions ?? 0) + Math.max(0, pr.deletions ?? 0);

    for (const file of uniqueFiles) {
      fileTouchCounts.set(file, (fileTouchCounts.get(file) ?? 0) + 1);
    }

    if (totalChurn >= thresholds.oversizedPrChurn) {
      oversizedPrs.push({
        number: pr.number,
        title: pr.title,
        totalChurn,
        fileCount: uniqueFiles.length,
        ...(pr.url ? { url: pr.url } : {}),
      });
    }

    if (matchedLabels.length > 0) {
      humanGatedPrs += 1;
      const allDocsOrTests = uniqueFiles.length > 0 && uniqueFiles.every(isDocOrTestPath);
      const isSmallDiff = totalChurn > 0 && totalChurn <= thresholds.falsePositiveMaxChurn;
      const hasLowRiskTitle = LOW_RISK_TITLE_RE.test(pr.title);

      let reason = '';
      if (allDocsOrTests) {
        reason = 'docs/tests-only diff labeled for human review';
      } else if (hasLowRiskTitle && isSmallDiff) {
        reason = `low-risk conventional type with small diff (${totalChurn} lines)`;
      } else if (isSmallDiff && uniqueFiles.length > 0 && uniqueFiles.length <= 3) {
        reason = `small localized diff (${totalChurn} lines across ${uniqueFiles.length} file(s))`;
      }

      if (reason) {
        falsePositiveCandidates.push({
          number: pr.number,
          title: pr.title,
          matchedLabels,
          reason,
          totalChurn,
          fileCount: uniqueFiles.length,
          ...(pr.url ? { url: pr.url } : {}),
        });
      }
    }
  }

  const totalMergedPrs = inWindowPrs.length;
  const humanReviewRate = totalMergedPrs === 0 ? 0 : humanGatedPrs / totalMergedPrs;
  const status: HumanReviewAuditSummary['status'] =
    totalMergedPrs === 0
      ? 'empty'
      : humanReviewRate > thresholds.alertHumanReviewRate
        ? 'alert'
        : humanReviewRate < thresholds.targetHumanReviewRate
          ? 'healthy'
          : 'watch';

  const coreFileHotspots: CoreFileHotspot[] = [...fileTouchCounts.entries()]
    .filter(([, count]) => count >= thresholds.coreFileTouchThreshold)
    .map(([path, touchCount]) => ({ path, touchCount }))
    .sort((a, b) => b.touchCount - a.touchCount || a.path.localeCompare(b.path));

  oversizedPrs.sort((a, b) => b.totalChurn - a.totalChurn || a.number - b.number);

  const staleLocks: StaleLockSignal[] = [];
  for (const issue of input.issues) {
    const labels = normalizeLabels(issue.labels);
    const matchedLockLabels = labels.filter((label) => staleLockSet.has(label));
    if (matchedLockLabels.length === 0) continue;
    const refTimestamp = issue.updatedAt ?? issue.createdAt;
    if (!refTimestamp) continue;
    const refMs = Date.parse(refTimestamp);
    if (!Number.isFinite(refMs)) continue;
    const ageDays = (endMs - refMs) / DAY_MS;
    if (ageDays > thresholds.staleLockDays) {
      staleLocks.push({
        number: issue.number,
        title: issue.title,
        labels: matchedLockLabels,
        ageDays: Math.floor(ageDays * 10) / 10,
        ...(issue.url ? { url: issue.url } : {}),
      });
    }
  }
  staleLocks.sort((a, b) => b.ageDays - a.ageDays || a.number - b.number);

  return {
    windowStart: new Date(startMs).toISOString(),
    windowEnd: endDate.toISOString(),
    windowDays: thresholds.windowDays,
    thresholds,
    humanReview: {
      totalMergedPrs,
      humanGatedPrs,
      humanReviewRate,
      status,
    },
    falsePositiveCandidates,
    driftSignals: {
      coreFileHotspots,
      oversizedPrs,
      staleLocks,
    },
  };
}

const fmtPct = (rate: number): string => `${(rate * 100).toFixed(2)}%`;

export function renderArchDriftMarkdown(report: ArchDriftReport): string {
  const statusBadge: Record<HumanReviewAuditSummary['status'], string> = {
    empty: 'NO_DATA (0 merged PRs)',
    healthy: 'HEALTHY (<2% target)',
    watch: 'WATCH (2%-5% band)',
    alert: 'ALERT (>5% escalation)',
  };

  const lines: string[] = [
    `## Biweekly Architecture Drift & Human-Review Rate Audit (${report.windowDays}d)`,
    '',
    `- Window: \`${report.windowStart}\` → \`${report.windowEnd}\``,
    `- Status: **${statusBadge[report.humanReview.status]}**`,
    `- Human-gated PRs: **${report.humanReview.humanGatedPrs} / ${report.humanReview.totalMergedPrs}** (${fmtPct(report.humanReview.humanReviewRate)})`,
    `- Target: \`< ${fmtPct(report.thresholds.targetHumanReviewRate)}\` | Escalation threshold: \`> ${fmtPct(report.thresholds.alertHumanReviewRate)}\``,
    '',
    '### Potential False-Positive Candidates (Whitelist Tuning)',
    '',
  ];

  if (report.falsePositiveCandidates.length === 0) {
    lines.push('- None detected in this window.');
  } else {
    for (const candidate of report.falsePositiveCandidates) {
      const ref = candidate.url
        ? `[#${candidate.number}](${candidate.url})`
        : `#${candidate.number}`;
      lines.push(
        `- ${ref} ${candidate.title} — labels: \`${candidate.matchedLabels.join(', ')}\` (${candidate.reason})`,
      );
    }
  }

  lines.push('', '### Architecture Drift Signals', '');

  lines.push(
    `**Core File Hotspots (≥${report.thresholds.coreFileTouchThreshold} PR touches)**`,
    '',
  );
  if (report.driftSignals.coreFileHotspots.length === 0) {
    lines.push('- None detected.');
  } else {
    for (const hotspot of report.driftSignals.coreFileHotspots) {
      lines.push(`- \`${hotspot.path}\`: ${hotspot.touchCount} PRs`);
    }
  }

  lines.push('', `**Oversized PR Churn (≥${report.thresholds.oversizedPrChurn} lines)**`, '');
  if (report.driftSignals.oversizedPrs.length === 0) {
    lines.push('- None detected.');
  } else {
    for (const pr of report.driftSignals.oversizedPrs) {
      const ref = pr.url ? `[#${pr.number}](${pr.url})` : `#${pr.number}`;
      lines.push(`- ${ref} ${pr.title}: ${pr.totalChurn} lines (${pr.fileCount} files)`);
    }
  }

  lines.push('', `**Stale Locks (>${report.thresholds.staleLockDays} days)**`, '');
  if (report.driftSignals.staleLocks.length === 0) {
    lines.push('- None detected.');
  } else {
    for (const lock of report.driftSignals.staleLocks) {
      const ref = lock.url ? `[#${lock.number}](${lock.url})` : `#${lock.number}`;
      lines.push(
        `- ${ref} ${lock.title}: \`${lock.labels.join(', ')}\` stale for ${lock.ageDays} days`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

const readArg = (argv: readonly string[], flag: string): string => {
  const idx = argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < argv.length) {
    return argv[idx + 1] ?? '';
  }
  return '';
};

const isDirectExecution = (): boolean => {
  const entry = process.argv[1];
  return Boolean(entry && import.meta.url === pathToFileURL(resolve(entry)).href);
};

if (isDirectExecution()) {
  const argv = process.argv.slice(2);
  const inputPath = readArg(argv, '--input');
  const format = (readArg(argv, '--format') || 'markdown').toLowerCase();
  const nowArg = readArg(argv, '--now');
  const windowArg = readArg(argv, '--window-days');

  if (!inputPath) {
    process.stderr.write(
      'Usage: node scripts/arch-drift-audit.ts --input <metrics.json> [--format markdown|json] [--now <iso>] [--window-days <n>]\n',
    );
    process.exit(1);
  }

  const raw = readFileSync(resolve(inputPath), 'utf8');
  const parsed = JSON.parse(raw) as {
    pullRequests?: readonly AuditPullRequest[];
    issues?: readonly AuditIssue[];
  };
  const windowDays = windowArg ? Number(windowArg) : undefined;
  const report = auditArchitectureDrift({
    pullRequests: Array.isArray(parsed.pullRequests) ? parsed.pullRequests : [],
    issues: Array.isArray(parsed.issues) ? parsed.issues : [],
    ...(nowArg ? { now: nowArg } : {}),
    ...(windowDays && Number.isFinite(windowDays) && windowDays > 0
      ? { thresholds: { windowDays } }
      : {}),
  });

  if (format === 'json') {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(renderArchDriftMarkdown(report));
  }
}
