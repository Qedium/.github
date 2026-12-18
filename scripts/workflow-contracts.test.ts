import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const WORKFLOWS_DIR = join(process.cwd(), '.github', 'workflows');

function readWorkflow(name: string): string {
  return readFileSync(join(WORKFLOWS_DIR, name), 'utf8');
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

  it('sync-cross-repo-pins.yml never pushes directly to main', () => {
    const content = readWorkflow('sync-cross-repo-pins.yml');
    expect(content).not.toMatch(/git\b[^\n]*\bpush\b[^\n]*\bmain\b/);
  });

  it('ci.yml runs zizmor workflow security audit via SHA-pinned setup-uv', () => {
    const content = readWorkflow('ci.yml');
    expect(content).toMatch(/uses:\s*astral-sh\/setup-uv@[0-9a-f]{40}\b/);
    expect(content).toMatch(/zizmor==\d+\.\d+\.\d+/);
    expect(content).toContain('.github/workflows');
    expect(content).toContain('.github/actions');
  });

  it('auto-merge.yml evaluates Blocked by / Depends on refs and supports --disable-auto revocation', () => {
    const content = readWorkflow('auto-merge.yml');
    expect(content).toContain('--parse-blocking-refs');
    expect(content).toContain('blockingRefs');
    expect(content).toContain('--disable-auto');
  });

  it('ci-refresh-open-prs.yml configures concurrency queue lock, passes PR labels, and runs cycle detection converting cycle PRs to Draft', () => {
    const content = readWorkflow('ci-refresh-open-prs.yml');
    expect(content).toMatch(
      /concurrency:\s*\n\s+group:\s*ci-refresh-open-prs-\$\{\{\s*github\.repository\s*\}\}\s*\n\s+cancel-in-progress:\s*false\b/,
    );
    expect(content).toContain(
      '--json number,headRefName,headRefOid,isCrossRepository,isDraft,mergeable,labels,body',
    );
    expect(content).toContain('--detect-cycles');
    expect(content).toContain('gh pr ready --undo');
    expect(content).toContain('--labels-json "$labels_json"');
  });
});
