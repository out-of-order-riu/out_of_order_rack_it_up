import type {
  ApplicationInvariant,
  ConfirmationAttemptRecord,
  ExecutionContext,
  FindingType,
  FlakyFindingLog,
  Journey,
  JourneyExecutor,
  Perturbation,
  RunResult,
} from '../contracts.js';
import {
  classify,
  compareRun,
  type ClassificationResult,
  type ComparisonResult,
} from './compare.js';
import {
  extractInversions,
  isValidSchedule,
  scheduleFromInversions,
  type DependencyGraph,
} from './dependencyGraph.js';
import { computeFailureFingerprint } from './fingerprint.js';
import type { NoiseMask } from './noiseMask.js';
import { assignRequestIdentities } from './requestIdentity.js';

export interface MinimizationOptions {
  /** Maximum number of predicate evaluations allowed (default: 25). */
  maxEvaluations?: number;
  /** Cooperative cancellation signal. */
  signal?: AbortSignal;
  /**
   * Whether the baseline reference delivery order is known to pass (default: true).
   * Never assumes numeric initiation order [0..N-1] passes.
   */
  assumeReferencePasses?: boolean;
}

export interface MinimizationResult {
  /** True if `failingOrder` was valid against `graph`; false if rejected as invalid schedule. */
  valid: boolean;
  minimalOrder: number[];
  minimalSwaps: Array<[number, number]>;
  originalSwaps: Array<[number, number]>;
  evaluations: number;
  budgetExhausted: boolean;
  cancelled: boolean;
  /** Exact minimization guarantee provided (never claims global optimality unless proven). */
  guarantee: '1-minimal-relative-to-reference-order' | 'budget-limited-partial' | 'invalid-input';
}

export interface ConfirmationOptions {
  confirmRuns?: number;
  executionContext?: ExecutionContext;
  invariants?: readonly ApplicationInvariant<ComparisonResult>[];
  inputOutputBindings?: readonly import('../contracts.js').InputOutputBinding[];
  validateRun?: (run: RunResult, perturbation: Perturbation) => { valid: boolean; reason?: string };
}

export interface ConfirmationResult {
  confirmed: boolean;
  inconclusive: boolean;
  passed: number;
  total: number;
  attempts: ConfirmationAttemptRecord[];
  lastFailingRun?: RunResult;
  lastComparison?: ComparisonResult;
  lastClassification?: ClassificationResult;
  flakyLog?: FlakyFindingLog;
  inconclusiveReason?: string;
}

function partition<T>(items: readonly T[], chunks: number): T[][] {
  const result: T[][] = [];
  const len = items.length;
  const baseSize = Math.floor(len / chunks);
  const remainder = len % chunks;
  let offset = 0;

  for (let i = 0; i < chunks; i += 1) {
    const size = baseSize + (i < remainder ? 1 : 0);
    if (size > 0) {
      result.push(items.slice(offset, offset + size));
      offset += size;
    }
  }
  return result;
}

/**
 * DAG-aware delta-debugging (`ddmin`) over the inversion set of a failing reorder schedule
 * relative to the baseline's actual observed response delivery order (`graph.referenceDeliveryOrder`).
 *
 * Guarantee:
 * - Produces a **1-minimal valid schedule** with respect to the inversion set relative to
 *   `graph.referenceDeliveryOrder` (removing any single remaining inversion no longer reproduces
 *   the target failure), unless `maxEvaluations` or `signal` halts search early.
 * - Does NOT claim global optimality across all linear extensions of the DAG.
 * - Never assumes initiation order `[0..N-1]` is a passing schedule.
 */
