import { describe, expect, it } from 'vitest';
import type { OrgLabelSpec } from './lib/org-label-catalog.ts';
import {
  classifyPrDiff,
  detectRepoProfile,
  renderPrSummaryMarkdown,
  type PrFileRecord,
} from './lib/pr-diff-policy.ts';
import {
  computeManagedLabelDiff,
  DEFAULT_SUMMARY_MARKER,
  enforceExclusivePrefix,
  extractAllowlistedReportLabels,
  MANAGED_PR_LABELS,
  normalizeHeadSha,
  parseCliArgs,
  parsePrNumber,
  resolveAllowedLabelMap,
  resolveTrustedTargetPr,
  selectTargetPrNumber,
  syncPrDiffSummary,
  upsertPrSummaryAndLabels,
  validateSummaryMarkdown,
  validateWorkflowRun,
  type CommitPullRecord,
  type PrCommentRecord,
  type PrSummaryApiClient,
  type WorkflowRunRecord,
} from './upsert-pr-summary.ts';

const HEAD_SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);

class MockPrSummaryClient implements PrSummaryApiClient {
  readonly commentsByPr = new Map<number, PrCommentRecord[]>();
  readonly labelsByPr = new Map<number, Set<string>>();
  readonly ensured: string[] = [];
  readonly workflowRuns = new Map<number, WorkflowRunRecord>();
  readonly commitPulls = new Map<string, CommitPullRecord[]>();
  readonly filesByPr = new Map<number, PrFileRecord[]>();
  nextId = 100;
  listFilesCalls = 0;

  async listIssueComments(_repo: string, prNumber: number): Promise<readonly PrCommentRecord[]> {
    return [...(this.commentsByPr.get(prNumber) ?? [])];
  }

  async createIssueComment(_repo: string, prNumber: number, body: string): Promise<number> {
    const id = this.nextId;
    this.nextId += 1;
    const list = this.commentsByPr.get(prNumber) ?? [];
    list.push({ id, body });
    this.commentsByPr.set(prNumber, list);
    return id;
  }

  async updateIssueComment(_repo: string, commentId: number, body: string): Promise<void> {
    for (const [prNumber, list] of this.commentsByPr) {
      this.commentsByPr.set(
        prNumber,
        list.map((c) => (c.id === commentId ? { id: c.id, body } : c)),
      );
    }
  }

  async getIssueLabels(_repo: string, prNumber: number): Promise<Set<string>> {
    return new Set(this.labelsByPr.get(prNumber) ?? []);
  }

  async ensureLabel(_repo: string, spec: OrgLabelSpec): Promise<void> {
    this.ensured.push(spec.name);
  }

  async addLabels(_repo: string, prNumber: number, labels: readonly string[]): Promise<void> {
    const set = this.labelsByPr.get(prNumber) ?? new Set<string>();
    for (const lbl of labels) set.add(lbl);
    this.labelsByPr.set(prNumber, set);
  }

  async removeLabel(_repo: string, prNumber: number, label: string): Promise<void> {
    this.labelsByPr.get(prNumber)?.delete(label);
  }

  async getWorkflowRun(_repo: string, runId: number): Promise<WorkflowRunRecord> {
    const run = this.workflowRuns.get(runId);
    if (!run) throw new Error(`workflow run ${runId} not mocked`);
    return run;
  }

  async listCommitPulls(_repo: string, commitSha: string): Promise<readonly CommitPullRecord[]> {
    return [...(this.commitPulls.get(commitSha.toLowerCase()) ?? [])];
  }

  async listPullRequestFiles(_repo: string, prNumber: number): Promise<readonly PrFileRecord[]> {
    this.listFilesCalls += 1;
    return [...(this.filesByPr.get(prNumber) ?? [])];
  }
}

