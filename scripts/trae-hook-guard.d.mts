export interface LocalGateSpec {
  label: string;
  command: string;
  args: string[];
  timeoutMs: number;
}

export interface GuardConfig {
  repo: string;
  sessionStartContext: string;
  protectedExact: string[];
  protectedPrefixes: string[];
  protectedRegexes: string[];
  humanGateLabels: string[];
  allowTestFiles: boolean;
  heavySandboxGuard: boolean;
  largeWasmThresholdBytes: number;
  heavyLinkScripts: string[];
  heavyKernelBuildPattern: string;
  localGates: LocalGateSpec[];
  includeCheckHint: boolean;
}

export interface GuardVerdict {
  decision: 'allow' | 'block';
  reason?: string;
  handoff?: boolean;
  matchedLabels?: string[];
}

export interface HumanGateHandoffResult {
  handoff: boolean;
  matchedLabels: string[];
  nextAction: 'release_slot_and_claim_next' | 'continue_standard_flow';
  message: string;
}

export interface ScheduleWindow {
  mode: 'peak' | 'wrap_up' | 'off_peak';
  label: string;
  nextPeak?: string;
}

export interface CiState {
  ok: boolean;
  summary?: string;
  prState?: string;
  isDraft?: boolean;
  labels?: Array<string | { name: string }>;
}

export interface TrackerResult {
  source: string;
  trackerKind: 'pr' | 'issue';
  body: string;
  state?: string;
  isDraft?: boolean;
  labels?: string[];
}

export const LARGE_WASM_THRESHOLD_BYTES: number;
export const DEFAULT_HUMAN_GATE_LABELS: readonly string[];
export const DEFAULT_SESSION_START_CONTEXT: string;
export const DEFAULT_CONFIG: Readonly<GuardConfig>;

export function normalizeRepoPath(rawPath: unknown): string;
export function normalizeGuardConfig(rawConfig?: Record<string, unknown>): GuardConfig;
export function loadGuardConfig(configPath?: string): GuardConfig;
export function isProtectedGatePath(rawPath: unknown, config?: Partial<GuardConfig>): boolean;
export function findHumanGateLabels(
  labels: ReadonlyArray<string | { name: string }> | undefined,
  config?: Partial<GuardConfig>,
): string[];
export function evaluateHumanGateHandoff(
  labels: ReadonlyArray<string | { name: string }> | undefined,
  options?: { config?: Partial<GuardConfig>; source?: string },
): HumanGateHandoffResult;
export function resolveHookNow(nowOverride?: Date | number | string): Date;
export function getTraeScheduleWindow(date?: Date): ScheduleWindow;
export function findHeavySandboxViolation(
  cmd: string,
  options?: {
    cwd?: string;
    allowHeavyLocal?: boolean;
    largeWasmThresholdBytes?: number;
    heavyLinkScripts?: readonly string[];
    heavyKernelBuildPattern?: string;
  },
): string | null;
export function evaluatePreToolUse(
  payload: Record<string, unknown>,
  options?: {
    config?: GuardConfig;
    cwd?: string;
    allowHeavyLocal?: boolean;
    largeWasmThresholdBytes?: number;
  },
): GuardVerdict;
export function formatSessionStartOutput(context?: string): {
  hookSpecificOutput: { hookEventName: 'SessionStart'; additionalContext: string };
};
export function formatPreToolUseOutput(verdict: GuardVerdict): {
  hookSpecificOutput?: {
    hookEventName: 'PreToolUse';
    permissionDecision: 'deny';
    permissionDecisionReason: string;
  };
};
export function formatStopOutput(verdict: GuardVerdict): {
  decision?: 'block';
  reason?: string;
};
export function extractPendingTrackerTasks(body: string, trackerKind?: 'issue' | 'pr'): string[];
export function parseGithubRepoFromRemote(
  remoteUrl: string,
): { owner: string; repo: string } | null;
export function fetchGithubTrackerViaApi(params: {
  owner: string;
  repo: string;
  branch?: string;
  issueNum?: string;
  token?: string;
  fetchImpl?: typeof fetch;
}): Promise<TrackerResult | null>;
export function classifyCiRollup(items?: Array<Record<string, unknown>>): {
  failed: string[];
  pending: string[];
};
export function checkPrCiStatus(
  cwd: string,
  options?: {
    blockOnPending?: boolean;
    pollBudgetSeconds?: number;
    pollIntervalSeconds?: number;
  },
): Promise<CiState>;
export function evaluateStopHook(
  trackerBody: string,
  options?: {
    now?: Date | number | string;
    config?: GuardConfig;
    source?: string;
    trackerKind?: 'issue' | 'pr';
    gitState?: { dirty: boolean; unpushed: boolean };
    gateResult?: { ok: boolean; summary?: string };
    ciState?: CiState;
    prState?: string;
    isDraft?: boolean;
    labels?: ReadonlyArray<string | { name: string }>;
  },
): GuardVerdict;
