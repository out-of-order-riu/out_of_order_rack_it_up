import type {
  ExplorationStrategy,
  ExplorationTelemetry,
  FailureMode,
  Journey,
  Perturbation,
  RunResult,
} from '../contracts.js';
import { buildDependencyGraph } from './dependencyGraph.js';
import { generateReorderSchedules, type RiskScoringWeights } from './exploration.js';
import { assignRequestIdentities } from './requestIdentity.js';

export const ALL_FAILURE_MODES: readonly FailureMode[] = [
  '500',
  'abort',
  'timeout',
  'malformed',
];

export interface FuzzerOptions {
  /** Number of unperturbed baseline runs to include (default: 3). */
  baselineCount?: number;
  /** Whether to emit `none` baseline perturbations at the start (default: true). */
  includeBaselines?: boolean;
  /** Hard cap on total reorder perturbations per journey (default: 20). */
  maxReorderPerturbations?: number;
  /** Hard cap on fault-injection perturbations per journey (default: 16). */
  maxFaultPerturbations?: number;
  /** Max random valid permutations when candidate count <= 6 (default: 5). */
  maxRandomPermutations?: number;
  /** Deterministic PRNG seed for reproducible schedule fuzzing (default: 1337). */
  randomSeed?: number;
  /** Whether to include `fail` perturbations across all 4 modes (default: true). */
  includeFailures?: boolean;
  /** Whether to include `duplicate` perturbations for POST steps (default: true). */
  includeDuplicates?: boolean;
  /** Whether to include stretch perturbations (`hang`, `navigate-away`) (default: false). */
  includeStretch?: boolean;
  /** Default delay (ms) for `duplicate` repeat-click perturbations (default: 30). */
  duplicateDelayMs?: number;
  /** Exploration strategy for reorder schedules (default: 'pairwise'). */
  explorationStrategy?: ExplorationStrategy;
  /** Optional custom weights when explorationStrategy is 'risk-guided' or 'adaptive'. */
  riskWeights?: Partial<RiskScoringWeights>;
  /** Hard bound on candidate pairs scored before schedule construction (default: 120). */
  maxCandidatePairsToScore?: number;
  /** Optional telemetry sink for bounded exploration statistics. */
  telemetryOut?: ExplorationTelemetry;
}

/**
 * Plans DAG-valid perturbations for a journey from a baseline RunResult.
 *
 * Key guarantees:
 * - Uses the baseline's observed response delivery order (`graph.referenceDeliveryOrder`),
 *   NOT initiation index order, as the reference schedule.
 * - Rejects schedule generation when baseline timing metadata is invalid (`graph.timingIssues`).
 * - Validates every generated reorder schedule against `isValidSchedule` before emission.
 * - Enforces explicit caps on reorder and fault-injection perturbations.
 */
export function planPerturbations(
  journey: Journey,
  baseline: RunResult,
  options: FuzzerOptions = {},
): Perturbation[] {
  const {
    baselineCount = 3,
    includeBaselines = true,
    maxReorderPerturbations = 20,
    maxFaultPerturbations = 16,
    maxRandomPermutations = 5,
    randomSeed = 1337,
    includeFailures = true,
    includeDuplicates = true,
    includeStretch = false,
    duplicateDelayMs = 30,
    explorationStrategy = 'pairwise',
    riskWeights,
    maxCandidatePairsToScore = 120,
    telemetryOut,
  } = options;

  const perturbations: Perturbation[] = [];
  const identities = assignRequestIdentities(baseline.requestTimeline);
  const identityByIndex = new Map<number, string>();
  for (let i = 0; i < baseline.requestTimeline.length; i += 1) {
    const ev = baseline.requestTimeline[i];
    const id = identities[i];
    if (ev && id) {
      identityByIndex.set(ev.index, id.key);
    }
  }

  // 1. Baselines
  if (includeBaselines) {
    for (let i = 0; i < baselineCount; i += 1) {
      perturbations.push({ kind: 'none' });
    }
  }

  // 2-4. Reorder schedules (strictly DAG-valid relative to actual observed delivery order)
  const graph = buildDependencyGraph(baseline.requestTimeline);
  const scoredSchedules = generateReorderSchedules(journey, graph, {
    strategy: explorationStrategy,
    maxReorderPerturbations,
    maxRandomPermutations,
    maxCandidatePairsToScore,
    randomSeed,
    ...(riskWeights !== undefined ? { weights: riskWeights } : {}),
    ...(telemetryOut !== undefined ? { telemetryOut } : {}),
  });

  for (const sched of scoredSchedules) {
    const deliveryIdentities = sched.deliveryOrder
      .map((idx) => identityByIndex.get(idx))
      .filter((k): k is string => k !== undefined);
    perturbations.push({
      kind: 'reorder',
      deliveryOrder: sched.deliveryOrder,
      swaps: sched.swaps,
      deliveryIdentities,
    });
  }

  // 5. Failure injection: each request in all 4 modes (bounded by maxFaultPerturbations)
  if (includeFailures && maxFaultPerturbations > 0) {
    let faultCount = 0;
    for (const ev of baseline.requestTimeline) {
      for (const mode of ALL_FAILURE_MODES) {
        if (faultCount >= maxFaultPerturbations) {
          break;
        }
        const identityKey = identityByIndex.get(ev.index);
        const failPert: Perturbation = {
          kind: 'fail',
          requestIndex: ev.index,
          mode,
        };
        if (identityKey !== undefined) {
          failPert.requestIdentityKey = identityKey;
        }
        perturbations.push(failPert);
        faultCount += 1;
      }
      if (faultCount >= maxFaultPerturbations) {
        break;
      }
    }
  }

  // 6. Duplicate POST steps
  if (includeDuplicates) {
    for (let stepIdx = 0; stepIdx < journey.steps.length; stepIdx += 1) {
      const step = journey.steps[stepIdx];
      if (step && step.httpMethod === 'POST') {
        perturbations.push({
          kind: 'duplicate',
          stepIndex: stepIdx,
          delayMs: duplicateDelayMs,
        });
      }
    }
  }

  // 7. Stretch perturbations (hung-request & navigate-away)
  if (includeStretch) {
    let hangCount = 0;
    for (const ev of baseline.requestTimeline) {
      if (hangCount >= maxFaultPerturbations) {
        break;
      }
      const identityKey = identityByIndex.get(ev.index);
      const hangPert: Perturbation = {
        kind: 'hang',
        requestIndex: ev.index,
        probeTimeoutMs: 5000,
      };
      if (identityKey !== undefined) {
        hangPert.requestIdentityKey = identityKey;
      }
      perturbations.push(hangPert);
      hangCount += 1;
    }

    const navTargetStep = journey.steps.find(
      (s, idx) => idx > 0 && s.url !== undefined && s.url !== journey.pageUrl,
    );
    if (navTargetStep?.url && baseline.requestTimeline.length > 0) {
      const firstReq = baseline.requestTimeline[0];
      if (firstReq) {
        const identityKey = identityByIndex.get(firstReq.index);
        const navPert: Perturbation = {
          kind: 'navigate-away',
          requestIndex: firstReq.index,
          navigateToUrl: navTargetStep.url,
          releaseAfterMs: 300,
        };
        if (identityKey !== undefined) {
          navPert.requestIdentityKey = identityKey;
        }
        perturbations.push(navPert);
      }
    }
  }

  return perturbations;
}
