/**
 * Trusted control-plane PR diff classifier and summary renderer
 * (Node 24+ native TypeScript, zero external dependencies).
 *
 * Operates exclusively on `GET /repos/{repo}/pulls/{num}/files` responses fetched
 * by the elevated `workflow_run` consumer. It never reads artifacts or executes
 * code from the untrusted PR head branch.
 */

export const PR_DIFF_SCHEMA = 'qedium-pr-diff-v1';

export type ReviewLabel = 'review:fast' | 'review:standard' | 'review:deep';
export type ImpactLabel = 'impact:curriculum' | 'impact:runtime' | 'impact:tcb' | 'impact:spec';
export type RepoProfile = 'lean-init-ide' | 'lean4-wasm' | 'lean-techcore' | 'control-plane';

export interface PrFileRecord {
  readonly filename: string;
  readonly status?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly changes?: number;
  readonly patch?: string | null;
  readonly previousFilename?: string | null;
}

export interface PrDiffReport {
  readonly schema: typeof PR_DIFF_SCHEMA;
  readonly repo: string;
  readonly profile: RepoProfile;
  readonly head_sha: string;
  readonly total_files: number;
  readonly files_added: number;
  readonly files_deleted: number;
  readonly files_modified: number;
  readonly files_renamed: number;
  readonly lines_added: number;
  readonly lines_removed: number;
  readonly net_loc: number;
  readonly labels: {
    readonly review: ReviewLabel;
    readonly impact: readonly ImpactLabel[];
    readonly all: readonly string[];
  };
  readonly review_reasons: readonly string[];
  readonly touched: {
    readonly curriculum: readonly string[];
    readonly runtime: readonly string[];
    readonly tcb: readonly string[];
    readonly spec: readonly string[];
    readonly tests: readonly string[];
    readonly docs: readonly string[];
  };
  readonly files: readonly {
    readonly path: string;
    readonly status: string;
    readonly additions: number;
    readonly deletions: number;
  }[];
}

