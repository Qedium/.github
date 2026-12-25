#!/usr/bin/env node
/**
 * Domino v3 Order-Ideal (Chain + Orthogonal Chain) Integration-Branch Batching.
 * Zero external dependencies, native Node 24+ TypeScript (ESM).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import {
  classifyPrDomino,
  findBlockingLabels,
  normalizeCiStatusRollup,
  parseBlockedByRefs,
  parseCiRoutesManifest,
} from './pr-refresh-policy.ts';
import type {
  CiRunState,
  DominoPrCandidate,
  DominoTier,
  ParsedCiRoutes,
} from './pr-refresh-policy.ts';

const TIER_RANK: Readonly<Record<DominoTier, number>> = {
  docs_only: 0,
  leaf: 1,
  root: 2,
};

const HEX_SHA_RE = /^[0-9a-f]{7,64}$/i;
const SAFE_BRANCH_PREFIX_RE = /^[A-Za-z0-9._/-]+$/;

export interface OrderIdealPrCandidate extends DominoPrCandidate {
  readonly body?: string | null;
  readonly filesTruncated?: boolean;
  readonly labelsTruncated?: boolean;
  readonly contextsTruncated?: boolean;
  readonly statusCheckRollup?: unknown;
  readonly autoMerge?: boolean;
  readonly autoMergeRequest?: unknown;
  readonly mergeStateStatus?: string;
  readonly blockedBy?: readonly number[];
  readonly dependsOn?: readonly number[];
}

export interface RejectedPr {
  readonly number: number;
  readonly reason: string;
  readonly tier?: DominoTier;
  readonly effectiveTier?: DominoTier;
}

export interface BatchPlan {
  readonly action: 'build-batch' | 'fallback-single-head';
  readonly reason: string;
  readonly selected: readonly number[];
  readonly prHeads: Readonly<Record<string, string>>;
  readonly tiers: Readonly<Record<string, DominoTier>>;
  readonly effectiveTiers: Readonly<Record<string, DominoTier>>;
  readonly depths: Readonly<Record<string, number>>;
  readonly lanes: Readonly<Record<string, readonly string[]>>;
  readonly rejected: readonly RejectedPr[];
}

export type BlockersMapInput =
  Readonly<Record<string, readonly number[]>> | ReadonlyMap<number, readonly number[]>;

export interface ValidateOrderIdealBatchOptions {
  readonly candidates: readonly OrderIdealPrCandidate[];
  readonly ciRoutes?: ParsedCiRoutes | null;
  readonly maxBatchSize?: number;
  readonly minBatchSize?: number;
  readonly openBlockersByPr?: BlockersMapInput;
  readonly allowRootChains?: boolean;
  readonly rootInFlight?: boolean;
  readonly defaultBranch?: string;
}

export type PrHeadsInput =
  Readonly<Record<string, string>> | readonly (readonly [number, string])[];

export interface BuildIntegrationBranchOptions {
  readonly baseRef: string;
  readonly prHeads: PrHeadsInput;
  readonly orderedPrs?: readonly number[];
  readonly branchName: string;
  readonly repoDir: string;
}

export type BuildIntegrationBranchResult =
  | {
      readonly status: 'built';
      readonly branchName: string;
      readonly headSha: string;
      readonly mergedPrs: readonly number[];
    }
  | {
      readonly status: 'conflict';
      readonly branchName: string;
      readonly conflictingPr: number;
      readonly conflictingHead: string;
      readonly mergedPrs: readonly number[];
      readonly error: string;
    };

export interface EvaluateBatchOutcomeOptions {
  readonly ciConclusion: string;
  readonly orderedPrs: readonly number[];
  readonly branchName: string;
}

export interface BatchOutcome {
  readonly action: 'land-batch' | 'fallback-single-head';
  readonly reason: string;
  readonly orderedPrs: readonly number[];
  readonly branchName: string;
}

function normalizeFilePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
}

function maxTier(a: DominoTier, b: DominoTier): DominoTier {
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

function lookupBlockersFromMap(
  prNumber: number,
  openBlockersByPr: BlockersMapInput | undefined,
): readonly number[] {
  if (!openBlockersByPr) return [];
  if (openBlockersByPr instanceof Map) {
    return openBlockersByPr.get(prNumber) ?? [];
  }
  const rec = openBlockersByPr as Readonly<Record<string, readonly number[]>>;
  return rec[String(prNumber)] ?? [];
}

function emptyFallbackPlan(
  reason: string,
  rejected: readonly RejectedPr[] = [],
  tiers: Readonly<Record<string, DominoTier>> = {},
  effectiveTiers: Readonly<Record<string, DominoTier>> = {},
  depths: Readonly<Record<string, number>> = {},
  lanes: Readonly<Record<string, readonly string[]>> = {},
): BatchPlan {
  return {
    action: 'fallback-single-head',
    reason,
    selected: [],
    prHeads: {},
    tiers,
    effectiveTiers,
    depths,
    lanes,
    rejected,
  };
}

function resolvePrHeadsList(
  prHeads: PrHeadsInput,
  orderedPrs?: readonly number[],
): Array<[number, string]> {
  if (Array.isArray(prHeads)) {
    return prHeads.map(([pr, head]) => [pr, head]);
  }
  const rec = prHeads as Readonly<Record<string, string>>;
  if (orderedPrs && orderedPrs.length > 0) {
    const out: Array<[number, string]> = [];
    for (const pr of orderedPrs) {
      const head = rec[String(pr)];
      if (head !== undefined) out.push([pr, head]);
    }
    return out;
  }
  return Object.entries(rec).map(([k, v]) => [Number.parseInt(k, 10), v]);
}

/**
 * Select the largest Order-Ideal prefix from `members` (already sorted by `(depth, number)`)
 * with length `<= limit` such that every included PR has all of its internal blockers included.
 */