describe('validation, allowlist, and exclusive-prefix helpers', () => {
  it('validates PR numbers, head SHAs, and sticky HTML markers strictly', () => {
    expect(parsePrNumber(' 42 \n')).toBe(42);
    expect(() => parsePrNumber('abc')).toThrow(/Invalid PR number/);
    expect(() => parsePrNumber('0')).toThrow(/Invalid PR number/);

    expect(normalizeHeadSha(` ${HEAD_SHA.toUpperCase()} `)).toBe(HEAD_SHA);
    expect(() => normalizeHeadSha('deadbeef')).toThrow(/Invalid head SHA/);
    expect(() => normalizeHeadSha(`${'g'.repeat(40)}`)).toThrow(/Invalid head SHA/);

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

  it('extracts only allowlisted review:* and impact:* labels from a trusted report', () => {
    expect(MANAGED_PR_LABELS.has('review:deep')).toBe(true);
    expect(MANAGED_PR_LABELS.has('impact:runtime')).toBe(true);
    expect(MANAGED_PR_LABELS.has('human:architecture')).toBe(false);
    expect(MANAGED_PR_LABELS.has('status:in-progress')).toBe(false);

    const extracted = extractAllowlistedReportLabels({
      labels: {
        all: [
          'review:fast',
          'review:deep',
          'impact:tcb',
          'human:architecture',
          'status:in-progress',
          'arbitrary:label',
        ],
      },
    });
    expect(extracted).toEqual(['impact:tcb', 'review:deep']);
  });

  it('computes managed label diffs without removing unmanaged labels', () => {
    const diff = computeManagedLabelDiff(
      new Set(['review:fast', 'impact:curriculum', 'human:fast-track', 'status:in-progress']),
      ['review:deep', 'impact:runtime'],
    );
    expect(diff.toAdd).toEqual(['impact:runtime', 'review:deep']);
    expect(diff.toRemove).toEqual(['impact:curriculum', 'review:fast']);
  });

  it('parses pure-API CLI arguments without any artifact file inputs', () => {
    const args = parseCliArgs([
      '--workflow-run-id',
      '501',
      '--head-sha',
      HEAD_SHA,
      '--marker',
      '<!-- custom -->',
      '--allowed-labels',
      'review:deep,impact:tcb',
    ]);
    expect(args.workflowRunId).toBe('501');
    expect(args.headSha).toBe(HEAD_SHA);
    expect(args.marker).toBe('<!-- custom -->');
    expect(args.allowedLabels).toBe('review:deep,impact:tcb');
    expect('artifactDir' in args).toBe(false);
  });
});

describe('workflow_run trust boundary and head_sha -> PR reverse lookup', () => {
  it('validates workflow_run event, conclusion, repository, and head SHA', () => {
    const base: WorkflowRunRecord = {
      id: 501,
      event: 'pull_request',
      conclusion: 'success',
      headSha: HEAD_SHA,
      repositoryFullName: 'Qedium/lean-init-ide',
    };
    expect(validateWorkflowRun(base, 'Qedium/lean-init-ide')).toBe(HEAD_SHA);
    expect(() => validateWorkflowRun({ ...base, event: 'push' }, 'Qedium/lean-init-ide')).toThrow(
      /unsupported event/,
    );
    expect(() =>
      validateWorkflowRun({ ...base, conclusion: 'failure' }, 'Qedium/lean-init-ide'),
    ).toThrow(/conclusion/);
    expect(() => validateWorkflowRun(base, 'Qedium/lean4-wasm')).toThrow(/different repository/);
    expect(() => validateWorkflowRun({ ...base, headSha: 'bad' }, 'Qedium/lean-init-ide')).toThrow(
      /Invalid head SHA/,
    );
  });

  it('strongly binds head_sha to a unique PR and fails closed on zero/multiple/mismatched PRs', () => {
    expect(selectTargetPrNumber([{ number: 88, headSha: HEAD_SHA }], HEAD_SHA)).toBe(88);
    expect(() => selectTargetPrNumber([], HEAD_SHA)).toThrow(/No pull request found/);
    expect(() =>
      selectTargetPrNumber(
        [
          { number: 88, headSha: HEAD_SHA },
          { number: 89, headSha: HEAD_SHA },
        ],
        HEAD_SHA,
      ),
    ).toThrow(/Ambiguous PR lookup/);
    expect(() => selectTargetPrNumber([{ number: 88, headSha: OTHER_SHA }], HEAD_SHA)).toThrow(
      /No pull request found/,
    );
    expect(() => selectTargetPrNumber([{ number: 88, headSha: HEAD_SHA }], HEAD_SHA, 99)).toThrow(
      /mismatch/,
    );
    expect(selectTargetPrNumber([{ number: 88, headSha: HEAD_SHA }], HEAD_SHA, 88)).toBe(88);
  });

  it('prefers the sole open PR when multiple PRs share head_sha and fails closed on multiple open PRs', () => {
    expect(
      selectTargetPrNumber(
        [
          { number: 41, headSha: HEAD_SHA, state: 'closed' },
          { number: 88, headSha: HEAD_SHA, state: 'open' },
        ],
        HEAD_SHA,
      ),
    ).toBe(88);

    expect(
      selectTargetPrNumber(
        [
          { number: 41, headSha: HEAD_SHA, state: 'closed' },
          { number: 88, headSha: HEAD_SHA, state: 'open' },
        ],
        HEAD_SHA,
        88,
      ),
    ).toBe(88);

    expect(() =>
      selectTargetPrNumber(
        [
          { number: 41, headSha: HEAD_SHA, state: 'closed' },
          { number: 88, headSha: HEAD_SHA, state: 'open' },
        ],
        HEAD_SHA,
        41,
      ),
    ).toThrow(/mismatch/);

    expect(() =>
      selectTargetPrNumber(
        [
          { number: 88, headSha: HEAD_SHA, state: 'open' },
          { number: 89, headSha: HEAD_SHA, state: 'open' },
        ],
        HEAD_SHA,
      ),
    ).toThrow(/Ambiguous PR lookup/);

    expect(() =>
      selectTargetPrNumber(
        [
          { number: 41, headSha: HEAD_SHA, state: 'closed' },
          { number: 42, headSha: HEAD_SHA, state: 'closed' },
        ],
        HEAD_SHA,
      ),
    ).toThrow(/Ambiguous PR lookup/);
  });

  it('resolves workflow_run via API and rejects forged head_sha or mismatched run metadata', async () => {
    const client = new MockPrSummaryClient();
    client.workflowRuns.set(501, {
      id: 501,
      event: 'pull_request',
      conclusion: 'success',
      headSha: HEAD_SHA,
      repositoryFullName: 'Qedium/lean-init-ide',
    });
    client.commitPulls.set(HEAD_SHA, [{ number: 88, headSha: HEAD_SHA, state: 'open' }]);

    const target = await resolveTrustedTargetPr({
      client,
      repo: 'Qedium/lean-init-ide',
      workflowRunId: 501,
      headSha: HEAD_SHA,
    });
    expect(target.prNumber).toBe(88);
    expect(target.headSha).toBe(HEAD_SHA);

    await expect(
      resolveTrustedTargetPr({
        client,
        repo: 'Qedium/lean-init-ide',
        workflowRunId: 501,
        headSha: OTHER_SHA,
      }),
    ).rejects.toThrow(/does not match workflow_run/);

    await expect(resolveTrustedTargetPr({ client, repo: 'Qedium/lean-init-ide' })).rejects.toThrow(
      /Either workflowRunId or headSha/,
    );
  });
});

describe('trusted control-plane diff classification', () => {
  it('detects repository profiles', () => {
    expect(detectRepoProfile('Qedium/lean-init-ide')).toBe('lean-init-ide');
    expect(detectRepoProfile('Qedium/lean4-wasm')).toBe('lean4-wasm');
    expect(detectRepoProfile('Qedium/lean-techcore')).toBe('lean-techcore');
    expect(detectRepoProfile('Qedium/.github')).toBe('control-plane');
  });

  it('classifies lean-init-ide docs/tests/runtime/TCB paths and assertion drops', () => {
    const docs = classifyPrDiff({
      repo: 'Qedium/lean-init-ide',
      headSha: HEAD_SHA,
      files: [{ filename: 'docs/guide.md', status: 'modified', additions: 12, deletions: 2 }],
    });
    expect(docs.labels.review).toBe('review:fast');
    expect(docs.labels.impact).toEqual([]);

    const runtime = classifyPrDiff({
      repo: 'Qedium/lean-init-ide',
      headSha: HEAD_SHA,
      files: [
        { filename: 'src/worker/runtime.ts', status: 'modified', additions: 4, deletions: 1 },
      ],
    });
    expect(runtime.labels.review).toBe('review:deep');
    expect(runtime.labels.impact).toEqual(['impact:runtime']);

    const tcb = classifyPrDiff({
      repo: 'Qedium/lean-init-ide',
      headSha: HEAD_SHA,
      files: [
        { filename: '.github/workflows/ci.yml', status: 'modified', additions: 3, deletions: 0 },
        { filename: 'package.json', status: 'modified', additions: 1, deletions: 1 },
      ],
    });
    expect(tcb.labels.review).toBe('review:deep');
    expect(tcb.labels.impact).toEqual(['impact:tcb']);

    const assertionDrop = classifyPrDiff({
      repo: 'Qedium/lean-init-ide',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'scripts/example.test.ts',
          status: 'modified',
          additions: 0,
          deletions: 1,
          patch: '- expect(value).toBe(true)',
        },
      ],
    });
    expect(assertionDrop.labels.review).toBe('review:deep');
    expect(assertionDrop.review_reasons.join(' ')).toMatch(/assertion drop/);
  });

  it('classifies lean4-wasm runtime/TCB, docs-only fast track, and large churn', () => {
    const runtime = classifyPrDiff({
      repo: 'Qedium/lean4-wasm',
      headSha: HEAD_SHA,
      files: [{ filename: 'CMakeLists.txt', status: 'modified', additions: 2, deletions: 2 }],
    });
    expect(runtime.labels.review).toBe('review:deep');
    expect(runtime.labels.impact).toEqual(['impact:runtime']);

    const tcb = classifyPrDiff({
      repo: 'Qedium/lean4-wasm',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'wasm-foundry/scripts/ci/check.ts',
          status: 'modified',
          additions: 1,
          deletions: 1,
        },
      ],
    });
    expect(tcb.labels.review).toBe('review:deep');
    expect(tcb.labels.impact).toEqual(['impact:tcb']);

    const fast = classifyPrDiff({
      repo: 'Qedium/lean4-wasm',
      headSha: HEAD_SHA,
      files: [{ filename: 'docs/runtime.md', status: 'modified', additions: 30, deletions: 5 }],
    });
    expect(fast.labels.review).toBe('review:fast');

    const largeChurn = classifyPrDiff({
      repo: 'Qedium/lean4-wasm',
      headSha: HEAD_SHA,
      files: [{ filename: 'docs/runtime.md', status: 'modified', additions: 900, deletions: 0 }],
    });
    expect(largeChurn.labels.review).toBe('review:deep');
    expect(largeChurn.review_reasons.join(' ')).toMatch(/large diff churn/);
  });

  it('classifies lean-techcore spec/TCB/unsafe Lean tokens and docs-only fast track', () => {
    const spec = classifyPrDiff({
      repo: 'Qedium/lean-techcore',
      headSha: HEAD_SHA,
      files: [
        { filename: 'TechCore/SpecCheck.lean', status: 'modified', additions: 5, deletions: 5 },
      ],
    });
    expect(spec.labels.review).toBe('review:deep');
    expect(spec.labels.impact).toEqual(['impact:spec']);

    const toolchain = classifyPrDiff({
      repo: 'Qedium/lean-techcore',
      headSha: HEAD_SHA,
      files: [{ filename: 'lean-toolchain', status: 'modified', additions: 1, deletions: 1 }],
    });
    expect(toolchain.labels.review).toBe('review:deep');
    expect(toolchain.labels.impact).toEqual(['impact:tcb']);

    const unsafe = classifyPrDiff({
      repo: 'Qedium/lean-techcore',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'TechCore/Proof.lean',
          status: 'modified',
          additions: 1,
          deletions: 0,
          patch: '+theorem foo : True := by admit',
        },
      ],
    });
    expect(unsafe.labels.review).toBe('review:deep');
    expect(unsafe.labels.impact).toContain('impact:tcb');

    const docs = classifyPrDiff({
      repo: 'Qedium/lean-techcore',
      headSha: HEAD_SHA,
      files: [{ filename: 'README.md', status: 'modified', additions: 10, deletions: 2 }],
    });
    expect(docs.labels.review).toBe('review:fast');
    expect(docs.labels.impact).toEqual([]);
    expect(docs.review_reasons).toContain('docs/tests-only change');

    const pureMove = classifyPrDiff({
      repo: 'Qedium/lean-techcore',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'TechCore/Nonstandard.lean',
          status: 'modified',
          additions: 0,
          deletions: 2,
          patch: [
            '-theorem foo (x : Nat) : x = x := by -- old comment',
            '-def bar : Nat := 42',
          ].join('\n'),
        },
        {
          filename: 'TechCore/Nonstandard/Reals.lean',
          status: 'added',
          additions: 2,
          deletions: 0,
          patch: [
            '+theorem foo   (x : Nat) : x = x := by -- moved comment',
            '+def bar : Nat := 42',
          ].join('\n'),
        },
      ],
    });
    expect(pureMove.labels.review).toBe('review:fast');
    expect(pureMove.labels.impact).toEqual([]);
    expect(pureMove.review_reasons).toContain(
      'pure proof/module refactor with zero net L1/L2 change',
    );

    const modifiedSig = classifyPrDiff({
      repo: 'Qedium/lean-techcore',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'TechCore/Nonstandard.lean',
          status: 'modified',
          additions: 1,
          deletions: 1,
          patch: [
            '-theorem foo (x : Nat) : x = x := by',
            '+theorem foo (x : Int) : x = x := by',
          ].join('\n'),
        },
      ],
    });
    expect(modifiedSig.labels.review).toBe('review:deep');
    expect(modifiedSig.labels.impact).toEqual(['impact:spec']);

    const addedDecl = classifyPrDiff({
      repo: 'Qedium/lean-techcore',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'TechCore/Nonstandard/Reals.lean',
          status: 'modified',
          additions: 1,
          deletions: 0,
          patch: '+theorem baz : True := by',
        },
      ],
    });
    expect(addedDecl.labels.review).toBe('review:deep');
    expect(addedDecl.labels.impact).toEqual(['impact:spec']);

    const auditTouch = classifyPrDiff({
      repo: 'Qedium/lean-techcore',
      headSha: HEAD_SHA,
      files: [{ filename: 'TechCore/Audit.lean', status: 'modified', additions: 1, deletions: 1 }],
    });
    expect(auditTouch.labels.review).toBe('review:deep');
    expect(auditTouch.labels.impact).toEqual(['impact:tcb']);

    const sorryAdd = classifyPrDiff({
      repo: 'Qedium/lean-techcore',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'TechCore/Proof.lean',
          status: 'modified',
          additions: 1,
          deletions: 0,
          patch: '+  sorry',
        },
      ],
    });
    expect(sorryAdd.labels.review).toBe('review:deep');
    expect(sorryAdd.labels.impact).toEqual(['impact:tcb']);

    const axiomAdd = classifyPrDiff({
      repo: 'Qedium/lean-techcore',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'TechCore/Proof.lean',
          status: 'modified',
          additions: 1,
          deletions: 0,
          patch: '+axiom cheating : False',
        },
      ],
    });
    expect(axiomAdd.labels.review).toBe('review:deep');
    expect(axiomAdd.labels.impact).toEqual(['impact:tcb']);
  });

  it('classifies control-plane workflow/script changes as TCB deep review', () => {
    const report = classifyPrDiff({
      repo: 'Qedium/.github',
      headSha: HEAD_SHA,
      files: [
        {
          filename: '.github/workflows/_reusable-pr-comment.yml',
          status: 'modified',
          additions: 4,
          deletions: 4,
        },
      ],
    });
    expect(report.labels.review).toBe('review:deep');
    expect(report.labels.impact).toEqual(['impact:tcb']);
  });

  it('records explicit L2 reason, impact:tcb, and review:deep on workflow privilege/trigger escalation tokens', () => {
    const tokens = [
      'permissions:',
      'on: pull_request_target',
      'on: workflow_run',
      'token: ${{ secrets.ADMIN_TOKEN }}',
      'contents: write',
      'persist-credentials: true',
    ];
    for (const line of tokens) {
      const report = classifyPrDiff({
        repo: 'Qedium/.github',
        headSha: HEAD_SHA,
        files: [
          {
            filename: '.github/workflows/ci.yml',
            status: 'modified',
            additions: 1,
            deletions: 0,
            patch: `+  ${line}`,
          },
        ],
      });
      expect(report.labels.review).toBe('review:deep');
      expect(report.labels.impact).toEqual(['impact:tcb']);
      expect(report.review_reasons.join(' ')).toMatch(/L2 workflow privilege\/trigger escalation/);
    }
  });

  it('ignores workflow privilege tokens that only appear in YAML comments', () => {
    const report = classifyPrDiff({
      repo: 'Qedium/.github',
      headSha: HEAD_SHA,
      files: [
        {
          filename: '.github/workflows/ci.yml',
          status: 'modified',
          additions: 1,
          deletions: 0,
          patch: '+  # never use pull_request_target or contents: write',
        },
      ],
    });
    expect(report.labels.review).toBe('review:deep');
    expect(report.labels.impact).toEqual(['impact:tcb']);
    expect(report.review_reasons.join(' ')).not.toMatch(
      /L2 workflow privilege\/trigger escalation/,
    );
  });

  it('triggers review:deep on net assertion/contract removals in both test and non-test source files', () => {
    const controlPlaneTestDrop = classifyPrDiff({
      repo: 'Qedium/.github',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'tests/sample.test.ts',
          status: 'modified',
          additions: 0,
          deletions: 1,
          patch: '-  expect(ok).toBe(true);',
        },
      ],
    });
    expect(controlPlaneTestDrop.labels.review).toBe('review:deep');
    expect(controlPlaneTestDrop.review_reasons.join(' ')).toMatch(/assertion\/contract drop/);

    const nonTestSourceDrop = classifyPrDiff({
      repo: 'Qedium/.github',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'src/helper.ts',
          status: 'modified',
          additions: 0,
          deletions: 1,
          patch: '-  assert.ok(invariantHolds);',
        },
      ],
    });
    expect(nonTestSourceDrop.labels.review).toBe('review:deep');
    expect(nonTestSourceDrop.review_reasons.join(' ')).toMatch(/assertion\/contract drop/);

    const additiveTest = classifyPrDiff({
      repo: 'Qedium/.github',
      headSha: HEAD_SHA,
      files: [
        {
          filename: 'tests/sample.test.ts',
          status: 'modified',
          additions: 2,
          deletions: 0,
          patch: '+it("adds coverage", () => {\n+  expect(1).toBe(1);\n+});',
        },
      ],
    });
    expect(additiveTest.labels.review).toBe('review:fast');
  });

  it('renders deterministic sticky summary markdown containing marker, labels, and files', () => {
    const report = classifyPrDiff({
      repo: 'Qedium/lean-init-ide',
      headSha: HEAD_SHA,
      files: [
        { filename: 'src/worker/runtime.ts', status: 'modified', additions: 4, deletions: 1 },
      ],
    });
    const opts = {
      marker: DEFAULT_SUMMARY_MARKER,
      repo: 'Qedium/lean-init-ide',
      prNumber: 88,
      headSha: HEAD_SHA,
      report,
    };
    const first = renderPrSummaryMarkdown(opts);
    const second = renderPrSummaryMarkdown(opts);
    expect(first).toBe(second);
    expect(first).toContain(DEFAULT_SUMMARY_MARKER);
    expect(first).toContain('`review:deep`');
    expect(first).toContain('`impact:runtime`');
    expect(first).toContain('src/worker/runtime.ts');
  });
});