export async function minimizeReorder(
  failingOrder: readonly number[],
  graph: DependencyGraph,
  isFailing: (order: number[]) => Promise<boolean>,
  options: MinimizationOptions = {},
): Promise<MinimizationResult> {
  const {
    maxEvaluations = 25,
    signal,
    assumeReferencePasses = true,
  } = options;

  const refOrder = graph.referenceDeliveryOrder;

  if (!isValidSchedule(failingOrder, graph)) {
    return {
      valid: false,
      minimalOrder: [...failingOrder],
      minimalSwaps: [],
      originalSwaps: [],
      evaluations: 0,
      budgetExhausted: false,
      cancelled: false,
      guarantee: 'invalid-input',
    };
  }

  const originalSwaps = extractInversions(failingOrder, refOrder);
  let bestOrder = [...failingOrder];
  let bestSwaps: Array<[number, number]> = [...originalSwaps];

  if (bestSwaps.length <= 1) {
    return {
      valid: true,
      minimalOrder: bestOrder,
      minimalSwaps: bestSwaps,
      originalSwaps,
      evaluations: 0,
      budgetExhausted: false,
      cancelled: false,
      guarantee: '1-minimal-relative-to-reference-order',
    };
  }

  const cache = new Map<string, boolean>([[failingOrder.join(','), true]]);
  if (assumeReferencePasses) {
    cache.set(refOrder.join(','), false);
  }

  const state = {
    evaluations: 0,
    budgetExhausted: false,
    cancelled: false,
  };
  const isHalted = (): boolean => state.budgetExhausted || state.cancelled;

  const trySubset = async (
    subset: ReadonlyArray<readonly [number, number]>,
  ): Promise<{ order: number[]; swaps: Array<[number, number]> } | null> => {
    if (signal?.aborted) {
      state.cancelled = true;
      return null;
    }
    const candidate = scheduleFromInversions(subset, graph, refOrder);
    if (!candidate || !isValidSchedule(candidate, graph)) {
      return null;
    }
    const candSwaps = extractInversions(candidate, refOrder);
    if (candSwaps.length >= bestSwaps.length) {
      return null;
    }

    const key = candidate.join(',');
    const cached = cache.get(key);
    if (cached !== undefined) {
      return cached ? { order: candidate, swaps: candSwaps } : null;
    }

    if (state.evaluations >= maxEvaluations) {
      state.budgetExhausted = true;
      return null;
    }

    state.evaluations += 1;
    const failed = await isFailing(candidate);
    cache.set(key, failed);
    return failed ? { order: candidate, swaps: candSwaps } : null;
  };

  let granularity = 2;

  while (bestSwaps.length > 1 && !isHalted()) {
    const chunks = partition(bestSwaps, granularity);
    let reduced = false;

    for (const chunk of chunks) {
      const hit = await trySubset(chunk);
      if (isHalted()) break;
      if (hit) {
        bestOrder = hit.order;
        bestSwaps = hit.swaps;
        granularity = 2;
        reduced = true;
        break;
      }
    }
    if (isHalted()) break;
    if (reduced) continue;

    if (granularity > 2) {
      for (let i = 0; i < chunks.length; i += 1) {
        const complement: Array<[number, number]> = [];
        for (let j = 0; j < chunks.length; j += 1) {
          if (i !== j) {
            const c = chunks[j];
            if (c) complement.push(...c);
          }
        }
        const hit = await trySubset(complement);
        if (isHalted()) break;
        if (hit) {
          bestOrder = hit.order;
          bestSwaps = hit.swaps;
          granularity = Math.max(granularity - 1, 2);
          reduced = true;
          break;
        }
      }
      if (isHalted()) break;
      if (reduced) continue;
    }

    if (granularity >= bestSwaps.length) {
      break;
    }
    granularity = Math.min(bestSwaps.length, granularity * 2);
  }

  return {
    valid: true,
    minimalOrder: bestOrder,
    minimalSwaps: bestSwaps,
    originalSwaps,
    evaluations: state.evaluations,
    budgetExhausted: state.budgetExhausted,
    cancelled: state.cancelled,
    guarantee:
      state.budgetExhausted || state.cancelled
        ? 'budget-limited-partial'
        : '1-minimal-relative-to-reference-order',
  };
}

/**
 * Independently reproduces a minimized perturbation `confirmRuns` times (default 3).
 *
 * Guarantees:
 * - Only valid executions count as reproductions (infrastructure crashes / unapplied
 *   perturbations yield `inconclusive: true`, NEVER confirmed findings).
 * - Every attempt is recorded in `attempts` for full auditability.
 * - All 3 runs must match the exact `targetFingerprint` (unrelated failures cannot confirm).
 */