function takeOrderIdealPrefix(
  members: readonly number[],
  limit: number,
  internalBlockers: ReadonlyMap<number, readonly number[]>,
  memberSet: ReadonlySet<number>,
): { readonly included: number[]; readonly overflow: number[] } {
  if (limit <= 0) {
    return { included: [], overflow: [...members] };
  }
  const included: number[] = [];
  const includedSet = new Set<number>();
  const overflow: number[] = [];

  for (const prNum of members) {
    if (included.length >= limit) {
      overflow.push(prNum);
      continue;
    }
    const blockers = internalBlockers.get(prNum) ?? [];
    const allBlockersIncluded = blockers.every((u) => !memberSet.has(u) || includedSet.has(u));
    if (allBlockersIncluded) {
      included.push(prNum);
      includedSet.add(prNum);
    } else {
      overflow.push(prNum);
    }
  }

  return { included, overflow };
}

/**
 * Domino v3 Order-Ideal (Chain + Orthogonal Chain) batch planner.
 */
export function validateOrderIdealBatch(options: ValidateOrderIdealBatchOptions): BatchPlan {
  const {
    candidates,
    ciRoutes,
    openBlockersByPr,
    allowRootChains = true,
    rootInFlight = false,
    defaultBranch = 'main',
  } = options;
  const maxBatchSize = options.maxBatchSize ?? 4;
  const minBatchSize = options.minBatchSize ?? 2;

  if (!ciRoutes || !ciRoutes.valid) {
    return emptyFallbackPlan('missing-ci-routes');
  }
  if (
    !Number.isInteger(minBatchSize) ||
    !Number.isInteger(maxBatchSize) ||
    minBatchSize < 2 ||
    maxBatchSize < minBatchSize
  ) {
    return emptyFallbackPlan('invalid-batch-size');
  }
  if (candidates.length === 0) {
    return emptyFallbackPlan('no-candidates');
  }

  const candidateMap = new Map<number, OrderIdealPrCandidate>();
  const rejectionReason = new Map<number, string>();
  const rawFiles = new Map<number, readonly string[]>();
  const rawLanes = new Map<number, readonly string[]>();
  const rawTier = new Map<number, DominoTier>();
  const rejected: RejectedPr[] = [];

  // Phase 1: Deduplicate and run per-PR health checks.
  for (const pr of candidates) {
    if (candidateMap.has(pr.number)) {
      rejected.push({ number: pr.number, reason: 'duplicate-pr' });
      continue;
    }
    candidateMap.set(pr.number, pr);

    const cleanFiles = [...new Set(pr.changedFiles.map(normalizeFilePath).filter(Boolean))].sort();
    rawFiles.set(pr.number, cleanFiles);

    const classification = pr.filesTruncated
      ? { tier: 'root' as DominoTier, lanes: [] as readonly string[] }
      : classifyPrDomino(cleanFiles, ciRoutes);
    rawTier.set(pr.number, classification.tier);
    rawLanes.set(pr.number, classification.lanes);

    const labels = pr.labels ?? [];
    const blockingLabels = findBlockingLabels(
      labels,
      pr.headRefName,
      pr.baseRefName,
      pr.defaultBranch ?? defaultBranch,
    );
    const mergeableUpper = (pr.mergeable ?? 'MERGEABLE').toUpperCase();
    const mergeStateUpper = (pr.mergeStateStatus ?? '').toUpperCase();
    const ciState: CiRunState | undefined =
      pr.ciState ??
      (pr.statusCheckRollup !== undefined
        ? normalizeCiStatusRollup(pr.statusCheckRollup)
        : undefined);

    let reason: string | undefined;
    if (pr.isDraft) {
      reason = 'draft-pr';
    } else if (pr.isCrossRepository) {
      reason = 'cross-repo-pr';
    } else if (mergeableUpper === 'CONFLICTING' || mergeStateUpper === 'DIRTY') {
      reason = 'conflicting-pr';
    } else if (pr.filesTruncated) {
      reason = 'ineligible-tier:root';
    } else if (pr.labelsTruncated) {
      reason = 'labels-truncated';
    } else if (pr.contextsTruncated) {
      reason = 'contexts-truncated';
    } else if (blockingLabels.length > 0) {
      reason = 'blocking-label';
    } else if (ciState === 'FAILURE') {
      reason = 'failing-checks';
    } else if (cleanFiles.length === 0) {
      reason = 'missing-changed-files';
    }

    if (reason !== undefined) {
      rejectionReason.set(pr.number, reason);
    }
  }

  const allPrNumbers = [...candidateMap.keys()].sort((a, b) => a - b);

  // Phase 2: Build internal vs. external blocker graph.
  const internalBlockers = new Map<number, number[]>();
  const children = new Map<number, number[]>();
  const inDegree = new Map<number, number>();

  for (const num of allPrNumbers) {
    internalBlockers.set(num, []);
    children.set(num, []);
    inDegree.set(num, 0);
  }

  for (const num of allPrNumbers) {
    const pr = candidateMap.get(num)!;
    const blockerSet = new Set<number>();
    for (const b of lookupBlockersFromMap(num, openBlockersByPr)) {
      if (Number.isSafeInteger(b) && b > 0) blockerSet.add(b);
    }
    for (const b of pr.blockedBy ?? []) {
      if (Number.isSafeInteger(b) && b > 0) blockerSet.add(b);
    }
    for (const b of pr.dependsOn ?? []) {
      if (Number.isSafeInteger(b) && b > 0) blockerSet.add(b);
    }
    if (typeof pr.body === 'string' && pr.body.length > 0) {
      for (const b of parseBlockedByRefs(pr.body)) {
        blockerSet.add(b);
      }
    }

    const sortedBlockers = [...blockerSet].sort((a, b) => a - b);
    const internals: number[] = [];
    let hasExternal = false;

    for (const b of sortedBlockers) {
      if (candidateMap.has(b)) {
        internals.push(b);
        children.get(b)!.push(num);
        inDegree.set(num, (inDegree.get(num) ?? 0) + 1);
      } else {
        hasExternal = true;
      }
    }

    internalBlockers.set(num, internals);
    if (hasExternal && !rejectionReason.has(num)) {
      rejectionReason.set(num, 'open-blockers');
    }
  }

  // Phase 3: Kahn topological sort (detects cycles and nodes downstream of cycles).
  const queue: number[] = [];
  for (const num of allPrNumbers) {
    if ((inDegree.get(num) ?? 0) === 0) {
      queue.push(num);
    }
  }

  const topoOrder: number[] = [];
  for (let qi = 0; qi < queue.length; qi += 1) {
    const u = queue[qi]!;
    topoOrder.push(u);
    for (const v of children.get(u) ?? []) {
      const nextDeg = (inDegree.get(v) ?? 0) - 1;
      inDegree.set(v, nextDeg);
      if (nextDeg === 0) {
        queue.push(v);
      }
    }
  }

  const inTopoSet = new Set(topoOrder);
  for (const num of allPrNumbers) {
    if (!inTopoSet.has(num) && !rejectionReason.has(num)) {
      rejectionReason.set(num, 'blocker-cycle');
    }
  }

  // Phase 4: Propagate upstream-unhealthy, compute depths and monotonic effectiveTiers.
  const depths = new Map<number, number>();
  const effectiveTiers = new Map<number, DominoTier>();

  for (const num of topoOrder) {
    const blockers = internalBlockers.get(num) ?? [];
    if (!rejectionReason.has(num) && blockers.some((u) => rejectionReason.has(u))) {
      rejectionReason.set(num, 'upstream-unhealthy');
    }

    let depth = 0;
    let effTier: DominoTier = rawTier.get(num) ?? 'root';
    for (const u of blockers) {
      const uDepth = depths.get(u);
      if (uDepth !== undefined && uDepth + 1 > depth) {
        depth = uDepth + 1;
      }
      const uTier = effectiveTiers.get(u);
      if (uTier !== undefined) {
        effTier = maxTier(effTier, uTier);
      }
    }
    depths.set(num, depth);
    effectiveTiers.set(num, effTier);
  }

  // Ensure cycle/non-topo nodes still have tier records for diagnostics.
  for (const num of allPrNumbers) {
    if (!effectiveTiers.has(num)) {
      effectiveTiers.set(num, rawTier.get(num) ?? 'root');
    }
  }

  // Phase 5: Compute criticalPathLen and diamond-safe downstreamCount on healthy nodes.
  const healthySet = new Set<number>(allPrNumbers.filter((n) => !rejectionReason.has(n)));
  const criticalPathLen = new Map<number, number>();
  const descendants = new Map<number, Set<number>>();

  for (let i = topoOrder.length - 1; i >= 0; i -= 1) {
    const u = topoOrder[i]!;
    if (!healthySet.has(u)) continue;

    let maxChildPath = 0;
    const desc = new Set<number>();
    for (const v of children.get(u) ?? []) {
      if (!healthySet.has(v)) continue;
      const childLen = criticalPathLen.get(v) ?? 1;
      if (childLen > maxChildPath) maxChildPath = childLen;
      desc.add(v);
      const childDesc = descendants.get(v);
      if (childDesc) {
        for (const d of childDesc) desc.add(d);
      }
    }
    criticalPathLen.set(u, 1 + maxChildPath);
    descendants.set(u, desc);
  }

  const downstreamCount = new Map<number, number>();
  for (const num of healthySet) {
    downstreamCount.set(num, descendants.get(num)?.size ?? 0);
  }

  const tiersRecord: Record<string, DominoTier> = {};
  const effectiveTiersRecord: Record<string, DominoTier> = {};
  const depthsRecord: Record<string, number> = {};
  const lanesRecord: Record<string, readonly string[]> = {};

  for (const num of allPrNumbers) {
    const key = String(num);
    tiersRecord[key] = rawTier.get(num) ?? 'root';
    effectiveTiersRecord[key] = effectiveTiers.get(num) ?? 'root';
    const d = depths.get(num);
    if (d !== undefined) depthsRecord[key] = d;
    lanesRecord[key] = rawLanes.get(num) ?? [];
  }

  const recordRejection = (num: number, reason: string): void => {
    rejectionReason.set(num, reason);
    rejected.push({
      number: num,
      reason,
      tier: rawTier.get(num),
      effectiveTier: effectiveTiers.get(num),
    });
  };

  for (const num of allPrNumbers) {
    const reason = rejectionReason.get(num);
    if (reason !== undefined) {
      rejected.push({
        number: num,
        reason,
        tier: rawTier.get(num),
        effectiveTier: effectiveTiers.get(num),
      });
    }
  }

  // Phase 6: Group healthy PRs into weakly connected units on internal edges.
  const undirected = new Map<number, Set<number>>();
  for (const num of healthySet) {
    undirected.set(num, new Set());
  }
  for (const v of healthySet) {
    for (const u of internalBlockers.get(v) ?? []) {
      if (healthySet.has(u) && u !== v) {
        undirected.get(u)!.add(v);
        undirected.get(v)!.add(u);
      }
    }
  }

  const compareByDepthThenNumber = (a: number, b: number): number => {
    const dDiff = (depths.get(a) ?? 0) - (depths.get(b) ?? 0);
    return dDiff !== 0 ? dDiff : a - b;
  };

  interface Unit {
    readonly members: number[];
    readonly memberSet: Set<number>;
    readonly unitTier: DominoTier;
    readonly unitTierRank: number;
    readonly unitCriticalPath: number;
    readonly unitSize: number;
    readonly anyAutoMerge: boolean;
    readonly minPrNumber: number;
    readonly unitFiles: Set<string>;
    readonly unitLanes: Set<string>;
  }

  const visited = new Set<number>();
  const units: Unit[] = [];

  for (const start of [...healthySet].sort((a, b) => a - b)) {
    if (visited.has(start)) continue;
    const comp: number[] = [];
    const stack: number[] = [start];
    visited.add(start);

    while (stack.length > 0) {
      const curr = stack.pop()!;
      comp.push(curr);
      for (const next of undirected.get(curr) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          stack.push(next);
        }
      }
    }

    comp.sort(compareByDepthThenNumber);

    let unitTier: DominoTier = 'docs_only';
    let unitCriticalPath = 0;
    let anyAutoMerge = false;
    let minPrNumber = comp[0]!;
    const unitFiles = new Set<string>();
    const unitLanes = new Set<string>();

    for (const m of comp) {
      unitTier = maxTier(unitTier, effectiveTiers.get(m) ?? 'root');
      const cp = criticalPathLen.get(m) ?? 1;
      if (cp > unitCriticalPath) unitCriticalPath = cp;
      const pr = candidateMap.get(m)!;
      if (pr.autoMerge || pr.autoMergeRequest) anyAutoMerge = true;
      if (m < minPrNumber) minPrNumber = m;
      for (const f of rawFiles.get(m) ?? []) unitFiles.add(f);
      for (const lane of rawLanes.get(m) ?? []) unitLanes.add(lane);
    }

    units.push({
      members: comp,
      memberSet: new Set(comp),
      unitTier,
      unitTierRank: TIER_RANK[unitTier],
      unitCriticalPath,
      unitSize: comp.length,
      anyAutoMerge,
      minPrNumber,
      unitFiles,
      unitLanes,
    });
  }

  // Sort units deterministically.
  units.sort((a, b) => {
    if (a.unitTierRank !== b.unitTierRank) return a.unitTierRank - b.unitTierRank;
    if (a.unitCriticalPath !== b.unitCriticalPath) return b.unitCriticalPath - a.unitCriticalPath;
    if (a.unitSize !== b.unitSize) return b.unitSize - a.unitSize;
    const amA = a.anyAutoMerge ? 0 : 1;
    const amB = b.anyAutoMerge ? 0 : 1;
    if (amA !== amB) return amA - amB;
    return a.minPrNumber - b.minPrNumber;
  });

  const nonRootUnits: Unit[] = [];
  const rootChainUnits: Unit[] = [];

  for (const unit of units) {
    if (unit.unitTier === 'root') {
      if (unit.unitSize === 1) {
        recordRejection(unit.members[0]!, 'ineligible-tier:root');
      } else if (rootInFlight) {
        for (const m of unit.members) recordRejection(m, 'root-in-flight');
      } else if (!allowRootChains) {
        for (const m of unit.members) recordRejection(m, 'ineligible-tier:root');
      } else if (unit.unitSize < minBatchSize) {
        for (const m of unit.members) recordRejection(m, 'below-min-batch-size');
      } else {
        rootChainUnits.push(unit);
      }
    } else {
      nonRootUnits.push(unit);
    }
  }

  // Phase 7a: Greedy packing of orthogonal non-root units.
  const selectedNonRoot: number[] = [];
  const usedFiles = new Set<string>();
  const usedLanes = new Set<string>();
  const deferredForOverlap: Array<{
    readonly members: readonly number[];
    readonly reason: string;
  }> = [];

  for (const unit of nonRootUnits) {
    const remaining = maxBatchSize - selectedNonRoot.length;
    if (remaining <= 0) {
      deferredForOverlap.push({ members: unit.members, reason: 'batch-size-limit' });
      continue;
    }

    let filesOverlap = false;
    for (const f of unit.unitFiles) {
      if (usedFiles.has(f)) {
        filesOverlap = true;
        break;
      }
    }
    if (filesOverlap) {
      deferredForOverlap.push({ members: unit.members, reason: 'overlapping-files' });
      continue;
    }

    let lanesOverlap = false;
    for (const lane of unit.unitLanes) {
      if (usedLanes.has(lane)) {
        lanesOverlap = true;
        break;
      }
    }
    if (lanesOverlap) {
      deferredForOverlap.push({ members: unit.members, reason: 'overlapping-lanes' });
      continue;
    }

    const { included, overflow } = takeOrderIdealPrefix(
      unit.members,
      remaining,
      internalBlockers,
      unit.memberSet,
    );

    if (overflow.length > 0) {
      deferredForOverlap.push({ members: overflow, reason: 'batch-size-limit' });
    }

    for (const m of included) {
      selectedNonRoot.push(m);
      for (const f of rawFiles.get(m) ?? []) usedFiles.add(f);
      for (const lane of rawLanes.get(m) ?? []) usedLanes.add(lane);
    }
  }

  const buildPrHeads = (selected: readonly number[]): Record<string, string> => {
    const heads: Record<string, string> = {};
    for (const num of selected) {
      const head = candidateMap.get(num)?.headRefOid;
      if (head) heads[String(num)] = head;
    }
    return heads;
  };

  if (selectedNonRoot.length >= minBatchSize) {
    selectedNonRoot.sort(compareByDepthThenNumber);
    for (const entry of deferredForOverlap) {
      for (const m of entry.members) recordRejection(m, entry.reason);
    }
    for (const unit of rootChainUnits) {
      for (const m of unit.members) recordRejection(m, 'deferred-root-chain');
    }
    rejected.sort((a, b) => a.number - b.number);
    return {
      action: 'build-batch',
      reason: 'order-ideal-batch',
      selected: selectedNonRoot,
      prHeads: buildPrHeads(selectedNonRoot),
      tiers: tiersRecord,
      effectiveTiers: effectiveTiersRecord,
      depths: depthsRecord,
      lanes: lanesRecord,
      rejected,
    };
  }

  // Phase 7b: If non-root packing didn't reach minBatchSize, try exclusive root chain.
  const firstRootChain = rootChainUnits[0];
  if (firstRootChain) {
    const { included, overflow } = takeOrderIdealPrefix(
      firstRootChain.members,
      maxBatchSize,
      internalBlockers,
      firstRootChain.memberSet,
    );

    if (included.length >= minBatchSize) {
      included.sort(compareByDepthThenNumber);
      for (const m of selectedNonRoot) recordRejection(m, 'root-chain-exclusive');
      for (const entry of deferredForOverlap) {
        for (const m of entry.members) recordRejection(m, entry.reason);
      }
      for (const m of overflow) recordRejection(m, 'batch-size-limit');
      for (const unit of rootChainUnits.slice(1)) {
        for (const m of unit.members) recordRejection(m, 'root-chain-exclusive');
      }
      rejected.sort((a, b) => a.number - b.number);
      return {
        action: 'build-batch',
        reason: 'root-dep-chain-batch',
        selected: included,
        prHeads: buildPrHeads(included),
        tiers: tiersRecord,
        effectiveTiers: effectiveTiersRecord,
        depths: depthsRecord,
        lanes: lanesRecord,
        rejected,
      };
    }
  }

  // Fallback: not enough PRs to form a valid batch.
  for (const m of selectedNonRoot) recordRejection(m, 'below-min-batch-size');
  for (const entry of deferredForOverlap) {
    for (const m of entry.members) recordRejection(m, entry.reason);
  }
  for (const unit of rootChainUnits) {
    for (const m of unit.members) recordRejection(m, 'below-min-batch-size');
  }
  rejected.sort((a, b) => a.number - b.number);

  return emptyFallbackPlan(
    'insufficient-batch-size',
    rejected,
    tiersRecord,
    effectiveTiersRecord,
    depthsRecord,
    lanesRecord,
  );
}

