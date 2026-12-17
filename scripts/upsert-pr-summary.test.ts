import { describe, expect, it } from 'vitest';
import type { OrgLabelSpec } from './sync-agent-labels.ts';
import {
  computeManagedLabelDiff,
  DEFAULT_SUMMARY_MARKER,
  enforceExclusivePrefix,
  extractAllowlistedReportLabels,
  MANAGED_PR_LABELS,
  parsePrNumber,
  resolveAllowedLabelMap,
  resolveWithinArtifact,
  upsertPrSummaryAndLabels,
  validateSummaryMarkdown,
  type PrCommentRecord,
  type PrSummaryApiClient,
} from './upsert-pr-summary.ts';

class MockPrSummaryClient implements PrSummaryApiClient {
  comments: PrCommentRecord[] = [];
  labels = new Set<string>();
  ensured: string[] = [];
  nextId = 100;

  async listIssueComments(): Promise<readonly PrCommentRecord[]> {
    return [...this.comments];
  }

  async createIssueComment(_repo: string, _prNumber: number, body: string): Promise<number> {
    const id = this.nextId;
    this.nextId += 1;
    this.comments.push({ id, body });
    return id;
  }

  async updateIssueComment(_repo: string, commentId: number, body: string): Promise<void> {
    this.comments = this.comments.map((c) => (c.id === commentId ? { id: c.id, body } : c));
  }

  async getIssueLabels(): Promise<Set<string>> {
    return new Set(this.labels);
  }

  async ensureLabel(_repo: string, spec: OrgLabelSpec): Promise<void> {
    this.ensured.push(spec.name);
  }

  async addLabels(_repo: string, _prNumber: number, labels: readonly string[]): Promise<void> {
    for (const lbl of labels) this.labels.add(lbl);
  }

  async removeLabel(_repo: string, _prNumber: number, label: string): Promise<void> {
    this.labels.delete(label);
  }
}

describe('resolveWithinArtifact path-traversal guard', () => {
  it('resolves safe relative artifact paths and rejects traversal or absolute paths', () => {
    const safe = resolveWithinArtifact('/tmp/artifact-dir', 'nested/pr-summary.md');
    expect(safe).toBe('/tmp/artifact-dir/nested/pr-summary.md');

    expect(() => resolveWithinArtifact('/tmp/artifact-dir', '../secret.txt')).toThrow(
      /escapes artifact directory/,
    );
    expect(() => resolveWithinArtifact('/tmp/artifact-dir', '/etc/passwd')).toThrow(
      /must be relative/,
    );
    expect(() => resolveWithinArtifact('/tmp/artifact-dir', 'a/../../outside.md')).toThrow(
      /escapes artifact directory/,
    );
    expect(() => resolveWithinArtifact('/tmp/artifact-dir', '')).toThrow(/Invalid artifact file/);
  });
});

describe('validation, allowlist, and exclusive-prefix helpers', () => {
  it('validates PR numbers and sticky HTML markers strictly', () => {
    expect(parsePrNumber(' 42 \n')).toBe(42);
    expect(() => parsePrNumber('abc')).toThrow(/Invalid PR number/);
    expect(() => parsePrNumber('0')).toThrow(/Invalid PR number/);

    expect(
      validateSummaryMarkdown(`${DEFAULT_SUMMARY_MARKER}\n### PR Summary`, DEFAULT_SUMMARY_MARKER),
    ).toContain('PR Summary');
    expect(() => validateSummaryMarkdown('### No marker here', DEFAULT_SUMMARY_MARKER)).toThrow(
      /missing required sticky marker/,
    );
    expect(() => validateSummaryMarkdown('body', 'not-an-html-comment')).toThrow(
      /must be an HTML comment/,
    );
  });

  it('resolves allowed-labels CSV while blocking protected labels and enforcing exclusive review:* prefix', () => {
    const map = resolveAllowedLabelMap('review:fast,review:deep,impact:runtime,human:architecture');
    expect([...map.keys()].sort()).toEqual(['impact:runtime', 'review:deep', 'review:fast']);
    expect(map.has('human:architecture')).toBe(false);

    expect(enforceExclusivePrefix(['review:fast', 'review:deep', 'impact:tcb'], 'review:')).toEqual(
      ['review:deep', 'impact:tcb'],
    );
  });

  it('extracts only allowlisted review:* and impact:* labels from pr-diff-report.json', () => {
    expect(MANAGED_PR_LABELS.has('review:deep')).toBe(true);
    expect(MANAGED_PR_LABELS.has('impact:runtime')).toBe(true);
    expect(MANAGED_PR_LABELS.has('human:architecture')).toBe(false);
    expect(MANAGED_PR_LABELS.has('lane:agent-1')).toBe(false);

    const extracted = extractAllowlistedReportLabels({
      labels: {
        all: [
          'review:fast',
          'review:deep',
          'impact:tcb',
          'human:architecture',
          'lane:agent-1',
          'arbitrary:label',
        ],
      },
    });
    expect(extracted).toEqual(['impact:tcb', 'review:deep']);
  });

  it('computes managed label diffs without removing unmanaged labels', () => {
    const diff = computeManagedLabelDiff(
      new Set(['review:fast', 'impact:curriculum', 'human:fast-track', 'lane:agent-2']),
      ['review:deep', 'impact:runtime'],
    );
    expect(diff.toAdd).toEqual(['impact:runtime', 'review:deep']);
    expect(diff.toRemove).toEqual(['impact:curriculum', 'review:fast']);
  });
});

describe('upsertPrSummaryAndLabels', () => {
  it('creates a sticky comment on first run, updates it on subsequent runs, and syncs managed labels', async () => {
    const client = new MockPrSummaryClient();
    client.labels = new Set(['review:fast', 'human:architecture']);

    const first = await upsertPrSummaryAndLabels({
      client,
      repo: 'Qedium/lean-init-ide',
      prNumber: 88,
      summaryMarkdown: `${DEFAULT_SUMMARY_MARKER}\nFirst summary`,
      marker: DEFAULT_SUMMARY_MARKER,
      report: { labels: { all: ['review:deep', 'impact:runtime', 'human:fast-track'] } },
      allowedLabelsCsv: 'review:fast,review:standard,review:deep,impact:runtime',
      exclusivePrefix: 'review:',
    });

    expect(first.action).toBe('created');
    expect(first.commentId).toBe(100);
    expect(first.labelsAdded).toEqual(['impact:runtime', 'review:deep']);
    expect(first.labelsRemoved).toEqual(['review:fast']);
    expect(client.labels).toEqual(new Set(['human:architecture', 'impact:runtime', 'review:deep']));

    const second = await upsertPrSummaryAndLabels({
      client,
      repo: 'Qedium/lean-init-ide',
      prNumber: 88,
      summaryMarkdown: `${DEFAULT_SUMMARY_MARKER}\nUpdated summary`,
      marker: DEFAULT_SUMMARY_MARKER,
      report: { labels: { all: ['review:standard'] } },
    });

    expect(second.action).toBe('updated');
    expect(second.commentId).toBe(100);
    expect(client.comments).toHaveLength(1);
    expect(client.comments[0]?.body).toContain('Updated summary');
    expect(client.labels).toEqual(new Set(['human:architecture', 'review:standard']));
  });
});
