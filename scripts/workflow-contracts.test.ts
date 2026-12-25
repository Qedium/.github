import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const WORKFLOWS_DIR = join(process.cwd(), '.github', 'workflows');
const WORKFLOW_TEMPLATES_DIR = join(process.cwd(), 'workflow-templates');

function readWorkflow(name: string): string {
  return readFileSync(join(WORKFLOWS_DIR, name), 'utf8');
}

function readWorkflowTemplate(name: string): string {
  return readFileSync(join(WORKFLOW_TEMPLATES_DIR, name), 'utf8');
}

describe('control-plane workflow security & PR-only contracts', () => {
  it('org-sync.yml opens/updates a PR on chore/org-profile-sync using QEDIUM_ORG_SYNC_TOKEN instead of pushing directly to main', () => {
    const content = readWorkflow('org-sync.yml');
    expect(content).toMatch(/^permissions:\s*\n\s+contents:\s*read\b/m);
    expect(content).toContain('SYNC_BRANCH="chore/org-profile-sync"');
    expect(content).toContain('secrets.QEDIUM_ORG_SYNC_TOKEN');
    expect(content).toContain('gh pr create');
    expect(content).toContain('gh pr merge --auto --squash');
    expect(content).not.toMatch(/git\b[^\n]*\bpush\s*$/m);
    expect(content).not.toMatch(/git\b[^\n]*\bpush\b[^\n]*\borigin\s+main\b/);
  });

  it('sponsors.yml opens/updates a PR on chore/sponsors-sync using QEDIUM_ORG_SYNC_TOKEN instead of pushing directly to main', () => {
    const content = readWorkflow('sponsors.yml');
    expect(content).toMatch(/^permissions:\s*\{\}/m);
    expect(content).toContain('SYNC_BRANCH="chore/sponsors-sync"');
    expect(content).toContain('secrets.QEDIUM_ORG_SYNC_TOKEN');
    expect(content).toContain('gh pr create');
    expect(content).toContain('gh pr merge --auto --squash');
    expect(content).not.toMatch(/git\b[^\n]*\bpush\s*$/m);
    expect(content).not.toMatch(/git\b[^\n]*\bpush\b[^\n]*\borigin\s+main\b/);
  });

  it('sync-cross-repo-pins.yml never pushes directly to main and runs on fixed nightly schedule', () => {
    const content = readWorkflow('sync-cross-repo-pins.yml');
    expect(content).not.toMatch(/git\b[^\n]*\bpush\b[^\n]*\bmain\b/);
    expect(content).toContain("cron: '0 19 * * *'");
    expect(content).toContain('workflow_dispatch:');
    expect(content).not.toContain('repository_dispatch:');
    expect(content).not.toMatch(/^\s{2}push:/m);
    expect(content).not.toContain('17 */6 * * *');
  });

  it('ci.yml runs zizmor workflow security audit via SHA-pinned setup-uv', () => {
    const content = readWorkflow('ci.yml');
    expect(content).toMatch(/uses:\s*astral-sh\/setup-uv@[0-9a-f]{40}\b/);
    expect(content).toMatch(/zizmor==\d+\.\d+\.\d+/);
    expect(content).toContain('.github/workflows');
    expect(content).toContain('.github/actions');
  });

  it('auto-merge.yml evaluates Blocked by / Depends on refs, defaults require_ready_issue to false, and supports --disable-auto revocation', () => {
    const content = readWorkflow('auto-merge.yml');
    expect(content).toContain('--parse-blocking-refs');
    expect(content).toContain('blockingRefs');
    expect(content).toContain('--disable-auto');
    expect(content).toMatch(/require_ready_issue:[\s\S]*?default:\s*false\b/);
    expect(content).toContain('requireReadyIssue: process.env.REQUIRE_READY === "true"');
  });

  it('_reusable-domino-leaf-batch.yml invokes Domino v3 scripts with immutable SHA pin, TOCTOU head check, and --force-with-lease', () => {
    const content = readWorkflow('_reusable-domino-leaf-batch.yml');
    expect(content).not.toContain('pull_request_target');
    expect(content).toContain('control_plane_ref:');
    expect(content).toContain('scripts/domino-leaf-batch.ts');
    expect(content).toContain('scripts/pr-refresh-policy.ts');
    expect(content).toContain('--verify-heads');
    expect(content).toContain('--force-with-lease');
    expect(content).toContain('persist-credentials: false');
    const usesLines = [...content.matchAll(/^\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1] ?? '');
    expect(usesLines.length).toBeGreaterThan(0);
    for (const target of usesLines) {
      expect(target).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it('self-auto-merge.yml runs pull_request (same-repo only, never pull_request_target) with sparse-checkout from main, paginated files, controlPlaneSafeOnly, and pinned SHAs', () => {
    const content = readWorkflow('self-auto-merge.yml');
    expect(content).toContain('pull_request:');
    expect(content).not.toContain('pull_request_target');
    expect(content).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(content).toMatch(/^permissions:\s*\n\s+contents:\s*read\b/m);
    expect(content).toContain('sparse-checkout: scripts/auto-merge-policy.ts');
    expect(content).toContain('ref: main');
    expect(content).toContain('persist-credentials: false');
    expect(content).toContain('gh api --paginate');
    expect(content).toContain('gh pr diff');
    expect(content).toContain('testDiff');
    expect(content).toContain('controlPlaneSafeOnly: true');
    expect(content).toContain('requireReadyIssue: false');
    expect(content).toContain('--disable-auto');
    const usesLines = [...content.matchAll(/^\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1] ?? '');
    expect(usesLines.length).toBeGreaterThan(0);
    for (const target of usesLines) {
      expect(target).toMatch(/^[^@]+@[0-9a-f]{40}$/);
    }
  });

  it('ci-refresh-open-prs.yml omits callee concurrency to avoid caller deadlock, enforces 40-char SHA control_plane_ref, preserves permissions, runs cycle detection, and schedules Domino v2 batches', () => {
    const content = readWorkflow('ci-refresh-open-prs.yml');
    expect(content).not.toMatch(/^\s*concurrency:\s*$/m);
    expect(content).toMatch(
      /control_plane_ref:\s*\n(?:\s+description:[^\n]*\n)\s+required:\s*true\b/,
    );
    expect(content).not.toMatch(/control_plane_ref:[\s\S]*?default:\s*main/);
    expect(content).toContain('Validate control_plane_ref is an immutable 40-char SHA');
    expect(content).toContain('^[0-9a-f]{40}$');
    expect(content).toMatch(/^\s{2}contents:\s*read$/m);
    expect(content).toMatch(/^\s{2}pull-requests:\s*write$/m);
    expect(content).toMatch(/^\s{2}actions:\s*write$/m);
    expect(content).not.toMatch(/^\s{2}contents:\s*write$/m);
    expect(content).toContain(
      '--json number,headRefName,headRefOid,isCrossRepository,isDraft,mergeable,labels,body',
    );
    expect(content).toContain('--detect-cycles');
    expect(content).toContain('gh pr ready --undo');
    expect(content).toContain('--schedule-domino');
    expect(content).toContain('.github/ci-routes.json');
    expect(content).toContain('statusCheckRollup');
    expect(content).not.toContain('pull_request_target');
    const usesLines = [...content.matchAll(/^\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1] ?? '');
    expect(usesLines.length).toBeGreaterThan(0);
    for (const target of usesLines) {
      expect(target).toMatch(/^[^@]+@[0-9a-f]{40}$/);
    }
  });

  it('biweekly-arch-drift-audit.yml is read-only, scheduled biweekly, and SHA-pinned', () => {
    const content = readWorkflow('biweekly-arch-drift-audit.yml');
    expect(content).toContain("cron: '0 3 1,15 * *'");
    expect(content).toContain('workflow_dispatch:');
    expect(content).toMatch(/^permissions:\s*\n\s+contents:\s*read\b/m);
    expect(content).toContain('scripts/arch-drift-audit.ts');
    expect(content).toContain('$GITHUB_STEP_SUMMARY');
    const usesLines = [...content.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1] ?? '');
    expect(usesLines.length).toBeGreaterThan(0);
    for (const target of usesLines) {
      if (target.startsWith('./')) continue;
      expect(target).toMatch(/^[^@]+@[0-9a-f]{40}$/);
    }
  });

  it('pr-governance composite action pins actions to 40-char SHAs and invokes central org governance scripts', () => {
    const content = readFileSync(
      join(process.cwd(), '.github', 'actions', 'pr-governance', 'action.yml'),
      'utf8',
    );
    expect(content).toContain("using: 'composite'");
    expect(content).toContain('scripts/check-pr-body.ts');
    expect(content).toContain('scripts/check-actions-runtime.ts');
    expect(content).toContain('scripts/check-anti-tamper.ts');
    expect(content).toContain('scripts/pr-refresh-policy.ts');
    expect(content).toContain('--check-freshness');
    const usesLines = [...content.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1] ?? '');
    expect(usesLines.length).toBeGreaterThan(0);
    for (const target of usesLines) {
      expect(target).toMatch(/^[^@]+@[0-9a-f]{40}$/);
    }
  });
});

describe('pr-diff workflow_run trust-boundary hardening (pure API, zero checkout)', () => {
  it('_reusable-pr-comment.yml never consumes untrusted artifacts and resolves PRs via workflow_run head_sha API', () => {
    const content = readWorkflow('_reusable-pr-comment.yml');
    expect(content).not.toContain('download-artifact');
    expect(content).not.toContain('pr_number.txt');
    expect(content).not.toContain('pr-diff-report.json');
    expect(content).not.toContain('--artifact-dir');
    expect(content).not.toContain('--pr-number-file');
    expect(content).not.toContain('--report-file');
    expect(content).not.toContain('pull_request_target');
    expect(content).toContain('workflow_run_id');
    expect(content).toContain('head_sha');
    expect(content).toContain('--workflow-run-id');
    expect(content).toContain('--head-sha');
    expect(content).toContain('scripts/lib/pr-diff-policy.ts');
    expect(content).toMatch(/repository:\s*Qedium\/\.github/);
    expect(content).toMatch(/^\s{2}contents:\s*read$/m);
    expect(content).toMatch(/^\s{2}issues:\s*write$/m);
    expect(content).toMatch(/^\s{2}pull-requests:\s*write$/m);
    expect(content).not.toMatch(/^\s{2}contents:\s*write$/m);
  });

  it('reusable PR comment workflow pins all third-party actions to 40-char SHAs and checks out only the control plane', () => {
    const content = readWorkflow('_reusable-pr-comment.yml');
    const usesLines = [...content.matchAll(/^\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1] ?? '');
    expect(usesLines.length).toBeGreaterThan(0);
    for (const target of usesLines) {
      expect(target).toMatch(/^[^@]+@[0-9a-f]{40}$/);
    }
    const checkoutBlocks = content.split('uses: actions/checkout').slice(1);
    expect(checkoutBlocks.length).toBe(1);
    expect(checkoutBlocks[0]).toContain('persist-credentials: false');
    expect(checkoutBlocks[0]).toContain('repository: Qedium/.github');
  });

  it('workflow templates provide a zero-checkout producer and SHA-pinned pure-API consumer for downstream repos', () => {
    const producer = readWorkflowTemplate('pr-diff-summary.yml');
    const consumer = readWorkflowTemplate('pr-diff-comment.yml');

    expect(producer).not.toContain('actions/checkout');
    expect(producer).not.toContain('run: node');
    expect(producer).not.toContain('pull_request_target');
    expect(producer).toMatch(/^\s{2}contents:\s*read$/m);

    expect(consumer).not.toContain('actions/checkout');
    expect(consumer).not.toContain('pull_request_target');
    expect(consumer).toContain('workflow_run');
    expect(consumer).toContain('workflow_run_id: ${{ github.event.workflow_run.id }}');
    expect(consumer).toContain('head_sha: ${{ github.event.workflow_run.head_sha }}');
    expect(consumer).toMatch(
      /uses:\s*Qedium\/\.github\/\.github\/workflows\/_reusable-pr-comment\.yml@[0-9a-f]{40}\b/,
    );
    expect(consumer).toMatch(/control_plane_ref:\s*'?[0-9a-f]{40}'?/);
    expect(consumer).toMatch(/^\s{2}contents:\s*read$/m);
    expect(consumer).toMatch(/^\s{2}issues:\s*write$/m);
    expect(consumer).toMatch(/^\s{2}pull-requests:\s*write$/m);
    expect(consumer).not.toMatch(/^\s{2}contents:\s*write$/m);
  });
});