/**
 * Construct a deterministic, safe integration branch name from a hex base SHA.
 */
export function makeIntegrationBranchName(baseSha: string, prefix = 'domino/leaf-batch-'): string {
  const cleanSha = baseSha.trim().toLowerCase();
  if (!HEX_SHA_RE.test(cleanSha)) {
    throw new Error(`Invalid hex SHA for integration branch name: "${baseSha}"`);
  }
  const cleanPrefix = prefix.trim();
  if (!cleanPrefix || !SAFE_BRANCH_PREFIX_RE.test(cleanPrefix) || cleanPrefix.includes('..')) {
    throw new Error(`Invalid branch prefix: "${prefix}"`);
  }
  return `${cleanPrefix}${cleanSha.slice(0, 12)}`;
}

/**
 * Full-chain TOCTOU check: returns sorted PR numbers whose head SHA drifted or is missing.
 */
export function verifyPlannedPrHeads(
  plannedHeads: PrHeadsInput,
  fetchedHeads: PrHeadsInput,
): number[] {
  const plannedList = resolvePrHeadsList(plannedHeads);
  const fetchedMap = new Map<number, string>(resolvePrHeadsList(fetchedHeads));
  const drifted: number[] = [];

  for (const [prNum, expectedSha] of plannedList) {
    const actualSha = fetchedMap.get(prNum);
    if (!actualSha || actualSha.trim().toLowerCase() !== expectedSha.trim().toLowerCase()) {
      drifted.push(prNum);
    }
  }

  return drifted.sort((a, b) => a - b);
}