export async function confirmReproducibility(
  journey: Journey,
  perturbation: Perturbation,
  targetFingerprint: string,
  expectedType: FindingType,
  baselineRef: RunResult,
  mask: NoiseMask,
  executor: JourneyExecutor,
  confirmRunsOrOptions: number | ConfirmationOptions = 3,
): Promise<ConfirmationResult> {
  const opts: ConfirmationOptions =
    typeof confirmRunsOrOptions === 'number'
      ? { confirmRuns: confirmRunsOrOptions }
      : confirmRunsOrOptions;

  const confirmRuns = opts.confirmRuns ?? 3;
  const attempts: ConfirmationAttemptRecord[] = [];
  let passed = 0;
  let invalidCount = 0;
  let lastInvalidReason: string | undefined;
  let lastFailingRun: RunResult | undefined;
  let lastComparison: ComparisonResult | undefined;
  let lastClassification: ClassificationResult | undefined;

  for (let i = 0; i < confirmRuns; i += 1) {
    if (opts.executionContext?.signal?.aborted) {
      invalidCount += 1;
      lastInvalidReason = 'Cancelled before confirmation attempt completed';
      attempts.push({
        attempt: i + 1,
        verdict: 'INCONCLUSIVE',
        validExecution: false,
        matchedFingerprint: false,
        failureReason: lastInvalidReason,
        durationMs: 0,
      });
      break;
    }

    let run: RunResult;
    try {
      run = await executor(journey, perturbation, opts.executionContext);
    } catch (err) {
      invalidCount += 1;
      lastInvalidReason = `Executor threw during confirmation: ${err instanceof Error ? err.message : String(err)}`;
      attempts.push({
        attempt: i + 1,
        verdict: 'INCONCLUSIVE',
        validExecution: false,
        matchedFingerprint: false,
        failureReason: lastInvalidReason,
        durationMs: 0,
      });
      continue;
    }

    if (opts.validateRun) {
      const check = opts.validateRun(run, perturbation);
      if (!check.valid) {
        invalidCount += 1;
        lastInvalidReason = check.reason ?? 'Invalid execution during confirmation';
        attempts.push({
          attempt: i + 1,
          verdict: 'INCONCLUSIVE',
          validExecution: false,
          matchedFingerprint: false,
          failureReason: lastInvalidReason,
          durationMs: run.durationMs,
        });
        continue;
      }
    }

    const comparison = compareRun(baselineRef, run, mask);
    const classification = classify(comparison, perturbation, {
      journey,
      baselineRef,
      perturbed: run,
      ...(opts.invariants !== undefined ? { invariants: opts.invariants } : {}),
      ...(opts.inputOutputBindings !== undefined
        ? { inputOutputBindings: opts.inputOutputBindings }
        : {}),
    });

    if (!classification) {
      attempts.push({
        attempt: i + 1,
        verdict: 'PASS',
        validExecution: true,
        matchedFingerprint: false,
        durationMs: run.durationMs,
      });
      continue;
    }

    if (classification.verdict === 'INCONCLUSIVE') {
      invalidCount += 1;
      lastInvalidReason = classification.reason;
      attempts.push({
        attempt: i + 1,
        verdict: 'INCONCLUSIVE',
        validExecution: false,
        matchedFingerprint: false,
        failureReason: classification.reason,
        durationMs: run.durationMs,
      });
      continue;
    }

    const identities = assignRequestIdentities(run.requestTimeline);
    const fp = computeFailureFingerprint(classification, comparison, identities);
    const matched = fp === targetFingerprint;
    attempts.push({
      attempt: i + 1,
      verdict: classification.verdict,
      validExecution: true,
      matchedFingerprint: matched,
      observedFingerprint: fp,
      ...(matched ? {} : { failureReason: `Fingerprint mismatch: observed ${fp}` }),
      durationMs: run.durationMs,
    });

    if (matched) {
      passed += 1;
      lastFailingRun = run;
      lastComparison = comparison;
      lastClassification = classification;
    }
  }

  if (passed === confirmRuns && lastFailingRun && lastComparison && lastClassification) {
    return {
      confirmed: true,
      inconclusive: false,
      passed,
      total: confirmRuns,
      attempts,
      lastFailingRun,
      lastComparison,
      lastClassification,
    };
  }

  if (invalidCount > 0) {
    return {
      confirmed: false,
      inconclusive: true,
      passed,
      total: confirmRuns,
      attempts,
      inconclusiveReason:
        lastInvalidReason ?? `${invalidCount}/${confirmRuns} confirmation runs were invalid`,
    };
  }

  return {
    confirmed: false,
    inconclusive: false,
    passed,
    total: confirmRuns,
    attempts,
    flakyLog: {
      journeyId: journey.id,
      findingType: expectedType,
      perturbation,
      fingerprint: targetFingerprint,
      passed,
      total: confirmRuns,
      reason: `Reproduced ${passed}/${confirmRuns} times for fingerprint ${targetFingerprint}; dropped as flaky`,
      attempts,
    },
  };
}