describe('upsertPrSummaryAndLabels and syncPrDiffSummary', () => {
  it('creates a sticky comment on first run, updates it on subsequent runs, and syncs managed labels', async () => {
    const client = new MockPrSummaryClient();
    client.labelsByPr.set(88, new Set(['review:fast', 'human:architecture']));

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
    expect(client.labelsByPr.get(88)).toEqual(
      new Set(['human:architecture', 'impact:runtime', 'review:deep']),
    );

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
    expect(client.commentsByPr.get(88)).toHaveLength(1);
    expect(client.commentsByPr.get(88)?.[0]?.body).toContain('Updated summary');
    expect(client.labelsByPr.get(88)).toEqual(new Set(['human:architecture', 'review:standard']));
  });

  it('syncs purely via API with head_sha binding, idempotent comment updates, and forged PR rejection', async () => {
    const client = new MockPrSummaryClient();
    client.workflowRuns.set(501, {
      id: 501,
      event: 'pull_request',
      conclusion: 'success',
      headSha: HEAD_SHA,
      repositoryFullName: 'Qedium/lean-init-ide',
    });
    client.commitPulls.set(HEAD_SHA, [{ number: 88, headSha: HEAD_SHA, state: 'open' }]);
    client.filesByPr.set(88, [
      {
        filename: 'src/worker/runtime.ts',
        status: 'modified',
        additions: 5,
        deletions: 1,
        patch: '+export const x = 1;',
      },
    ]);
    client.labelsByPr.set(88, new Set(['review:fast']));

    const first = await syncPrDiffSummary({
      client,
      repo: 'Qedium/lean-init-ide',
      workflowRunId: 501,
      headSha: HEAD_SHA,
    });
    expect(first.action).toBe('created');
    expect(first.prNumber).toBe(88);
    expect(first.report.labels.all).toEqual(['review:deep', 'impact:runtime']);
    expect(first.labelsAdded).toEqual(['impact:runtime', 'review:deep']);
    expect(first.labelsRemoved).toEqual(['review:fast']);
    expect(client.commentsByPr.get(88)).toHaveLength(1);
    expect(client.commentsByPr.get(88)?.[0]?.body).toContain(DEFAULT_SUMMARY_MARKER);

    const second = await syncPrDiffSummary({
      client,
      repo: 'Qedium/lean-init-ide',
      workflowRunId: 501,
      headSha: HEAD_SHA,
    });
    expect(second.action).toBe('updated');
    expect(second.commentId).toBe(first.commentId);
    expect(client.commentsByPr.get(88)).toHaveLength(1);
    expect(second.labelsAdded).toEqual([]);
    expect(second.labelsRemoved).toEqual([]);

    const callsBeforeForge = client.listFilesCalls;
    await expect(
      syncPrDiffSummary({
        client,
        repo: 'Qedium/lean-init-ide',
        workflowRunId: 501,
        headSha: HEAD_SHA,
        expectedPrNumber: 99,
      }),
    ).rejects.toThrow(/mismatch/);
    expect(client.listFilesCalls).toBe(callsBeforeForge);
    expect(client.commentsByPr.get(99)).toBeUndefined();
  });

  it('fails closed when workflow_run is not a successful pull_request run', async () => {
    const client = new MockPrSummaryClient();
    client.workflowRuns.set(502, {
      id: 502,
      event: 'push',
      conclusion: 'success',
      headSha: HEAD_SHA,
    });
    client.commitPulls.set(HEAD_SHA, [{ number: 88, headSha: HEAD_SHA }]);
    await expect(
      syncPrDiffSummary({ client, repo: 'Qedium/lean-init-ide', workflowRunId: 502 }),
    ).rejects.toThrow(/unsupported event/);
    expect(client.commentsByPr.size).toBe(0);
  });
});
