/**
 * Canonical Qedium organization label taxonomy and allowlist constants.
 *
 * Shared SSOT for cross-repo label provisioning, claim/release controllers,
 * and PR summary/classification workflows (Node 24+ native TS, zero deps).
 */

export interface OrgLabelSpec {
  readonly name: string;
  readonly color: string;
  readonly description: string;
  readonly category: 'lane' | 'status' | 'governance' | 'review' | 'impact';
  /** Optional repo short-name allowlist (omitted = all org repos). */
  readonly repos?: readonly string[];
}

/**
 * Canonical Qedium organization label taxonomy (SSOT for cross-repo automation).
 */
export const QEDIUM_ORG_LABELS: readonly OrgLabelSpec[] = Object.freeze([
  {
    name: 'lane:agent-1',
    color: '0E8A16',
    description: 'Claimed by automated execution lane agent-1',
    category: 'lane',
  },
  {
    name: 'lane:agent-2',
    color: '1D76DB',
    description: 'Claimed by automated execution lane agent-2',
    category: 'lane',
  },
  {
    name: 'lane:agent-3',
    color: '5319E7',
    description: 'Claimed by automated execution lane agent-3',
    category: 'lane',
  },
  {
    name: 'lane:agent-4',
    color: '006B75',
    description: 'Claimed by automated execution lane agent-4',
    category: 'lane',
  },
  {
    name: 'status:in-progress',
    color: 'FBCA04',
    description: 'Active mutual-exclusion execution lock',
    category: 'status',
  },
  {
    name: 'status:blocked',
    color: 'D93F0B',
    description: 'Execution paused pending external input or architecture decision',
    category: 'status',
  },
  {
    name: 'agent:ready',
    color: '0E8A16',
    description: 'Spec-locked task approved for automated agent execution',
    category: 'governance',
  },
  {
    name: 'human:architecture',
    color: 'B60205',
    description: 'Protected architecture/governance decision owned by maintainers',
    category: 'governance',
  },
  {
    name: 'human:fast-track',
    color: 'C5DEF5',
    description: 'Maintainer-approved fast-track exemption from strict bilingual PR format gate',
    category: 'governance',
  },
  {
    name: 'review:fast',
    color: '0E8A16',
    description: 'Low-risk docs/tests change; fast-track review',
    category: 'review',
  },
  {
    name: 'review:standard',
    color: '1D76DB',
    description: 'Standard code, curriculum, or workflow review',
    category: 'review',
  },
  {
    name: 'review:deep',
    color: 'B60205',
    description: 'High-risk TCB, runtime, or spec-boundary change; deep review required',
    category: 'review',
  },
  {
    name: 'impact:runtime',
    color: 'D93F0B',
    description: 'Modifies Lean 4 Wasm32/Wasm64 runtime, manifests, or worker execution',
    category: 'impact',
    repos: ['lean-init-ide', 'lean4-wasm'],
  },
  {
    name: 'impact:tcb',
    color: 'E99695',
    description: 'Touches high-risk core kernel/toolchain, security, or control-plane TCB paths',
    category: 'impact',
  },
  {
    name: 'impact:curriculum',
    color: 'BFD4F2',
    description: 'Modifies interactive lessons, NNG4 worlds, challenges, or pedagogy i18n',
    category: 'impact',
    repos: ['lean-init-ide'],
  },
  {
    name: 'impact:spec',
    color: 'FBCA04',
    description: 'Modifies formal specifications, axioms, manifests, or governance contracts',
    category: 'impact',
    repos: ['lean-techcore'],
  },
]);

export function orgLabelsForRepo(repo: string): readonly OrgLabelSpec[] {
  const shortName = repo.includes('/') ? (repo.split('/').pop() ?? repo) : repo;
  return QEDIUM_ORG_LABELS.filter((spec) => !spec.repos || spec.repos.includes(shortName));
}

export const LANE_LABELS: ReadonlySet<string> = new Set([
  'lane:agent-1',
  'lane:agent-2',
  'lane:agent-3',
  'lane:agent-4',
]);

export const STATUS_LABELS: ReadonlySet<string> = new Set(['status:in-progress', 'status:blocked']);

export const ALLOWED_LABELS: ReadonlySet<string> = new Set([...LANE_LABELS, ...STATUS_LABELS]);

export const REVIEW_IMPACT_LABELS: ReadonlyMap<string, OrgLabelSpec> = new Map(
  QEDIUM_ORG_LABELS.filter((spec) => spec.category === 'review' || spec.category === 'impact').map(
    (spec) => [spec.name, spec],
  ),
);

export const PROTECTED_HUMAN_LABEL = 'human:architecture';
export const READY_LABEL = 'agent:ready';
export const IN_PROGRESS_LABEL = 'status:in-progress';
export const BLOCKED_LABEL = 'status:blocked';

export const AUTHORIZED_COMMENT_ASSOCIATIONS: ReadonlySet<string> = new Set([
  'OWNER',
  'MEMBER',
  'COLLABORATOR',
]);

export const REVIEW_PRECEDENCE: readonly string[] = Object.freeze([
  'review:deep',
  'review:standard',
  'review:fast',
]);