interface PatchLines {
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

const INIT_IDE_CURRICULUM_PREFIXES = [
  'src/lessons/',
  'src/challenges/',
  'src/i18n/',
  'public/manifest',
  'src/views/',
] as const;

const INIT_IDE_RUNTIME_PREFIXES = ['src/lean/', 'src/worker/', 'src/sw', 'public/coi-'] as const;

const INIT_IDE_TCB_PREFIXES = [
  'public/coi-',
  'src/sw',
  '.github/workflows/',
  '.github/actions/',
  'scripts/check-',
] as const;

const INIT_IDE_TCB_EXACT = new Set([
  'scripts/trae-hook-guard.mjs',
  'package.json',
  'pnpm-lock.yaml',
]);

const INIT_IDE_ASSERTION_RE =
  /(?:\bexpect\s*\(|\bassert\.[A-Za-z_][A-Za-z0-9_]*|\b(?:it|test)\s*\()/;

const WASM_RUNTIME_EXACT = new Set([
  'CMakeLists.txt',
  'CMakePresets.json',
  'flake.nix',
  'lean-toolchain',
]);

const WASM_RUNTIME_PREFIXES = ['src/', 'stage0/'] as const;

const WASM_TCB_EXACT = new Set(['.github/ci-routes.json']);

const WASM_TCB_PREFIXES = [
  '.github/workflows/',
  '.github/actions/',
  'wasm-foundry/scripts/ci/',
] as const;

const WASM_ASSERTION_RE =
  /\b(?:expect|assert|assertEquals|assertStrictEqual|assertThrows|check_|toBe|toEqual|toThrow|toContain|toMatch)\s*\(|#guard\b/;

const WASM_TEST_RE = /(?:^tests\/|\.(?:test|spec)\.[cm]?[jt]sx?$)/i;
const WASM_DOC_RE = /(?:^(?:doc|docs)\/|^wasm-foundry\/docs\/|\.md$|^LICENSE|^LICENSES)/i;

const WASM_DEEP_CHURN_THRESHOLD = 800;
const WASM_FAST_CHURN_THRESHOLD = 120;

const TECHCORE_SPEC_FILES = new Set(['TechCore/SpecCheck.lean', 'formalization.yaml']);
const TECHCORE_TCB_EXACT_FILES = new Set(['lean-toolchain', 'lakefile.toml', 'lake-manifest.json']);
const TECHCORE_DOCS_EXACT_FILES = new Set(['LICENSE', 'LICENSE-MULAN', '.gitignore']);
const TECHCORE_DECL_RE =
  /^\s*(?:(?:private|protected|noncomputable|partial|unsafe|scoped|local)\s+)*(theorem|lemma|def|structure|class|inductive|abbrev)\s+([A-Za-z_][A-Za-z0-9_'.]*)/;
const TECHCORE_UNSAFE_RE = /\b(sorry|admit|native_decide)\b/;
const TECHCORE_AXIOM_RE = /^\s*(?:(?:private|protected)\s+)?axiom\b/;
const TECHCORE_PY_TEST_RE = /^\s*(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/;

const CONTROL_PLANE_TCB_PREFIXES = ['.github/', 'scripts/', 'infra/', 'sponsorkit/'] as const;

const CONTROL_PLANE_TCB_EXACT = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'wrangler.jsonc',
  'sponsor.config.ts',
  'tsconfig.json',
  'eslint.config.mjs',
  'vitest.config.ts',
  '.prettierrc',
  '.prettierignore',
  'pnpm-workspace.yaml',
]);

const WORKFLOW_YAML_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/i;

const WORKFLOW_PRIVILEGE_TOKEN_PATTERNS: readonly {
  readonly label: string;
  readonly re: RegExp;
}[] = [
  { label: 'permissions:', re: /\bpermissions:/ },
  { label: 'pull_request_target', re: /\bpull_request_target\b/ },
  { label: 'workflow_run', re: /\bworkflow_run\b/ },
  { label: 'secrets.', re: /\bsecrets\./ },
  { label: ': write', re: /:\s*write\b/ },
  { label: 'persist-credentials: true', re: /\bpersist-credentials:\s*true\b/ },
];

const GENERIC_ASSERTION_RE =
  /\b(?:it|test|describe)\s*\(|\bexpect\s*\(|\bassert(?:\.\w+)?\s*\(|\bdef\s+test_|\bself\.assert/;

const TECHCORE_ASSERTION_RE = /\bexpect\s*\(|\bassert(?:\.\w+)?\s*\(|\bself\.assert/;

function isWorkflowYamlPath(path: string): boolean {
  return WORKFLOW_YAML_RE.test(path);
}

function detectWorkflowPrivilegeTokens(addedLines: readonly string[]): string[] {
  const found = new Set<string>();
  for (const line of addedLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    for (const pattern of WORKFLOW_PRIVILEGE_TOKEN_PATTERNS) {
      if (pattern.re.test(trimmed)) {
        found.add(pattern.label);
      }
    }
  }
  return [...found];
}

export function normalizeDiffPath(raw: string): string {
  let cleaned = String(raw ?? '')
    .trim()
    .replace(/\\/g, '/');
  if (cleaned.startsWith('"') && cleaned.endsWith('"')) {
    cleaned = cleaned.slice(1, -1);
  }
  if (cleaned.startsWith('a/') || cleaned.startsWith('b/')) {
    cleaned = cleaned.slice(2);
  }
  while (cleaned.startsWith('./')) {
    cleaned = cleaned.slice(2);
  }
  return cleaned.replace(/^\/+/, '');
}

export function detectRepoProfile(repo: string): RepoProfile {
  const shortName = repo.includes('/') ? (repo.split('/').pop() ?? repo) : repo;
  switch (shortName.trim().toLowerCase()) {
    case 'lean-init-ide':
      return 'lean-init-ide';
    case 'lean4-wasm':
      return 'lean4-wasm';
    case 'lean-techcore':
      return 'lean-techcore';
    default:
      return 'control-plane';
  }
}

function extractPatchLines(patch: string | null | undefined): PatchLines {
  const added: string[] = [];
  const removed: string[] = [];
  if (!patch) return { added, removed };
  for (const raw of patch.split(/\r?\n/)) {
    if (raw.startsWith('+++ ') || raw.startsWith('--- ')) continue;
    if (raw.startsWith('+')) added.push(raw.slice(1));
    else if (raw.startsWith('-')) removed.push(raw.slice(1));
  }
  return { added, removed };
}

const isCommentOrBlankLine = (line: string): boolean => {
  const trimmed = line.trim();
  if (!trimmed) return true;
  return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*');
};

function isInitIdeTestPath(path: string): boolean {
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path) ||
    path.startsWith('__tests__/') ||
    path.includes('/__tests__/')
  );
}

function isInitIdeDocPath(path: string): boolean {
  return path.startsWith('docs/') || /\.md$/i.test(path);
}

function isInitIdeI18nPath(path: string): boolean {
  return path.startsWith('src/i18n/');
}

function isWasmTestPath(path: string): boolean {
  return WASM_TEST_RE.test(path);
}

function isWasmDocPath(path: string): boolean {
  return (
    path === 'AGENTS.md' ||
    path.startsWith('doc/') ||
    path.startsWith('wasm-foundry/docs/') ||
    WASM_DOC_RE.test(path)
  );
}

function isWasmRuntimePath(path: string): boolean {
  return WASM_RUNTIME_EXACT.has(path) || WASM_RUNTIME_PREFIXES.some((p) => path.startsWith(p));
}

function isWasmTcbPath(path: string): boolean {
  if (isWasmTestPath(path)) return false;
  return WASM_TCB_EXACT.has(path) || WASM_TCB_PREFIXES.some((p) => path.startsWith(p));
}

function isTechcoreTestScript(path: string): boolean {
  const base = path.split('/').pop() ?? '';
  return (
    path.endsWith('.py') &&
    base.startsWith('test_') &&
    (path.startsWith('scripts/') || path.startsWith('tests/'))
  );
}

function isTechcoreTcbFile(path: string): boolean {
  if (TECHCORE_TCB_EXACT_FILES.has(path)) return true;
  if (path === 'Audit.lean' || path.endsWith('/Audit.lean')) return true;
  if (path.startsWith('.github/workflows/')) return true;
  if (path.startsWith('.github/actions/')) return true;
  if (path === '.github/ci-routes.json') return true;
  if (path.startsWith('scripts/') && !isTechcoreTestScript(path)) return true;
  return false;
}

function isTechcoreDocsOrTestFile(path: string): boolean {
  if (TECHCORE_DOCS_EXACT_FILES.has(path)) return true;
  if (path.endsWith('.md')) return true;
  return isTechcoreTestScript(path);
}

function stripLeanLineComment(line: string): string {
  const withoutBlock = line.replace(/\/-.*?-\//g, '');
  if (withoutBlock.includes('--')) {
    return withoutBlock.split('--', 1)[0] ?? '';
  }
  return withoutBlock;
}

function normalizeLeanDeclLine(cleanLine: string): string {
  return cleanLine.trim().replace(/\s+/g, ' ');
}

function incMultiset(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function isControlPlaneTcbPath(path: string): boolean {
  if (CONTROL_PLANE_TCB_EXACT.has(path)) return true;
  return CONTROL_PLANE_TCB_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function isGenericTestPath(path: string): boolean {
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path) ||
    path.startsWith('tests/') ||
    path.startsWith('__tests__/') ||
    path.includes('/__tests__/')
  );
}

function isGenericDocPath(path: string): boolean {
  return (
    path.endsWith('.md') ||
    path.startsWith('docs/') ||
    path.startsWith('doc/') ||
    path.startsWith('profile/') ||
    path.startsWith('governance/') ||
    /^LICENSE/i.test(path)
  );
}

export function classifyPrDiff(options: {
  readonly repo: string;
  readonly files: readonly PrFileRecord[];
  readonly headSha?: string;
  readonly profile?: RepoProfile;
}): PrDiffReport {
  const profile = options.profile ?? detectRepoProfile(options.repo);
  const normalizedFiles = options.files
    .map((file) => ({
      path: normalizeDiffPath(file.filename),
      status:
        String(file.status ?? 'modified')
          .trim()
          .toLowerCase() || 'modified',
      additions: Number.isFinite(file.additions) ? Math.max(0, Number(file.additions)) : undefined,
      deletions: Number.isFinite(file.deletions) ? Math.max(0, Number(file.deletions)) : undefined,
      patch: file.patch,
    }))
    .filter((file) => file.path.length > 0)
    .sort((a, b) => a.path.localeCompare(b.path));

  const curriculum = new Set<string>();
  const runtime = new Set<string>();
  const tcb = new Set<string>();
  const spec = new Set<string>();
  const tests = new Set<string>();
  const docs = new Set<string>();
  const reasons: string[] = [];

  let filesAdded = 0;
  let filesDeleted = 0;
  let filesModified = 0;
  let filesRenamed = 0;
  let linesAdded = 0;
  let linesRemoved = 0;
  let assertionsAdded = 0;
  let assertionsRemoved = 0;
  let pyTestsAdded = 0;
  let pyTestsRemoved = 0;
  const addedLeanDecls = new Map<string, number>();
  const removedLeanDecls = new Map<string, number>();
  let unsafeLeanAdditions = 0;
  const workflowEscalations: string[] = [];

  for (const file of normalizedFiles) {
    if (file.status === 'added') filesAdded += 1;
    else if (file.status === 'removed' || file.status === 'deleted') filesDeleted += 1;
    else if (file.status === 'renamed') filesRenamed += 1;
    else filesModified += 1;

    const patchLines = extractPatchLines(file.patch);
    const additions = file.additions ?? patchLines.added.length;
    const deletions = file.deletions ?? patchLines.removed.length;
    linesAdded += additions;
    linesRemoved += deletions;

    if (isWorkflowYamlPath(file.path)) {
      const tokens = detectWorkflowPrivilegeTokens(patchLines.added);
      if (tokens.length > 0) {
        tcb.add(file.path);
        workflowEscalations.push(`${file.path} (${tokens.join(', ')})`);
      }
    }

    if (profile === 'lean-init-ide') {
      if (isInitIdeTestPath(file.path)) tests.add(file.path);
      if (isInitIdeDocPath(file.path)) docs.add(file.path);
      if (!isInitIdeTestPath(file.path)) {
        if (INIT_IDE_CURRICULUM_PREFIXES.some((prefix) => file.path.startsWith(prefix))) {
          curriculum.add(file.path);
        }
        if (INIT_IDE_RUNTIME_PREFIXES.some((prefix) => file.path.startsWith(prefix))) {
          runtime.add(file.path);
        }
        if (
          INIT_IDE_TCB_EXACT.has(file.path) ||
          INIT_IDE_TCB_PREFIXES.some((prefix) => file.path.startsWith(prefix))
        ) {
          tcb.add(file.path);
        }
      }
      if (!isInitIdeDocPath(file.path)) {
        for (const line of patchLines.added) {
          if (!isCommentOrBlankLine(line) && INIT_IDE_ASSERTION_RE.test(line)) assertionsAdded += 1;
        }
        for (const line of patchLines.removed) {
          if (!isCommentOrBlankLine(line) && INIT_IDE_ASSERTION_RE.test(line))
            assertionsRemoved += 1;
        }
      }
    } else if (profile === 'lean4-wasm') {
      if (isWasmTestPath(file.path)) tests.add(file.path);
      if (isWasmDocPath(file.path)) docs.add(file.path);
      if (isWasmRuntimePath(file.path)) runtime.add(file.path);
      if (isWasmTcbPath(file.path)) tcb.add(file.path);
      if (!isWasmDocPath(file.path)) {
        for (const line of patchLines.added) {
          if (!isCommentOrBlankLine(line) && WASM_ASSERTION_RE.test(line)) assertionsAdded += 1;
        }
        for (const line of patchLines.removed) {
          if (!isCommentOrBlankLine(line) && WASM_ASSERTION_RE.test(line)) assertionsRemoved += 1;
        }
      }
    } else if (profile === 'lean-techcore') {
      if (isTechcoreTestScript(file.path)) tests.add(file.path);
      if (isTechcoreDocsOrTestFile(file.path)) docs.add(file.path);
      if (TECHCORE_SPEC_FILES.has(file.path)) spec.add(file.path);
      if (isTechcoreTcbFile(file.path)) tcb.add(file.path);

      if (file.path.endsWith('.lean')) {
        const inTechcore = file.path.startsWith('TechCore/') || file.path === 'TechCore.lean';
        for (const line of patchLines.added) {
          const clean = stripLeanLineComment(line);
          if (!clean.trim()) continue;
          if (inTechcore && TECHCORE_DECL_RE.test(clean)) {
            incMultiset(addedLeanDecls, normalizeLeanDeclLine(clean));
          }
          if (TECHCORE_UNSAFE_RE.test(clean) || TECHCORE_AXIOM_RE.test(clean)) {
            unsafeLeanAdditions += 1;
          }
        }
        for (const line of patchLines.removed) {
          const clean = stripLeanLineComment(line);
          if (!clean.trim()) continue;
          if (inTechcore && TECHCORE_DECL_RE.test(clean)) {
            incMultiset(removedLeanDecls, normalizeLeanDeclLine(clean));
          }
        }
      }

      if (isTechcoreTestScript(file.path)) {
        for (const line of patchLines.added) {
          if (TECHCORE_PY_TEST_RE.test(line)) pyTestsAdded += 1;
        }
        for (const line of patchLines.removed) {
          if (TECHCORE_PY_TEST_RE.test(line)) pyTestsRemoved += 1;
        }
      }

      if (!file.path.endsWith('.md') && !TECHCORE_DOCS_EXACT_FILES.has(file.path)) {
        for (const line of patchLines.added) {
          if (!isCommentOrBlankLine(line) && TECHCORE_ASSERTION_RE.test(line)) assertionsAdded += 1;
        }
        for (const line of patchLines.removed) {
          if (!isCommentOrBlankLine(line) && TECHCORE_ASSERTION_RE.test(line))
            assertionsRemoved += 1;
        }
      }
    } else {
      if (isGenericTestPath(file.path)) tests.add(file.path);
      if (isGenericDocPath(file.path)) docs.add(file.path);
      if (isControlPlaneTcbPath(file.path)) tcb.add(file.path);
      if (!isGenericDocPath(file.path)) {
        for (const line of patchLines.added) {
          if (!isCommentOrBlankLine(line) && GENERIC_ASSERTION_RE.test(line)) assertionsAdded += 1;
        }
        for (const line of patchLines.removed) {
          if (!isCommentOrBlankLine(line) && GENERIC_ASSERTION_RE.test(line))
            assertionsRemoved += 1;
        }
      }
    }
  }

  const assertionNetDelta = assertionsAdded - assertionsRemoved;
  const assertionDrop = assertionNetDelta < 0;
  const pyTestNetDelta = pyTestsAdded - pyTestsRemoved;
  const pyTestDrop = pyTestNetDelta < 0;
  const totalChurn = linesAdded + linesRemoved;

  const impactSet = new Set<ImpactLabel>();
  let review: ReviewLabel = 'review:standard';

  if (profile === 'lean-init-ide') {
    if (curriculum.size > 0) impactSet.add('impact:curriculum');
    if (runtime.size > 0) impactSet.add('impact:runtime');
    if (tcb.size > 0) impactSet.add('impact:tcb');

    if (tcb.size > 0 || runtime.size > 0 || assertionDrop) {
      review = 'review:deep';
      if (tcb.size > 0 || runtime.size > 0) {
        reasons.push('touches L2 runtime/TCB boundary');
      }
      if (assertionDrop) reasons.push(`net test assertion drop (${assertionNetDelta})`);
    } else if (
      normalizedFiles.length > 0 &&
      normalizedFiles.every(
        (file) =>
          isInitIdeDocPath(file.path) ||
          isInitIdeTestPath(file.path) ||
          isInitIdeI18nPath(file.path),
      )
    ) {
      review = 'review:fast';
      reasons.push('docs/tests/i18n-only change');
    } else {
      reasons.push('standard curriculum or code change');
    }
  } else if (profile === 'lean4-wasm') {
    if (runtime.size > 0) impactSet.add('impact:runtime');
    if (tcb.size > 0) impactSet.add('impact:tcb');

    if (impactSet.size > 0) {
      review = 'review:deep';
      reasons.push(`touches L2 boundary (${[...impactSet].sort().join(', ')})`);
    }
    if (assertionDrop) {
      review = 'review:deep';
      reasons.push(`net test assertion drop (${assertionNetDelta})`);
    }
    if (totalChurn >= WASM_DEEP_CHURN_THRESHOLD) {
      review = 'review:deep';
      reasons.push(`large diff churn (${totalChurn} lines >= ${WASM_DEEP_CHURN_THRESHOLD})`);
    }

    if (review !== 'review:deep') {
      const allDocsOrTests =
        normalizedFiles.length > 0 &&
        normalizedFiles.every((file) => isWasmDocPath(file.path) || isWasmTestPath(file.path));
      if (allDocsOrTests && totalChurn <= WASM_FAST_CHURN_THRESHOLD * 4) {
        review = 'review:fast';
        reasons.push('docs/tests-only change with no L2 runtime/TCB impact');
      } else if (totalChurn <= WASM_FAST_CHURN_THRESHOLD && normalizedFiles.length <= 5) {
        review = 'review:fast';
        reasons.push(`small bounded change (${totalChurn} lines, ${normalizedFiles.length} files)`);
      } else {
        review = 'review:standard';
        reasons.push('standard wasm-foundry or tooling change');
      }
    }
  } else if (profile === 'lean-techcore') {
    let netDeclChanges = 0;
    const allDeclKeys = new Set([...addedLeanDecls.keys(), ...removedLeanDecls.keys()]);
    for (const key of allDeclKeys) {
      const addedCount = addedLeanDecls.get(key) ?? 0;
      const removedCount = removedLeanDecls.get(key) ?? 0;
      netDeclChanges += Math.abs(addedCount - removedCount);
    }

    const specHit = spec.size > 0 || netDeclChanges > 0;
    const tcbHit = tcb.size > 0 || unsafeLeanAdditions > 0;
    if (specHit) impactSet.add('impact:spec');
    if (tcbHit) impactSet.add('impact:tcb');

    if (tcbHit || specHit || pyTestDrop || assertionDrop) {
      review = 'review:deep';
      if (specHit) reasons.push('touches L1 spec/declaration surface');
      if (tcbHit) reasons.push('touches L2 kernel/TCB boundary or adds unsafe Lean tokens');
      if (pyTestDrop) reasons.push(`net Python test drop (${pyTestNetDelta})`);
      if (assertionDrop) reasons.push(`net assertion/contract drop (${assertionNetDelta})`);
    } else {
      review = 'review:fast';
      const docsOrTestsOnly =
        normalizedFiles.length > 0 &&
        normalizedFiles.every((file) => isTechcoreDocsOrTestFile(file.path));
      if (docsOrTestsOnly) {
        reasons.push('docs/tests-only change');
      } else {
        reasons.push('pure proof/module refactor with zero net L1/L2 change');
      }
    }
  } else {
    if (tcb.size > 0) impactSet.add('impact:tcb');
    if (tcb.size > 0 || assertionDrop) {
      review = 'review:deep';
      if (tcb.size > 0) {
        reasons.push('touches control-plane TCB paths');
      }
      if (assertionDrop) {
        reasons.push(`net assertion/contract drop (${assertionNetDelta})`);
      }
    } else if (
      normalizedFiles.length > 0 &&
      normalizedFiles.every((file) => isGenericDocPath(file.path) || isGenericTestPath(file.path))
    ) {
      review = 'review:fast';
      reasons.push('docs/tests-only change');
    } else {
      reasons.push('standard control-plane change');
    }
  }

  if (workflowEscalations.length > 0) {
    impactSet.add('impact:tcb');
    review = 'review:deep';
    reasons.push(`L2 workflow privilege/trigger escalation: ${workflowEscalations.join('; ')}`);
  }

  const impact = [...impactSet].sort();
  const allLabels = [review, ...impact];
  if (reasons.length === 0) reasons.push('no high-risk boundary matched');

  return {
    schema: PR_DIFF_SCHEMA,
    repo: options.repo,
    profile,
    head_sha: (options.headSha ?? '').trim().toLowerCase(),
    total_files: normalizedFiles.length,
    files_added: filesAdded,
    files_deleted: filesDeleted,
    files_modified: filesModified,
    files_renamed: filesRenamed,
    lines_added: linesAdded,
    lines_removed: linesRemoved,
    net_loc: linesAdded - linesRemoved,
    labels: {
      review,
      impact,
      all: allLabels,
    },
    review_reasons: reasons,
    touched: {
      curriculum: [...curriculum].sort(),
      runtime: [...runtime].sort(),
      tcb: [...tcb].sort(),
      spec: [...spec].sort(),
      tests: [...tests].sort(),
      docs: [...docs].sort(),
    },
    files: normalizedFiles.map((file) => ({
      path: file.path,
      status: file.status,
      additions: file.additions ?? 0,
      deletions: file.deletions ?? 0,
    })),
  };
}

function escapeMarkdownTableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function renderPrSummaryMarkdown(options: {
  readonly marker: string;
  readonly repo: string;
  readonly prNumber: number;
  readonly headSha: string;
  readonly report: PrDiffReport;
}): string {
  const { marker, repo, prNumber, headSha, report } = options;
  const maxListedFiles = 100;
  const listedFiles = report.files.slice(0, maxListedFiles);
  const labelList = report.labels.all.map((label) => `\`${label}\``).join(' ');
  const netSign = report.net_loc >= 0 ? `+${report.net_loc}` : String(report.net_loc);

  const lines: string[] = [
    marker.trim(),
    '### Qedium PR Diff Governance Summary',
    '',
    `- **Repository**: \`${repo}\``,
    `- **Pull Request**: #${prNumber}`,
    `- **Head SHA**: \`${headSha}\``,
    `- **Profile**: \`${report.profile}\``,
    `- **Classification**: ${labelList}`,
    `- **Diff size**: ${report.total_files} file(s), +${report.lines_added} / -${report.lines_removed} (net ${netSign})`,
    `- **Review rationale**: ${report.review_reasons.join('; ')}`,
    '',
    '<details>',
    `<summary>Changed files (${report.total_files})</summary>`,
    '',
    '| File | Status | + | - |',
    '| --- | --- | ---: | ---: |',
    ...listedFiles.map(
      (file) =>
        `| \`${escapeMarkdownTableCell(file.path)}\` | ${escapeMarkdownTableCell(file.status)} | ${file.additions} | ${file.deletions} |`,
    ),
  ];

  if (report.files.length > maxListedFiles) {
    lines.push('', `_${report.files.length - maxListedFiles} additional file(s) omitted._`);
  }
  lines.push('', '</details>', '');

  return lines.join('\n');
}