function runGit(args: readonly string[], cwd: string): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Create an ephemeral worktree + integration branch and merge `prHeads` in exact topological order
 * using `git merge --no-ff`. Cleans up worktree (and deletes branch on conflict).
 */
export function buildIntegrationBranch(
  options: BuildIntegrationBranchOptions,
): BuildIntegrationBranchResult {
  const { baseRef, prHeads, orderedPrs, branchName, repoDir } = options;
  const entries = resolvePrHeadsList(prHeads, orderedPrs);
  const worktreeDir = mkdtempSync(join(tmpdir(), 'domino-batch-'));
  const mergedPrs: number[] = [];

  const cleanupWorktree = (): void => {
    try {
      runGit(['worktree', 'remove', '--force', worktreeDir], repoDir);
    } catch {
      // Ignore if worktree was already detached/removed.
    }
    try {
      rmSync(worktreeDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  };

  try {
    runGit(['worktree', 'add', '-B', branchName, worktreeDir, baseRef], repoDir);

    for (const [prNum, headSha] of entries) {
      try {
        runGit(
          [
            '-c',
            'user.name=Domino Batch Bot',
            '-c',
            'user.email=domino-bot@qedium.local',
            'merge',
            '--no-ff',
            '--no-edit',
            '-m',
            `Merge PR #${prNum} (${headSha.slice(0, 8)}) into ${branchName}`,
            headSha,
          ],
          worktreeDir,
        );
        mergedPrs.push(prNum);
      } catch (err) {
        try {
          runGit(['merge', '--abort'], worktreeDir);
        } catch {
          // Ignore if no merge is in progress.
        }
        cleanupWorktree();
        try {
          runGit(['branch', '-D', branchName], repoDir);
        } catch {
          // Ignore if branch was already deleted.
        }
        const message = err instanceof Error ? err.message : String(err);
        return {
          status: 'conflict',
          branchName,
          conflictingPr: prNum,
          conflictingHead: headSha,
          mergedPrs,
          error: message,
        };
      }
    }

    const headSha = runGit(['rev-parse', 'HEAD'], worktreeDir);
    cleanupWorktree();
    return {
      status: 'built',
      branchName,
      headSha,
      mergedPrs,
    };
  } catch (err) {
    cleanupWorktree();
    try {
      runGit(['branch', '-D', branchName], repoDir);
    } catch {
      // Ignore if branch was not created.
    }
    throw err;
  }
}

/**
 * Evaluate CI conclusion on the integration branch. Never bisects on failure.
 */
export function evaluateBatchOutcome(options: EvaluateBatchOutcomeOptions): BatchOutcome {
  const { ciConclusion, orderedPrs, branchName } = options;
  const normalized = ciConclusion.trim().toLowerCase();
  if (normalized === 'success') {
    return {
      action: 'land-batch',
      reason: 'integration-ci-success',
      orderedPrs: [...orderedPrs],
      branchName,
    };
  }
  return {
    action: 'fallback-single-head',
    reason: normalized ? `integration-ci-${normalized}` : 'integration-ci-non-success',
    orderedPrs: orderedPrs.slice(0, 1),
    branchName,
  };
}

function parseFlags(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (!arg.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(arg, next);
      i += 1;
    } else {
      flags.set(arg, 'true');
    }
  }
  return flags;
}

function readJsonStdin(): Record<string, unknown> {
  const raw = readFileSync(0, 'utf8').trim();
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected JSON object on stdin');
  }
  return parsed as Record<string, unknown>;
}

function readCiRoutesArg(filePath: string | undefined): ParsedCiRoutes | null {
  if (!filePath || !filePath.trim()) return null;
  try {
    return parseCiRoutesManifest(readFileSync(filePath.trim(), 'utf8'));
  } catch {
    return null;
  }
}

function runCli(argv: readonly string[]): void {
  const flags = parseFlags(argv);
  const input = readJsonStdin();

  if (flags.has('--plan')) {
    const ciRoutes =
      readCiRoutesArg(flags.get('--ci-routes')) ??
      (input.ciRoutes ? parseCiRoutesManifest(input.ciRoutes) : null);
    const rawPrs = Array.isArray(input.prs) ? input.prs : [];
    const candidates = rawPrs as OrderIdealPrCandidate[];
    const blockers = (input.openBlockersByPr ?? input.open_blockers_by_pr) as
      BlockersMapInput | undefined;
    const maxBatchSize = flags.has('--max-batch-size')
      ? Number.parseInt(flags.get('--max-batch-size') ?? '4', 10)
      : undefined;
    const minBatchSize = flags.has('--min-batch-size')
      ? Number.parseInt(flags.get('--min-batch-size') ?? '2', 10)
      : undefined;
    const rootInFlight = flags.get('--root-in-flight') === 'true' || Boolean(input.rootInFlight);
    const allowRootChains =
      flags.get('--allow-root-chains') !== undefined
        ? flags.get('--allow-root-chains') === 'true'
        : input.allowRootChains !== undefined
          ? Boolean(input.allowRootChains)
          : true;
    const defaultBranch = flags.get('--default-branch') ?? 'main';

    const plan = validateOrderIdealBatch({
      candidates,
      ciRoutes,
      maxBatchSize,
      minBatchSize,
      openBlockersByPr: blockers,
      allowRootChains,
      rootInFlight,
      defaultBranch,
    });
    console.log(JSON.stringify(plan));
    return;
  }

  if (flags.has('--verify-heads')) {
    const plannedHeads = (input.plannedHeads ?? {}) as PrHeadsInput;
    const fetchedHeads = (input.fetchedHeads ?? {}) as PrHeadsInput;
    const drifted = verifyPlannedPrHeads(plannedHeads, fetchedHeads);
    console.log(JSON.stringify({ ok: drifted.length === 0, drifted }));
    return;
  }

  if (flags.has('--build')) {
    const baseRef = String(input.baseRef ?? flags.get('--base-ref') ?? 'HEAD');
    const branchName = String(input.branchName ?? flags.get('--branch-name') ?? '');
    const repoDir = String(input.repoDir ?? flags.get('--repo-dir') ?? process.cwd());
    const prHeads = (input.prHeads ?? {}) as PrHeadsInput;
    const orderedPrs = Array.isArray(input.orderedPrs) ? (input.orderedPrs as number[]) : undefined;
    const result = buildIntegrationBranch({ baseRef, prHeads, orderedPrs, branchName, repoDir });
    console.log(JSON.stringify(result));
    return;
  }

  if (flags.has('--evaluate')) {
    const ciConclusion = String(input.ciConclusion ?? flags.get('--ci-conclusion') ?? '');
    const orderedPrs = Array.isArray(input.orderedPrs) ? (input.orderedPrs as number[]) : [];
    const branchName = String(input.branchName ?? flags.get('--branch-name') ?? '');
    const outcome = evaluateBatchOutcome({ ciConclusion, orderedPrs, branchName });
    console.log(JSON.stringify(outcome));
    return;
  }

  console.error('Usage: domino-leaf-batch.ts --plan | --verify-heads | --build | --evaluate');
  process.exit(2);
}

const isMainModule =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMainModule) {
  runCli(process.argv.slice(2));
}
