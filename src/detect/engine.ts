import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  ApplicationInvariant,
  BudgetReport,
  EngineEvent,
  ExecutionBudget,
  ExecutionContext,
  ExplorationStrategy,
  ExplorationTelemetry,
  ExploreResult,
  Finding,
  FindingType,
  FlakyFindingLog,
  InconclusiveExperimentLog,
  InputOutputBinding,
  Journey,
  JourneyExecutor,
  Perturbation,
  RequestEvent,
  RunResult,
  SafetyPolicy,
  SanitizationOptions,
  SkippedUnsafeExperimentLog,
  ViolationOrigin,
} from '../contracts.js';
import {
  AdaptiveScheduleQueue,
  type AdaptiveDecisionRecord,
  type AdaptiveOutcome,
} from './adaptive.js';
import {
  classify,
  compareRun,
  evaluateSingleRunInvariants,
  type ComparisonResult,
} from './compare.js';
import {
  buildDependencyGraph,
  computeReferenceDeliveryOrder,
  isValidSchedule,
  validateTimelineTiming,
  type DependencyGraph,
} from './dependencyGraph.js';
import { computeFailureFingerprint } from './fingerprint.js';
import { planPerturbations } from './fuzzer.js';
import { discoveryExclusion, generateJourneys } from './journeys.js';
import { recurringIdentityKeys, requiredIdentityKeys } from './eligibility.js';
import { FailureCutoff } from './failureCutoff.js';
import { confirmReproducibility, minimizeReorder } from './minimizer.js';
import { buildNoiseMask, type NoiseMaskConfig } from './noiseMask.js';
import { assignRequestIdentities, matchRequestTimelines } from './requestIdentity.js';
import {
  sanitizeText,
  sanitizeAdaptiveDecisionRecord,
  sanitizeFinding,
  sanitizeFlakyLog,
  sanitizeInconclusiveLog,
  sanitizeSkippedUnsafeLog,
} from './sanitize.js';

export interface EngineOptions {
  /** Single verified, read-only final-step failure check. */
  guidedFailure?: { journey: Journey; path: string; reorder?:boolean };
  baselineCount?: number;
  confirmRuns?: number;
  maxJourneysPerPage?: number;
  maxReorderPerturbations?: number;
  maxCandidatePairsToScore?: number;
  includeStretch?: boolean;
  outputPath?: string;
  budget?: ExecutionBudget;
  /** Pre-execution safety & authorization policy (default: read-only; mutations blocked unless authorized). */
  safetyPolicy?: SafetyPolicy;
  /** Optional real-time event callback for instrumentation and accurate discovery-time metrics. */
  onEvent?: (event: EngineEvent) => void;
  invariants?: readonly ApplicationInvariant<ComparisonResult>[];
  inputOutputBindings?: readonly InputOutputBinding[];
  noiseMaskConfig?: NoiseMaskConfig;
  sanitization?: SanitizationOptions;
  /**
   * Explicit opt-in compatibility mode for legacy 2-arg executors that omit `RunResult.execution`.
   * Default is `false` (strict execution validity required).
   */
  allowLegacyUnverifiedExecutor?: boolean;
  /** Legacy optional flag (explicit runtime cleanup acknowledgement is required to avoid unsafe overlap). */
  executorSupportsCancellation?: boolean;
  explorationStrategy?: ExplorationStrategy;
  randomSeed?: number;
}

export interface DetectionStats {
  journeysGenerated: number;
  totalRunsExecuted: number;
  confirmedFindings: number;
  suspectedFindings: number;
  flakyDropped: number;
  inconclusiveCount: number;
  skippedUnsafeCount: number;
  durationMs: number;
}

export interface DetectionReport {
  /** Sanitized confirmed findings (kept as `findings` for Member 3 backward compatibility). */
  findings: Finding[];
  /** Explicit alias for sanitized confirmed findings. */
  confirmedFindings: Finding[];
  /** Sanitized reproducible divergences without sufficient correctness-invariant proof. */
  suspectedFindings: Finding[];
  /** Valid executions that reproduced < 3/3 times. */
  flakyFindings: FlakyFindingLog[];
  /** Invalid executions, infrastructure crashes, unstable baselines, or unapplied perturbations. */
  inconclusiveExperiments: InconclusiveExperimentLog[];
  /** Experiments blocked before execution by the pre-execution SafetyPolicy (never bugs). */
  skippedUnsafeExperiments: SkippedUnsafeExperimentLog[];
  /** Bounded schedule exploration scalability telemetry. */
  explorationTelemetry: ExplorationTelemetry;
  /** Sanitized adaptive exploration decision traces keyed by journeyId. */
  adaptiveDecisionTraces: Record<string, AdaptiveDecisionRecord[]>;
  /** Execution budget consumption, exhaustion, and cancellation summary. */
  budgetReport: BudgetReport;
  /** Additive diagnostics. Older reports may omit coverage. */
  coverage?: DetectionCoverage;
  stats: DetectionStats;
}

type CoverageStop = 'deadline' | 'cancelled' | 'unsafe-overlap' | 'budget';

interface JourneyCoverage {
  workflow?: {
    source: 'automatic' | 'developer-supplied';
    attempted: boolean;
    completedReplays: number;
    expectedBehavior: 'unspecified' | 'observed' | 'missing';
    evaluation: 'inconclusive' | 'evaluated';
  };
  journeyId: string;
  disposition: 'not-started' | 'unsafe' | 'baseline-unusable' | 'no-correctness-checks' | 'evaluated' | 'partial';
  stop?: CoverageStop;
  executions: Record<'baseline' | 'perturbation' | 'minimization' | 'confirmation', number>;
  baselineIssue?: 'execution-failed' | 'unstable-state' | 'invalid-timing';
  eligibilityIssue?: 'nonrecurring-request' | 'no-request-pair';
  ineligiblePerturbations: number;
  cutoffSkipped: number;
  budgetSkipped: number;
  unsafePerturbations: number;
  invalidPerturbations: number;
  unappliedPerturbations: number;
  comparisonInconclusive: number;
  completedComparisons: number;
  passedBaselineChecks: number;
  confirmedBaselineViolations: number;
  resolvedFindings: number;
  unresolvedConfirmations: number;
  incompleteMinimizations: number;
}

export interface DetectionCoverage {
  excludedActions: Record<'failed-probe' | 'invalid-action', number>;
  journeys: JourneyCoverage[];
}

export interface ExecutionValidationResult {
  valid: boolean;
  reason?: string;
  reasonCode?: 'harness-failure' | 'perturbation-unapplied';
}

export interface ValidateExecutionOptions {
  journey?: Journey;
  baselineRef?: RunResult;
  graph?: DependencyGraph;
  allowLegacyUnverifiedExecutor?: boolean;
}

const READ_ONLY_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function extractOrigin(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Evaluates whether a journey/perturbation is potentially state-changing and whether the
 * configured `SafetyPolicy` authorizes executing it.
 *
 * Conservative defaults:
 * - Unknown HTTP methods or unannotated click/submit steps are NOT assumed read-only.
 * - Mutations (including their baselines) require `allowMutations: true` AND an environment
 *   of `'mock-synthetic'` or (`'isolated-disposable'` with `isolationVerified: true`).
 * - Production and shared environments are ALWAYS blocked for mutations.
 */
export function evaluateSafetyPolicy(
  journey: Journey,
  perturbation: Perturbation,
  policy: SafetyPolicy = {},
  baselineRef?: RunResult,
): { allowed: boolean; reason?: string } {
  // 1. Optional origin allowlist check
  if (policy.allowedOrigins && policy.allowedOrigins.length > 0) {
    const allowedSet = new Set(policy.allowedOrigins.map((o) => o.toLowerCase()));
    const pageOrigin = extractOrigin(journey.pageUrl);
    if (!pageOrigin || !allowedSet.has(pageOrigin)) {
      return {
        allowed: false,
        reason: `Target origin "${pageOrigin ?? journey.pageUrl}" is not in SafetyPolicy.allowedOrigins`,
      };
    }
  }

  // 2. Determine whether journey or perturbation is potentially state-changing
  const hasMutatingOrUnknownStep = journey.steps.some((step) => {
    if (step.action === 'goto' || step.action === 'wait' || step.action === 'navigate') {
      return false;
    }
    if (step.httpMethod !== undefined) {
      return !READ_ONLY_HTTP_METHODS.has(step.httpMethod.toUpperCase());
    }
    // Navigation link click with targetUrl and no httpMethod is read-only;
    // any other click/submit/input without explicit read-only method is treated conservatively.
    if (step.action === 'click' && step.url !== undefined) {
      return false;
    }
    return true;
  });

  const baselineHadMutation =
    baselineRef !== undefined &&
    baselineRef.requestTimeline.some(
      (ev) => !READ_ONLY_HTTP_METHODS.has(ev.method.toUpperCase()),
    );

  const isPotentiallyMutating =
    hasMutatingOrUnknownStep ||
    baselineHadMutation ||
    perturbation.kind === 'duplicate';

  if (!isPotentiallyMutating) {
    return { allowed: true };
  }

  if (policy.allowMutations !== true) {
    return {
      allowed: false,
      reason:
        'Blocked potentially state-changing experiment: SafetyPolicy.allowMutations is not enabled (read-only default)',
    };
  }

  const env = policy.environment ?? 'unknown';
  if (env === 'production' || env === 'shared') {
    return {
      allowed: false,
      reason: `Blocked state-changing experiment against "${env}" environment`,
    };
  }

  if (env === 'mock-synthetic') {
    return { allowed: true };
  }

  if (env === 'isolated-disposable' && policy.isolationVerified === true) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason:
      'Blocked state-changing experiment: requires SafetyPolicy.environment="mock-synthetic" or environment="isolated-disposable" with isolationVerified=true',
  };
}

function perturbationKey(p: Perturbation): string {
  switch (p.kind) {
    case 'none':
      return 'none';
    case 'reorder':
      return `reorder:${p.deliveryOrder.join(',')}`;
    case 'fail':
      return `fail:${p.requestIndex}:${p.mode}`;
    case 'duplicate':
      return `duplicate:${p.stepIndex}:${p.delayMs ?? 30}`;
    case 'hang':
      return `hang:${p.requestIndex}:${p.probeTimeoutMs ?? 5000}`;
    case 'navigate-away':
      return `navaway:${p.requestIndex}:${p.navigateToUrl}`;
  }
}

function perturbationsMatch(requested: Perturbation, reported: Perturbation): boolean {
  if (requested.kind !== reported.kind) return false;
  switch (requested.kind) {
    case 'none':
      return true;
    case 'reorder':
      return (
        reported.kind === 'reorder' &&
        requested.deliveryOrder.join(',') === reported.deliveryOrder.join(',')
      );
    case 'fail':
      return (
        reported.kind === 'fail' &&
        requested.requestIndex === reported.requestIndex &&
        requested.mode === reported.mode
      );
    case 'duplicate':
      return reported.kind === 'duplicate' && requested.stepIndex === reported.stepIndex;
    case 'hang':
      return reported.kind === 'hang' && requested.requestIndex === reported.requestIndex;
    case 'navigate-away':
      return (
        reported.kind === 'navigate-away' &&
        requested.requestIndex === reported.requestIndex &&
        requested.navigateToUrl === reported.navigateToUrl
      );
  }
}

function findTargetRequest(
  timeline: readonly RequestEvent[],
  requestIndex: number,
  requestIdentityKey?: string,
): RequestEvent | undefined {
  if (requestIdentityKey !== undefined) {
    const ids = assignRequestIdentities(timeline);
    const pos = ids.findIndex((id) => id.key === requestIdentityKey);
    if (pos >= 0) return timeline[pos];
  }
  return timeline.find((ev) => ev.index === requestIndex);
}

function matchesRequestedFailureMode(
  target: RequestEvent,
  mode: '500' | 'abort' | 'timeout' | 'malformed',
): boolean {
  if (target.failedMode !== undefined) {
    if (target.failedMode !== mode) {
      return false;
    }
    // Reject contradictory status codes paired with a claimed failedMode
    if (mode === '500' && target.status !== undefined && target.status < 500) {
      return false;
    }
    if (
      (mode === 'abort' || mode === 'timeout') &&
      target.status !== undefined &&
      target.status >= 200 &&
      target.status < 400
    ) {
      return false;
    }
    return true;
  }

  switch (mode) {
    case '500':
      return target.status !== undefined && target.status >= 500;
    case 'abort':
      return target.status === 0 || target.completed === false;
    case 'timeout':
      return (
        target.status === 0 ||
        target.status === 408 ||
        target.status === 504 ||
        target.completed === false
      );
    case 'malformed':
      // Malformed-response injection requires explicit target.failedMode === 'malformed';
      // a normally completed 200 response without failedMode is insufficient.
      return false;
  }
}

/**
 * Strictly validates whether a RunResult represents a trustworthy experiment execution.
 *
 * Implements independent cross-checks:
 * - Journey & perturbation identity
 * - Affirmative ExecutionMetadata (unless `allowLegacyUnverifiedExecutor: true`)
 * - Reorder: cross-checks requested order, executor-reported `observedOrder`, AND
 *   timeline-derived delivery order (`computeReferenceDeliveryOrder`)
 * - Fault injection: verifies target request & failure mode; permits legitimate downstream
 *   retry/recovery request differences when target fault is affirmatively verified
 * - Duplicate: verifies target step evidence while preserving client-side suppression
 * - Hang & Navigate-away: verifies pending/probe and navigation evidence
 */
export function validateRunExecution(
  run: RunResult,
  perturbation: Perturbation,
  baselineRefOrOptions?: RunResult | ValidateExecutionOptions,
  graphArg?: DependencyGraph,
): ExecutionValidationResult {
  let opts: ValidateExecutionOptions;
  if (baselineRefOrOptions && 'journeyId' in baselineRefOrOptions) {
    opts = {
      baselineRef: baselineRefOrOptions,
      ...(graphArg !== undefined ? { graph: graphArg } : {}),
    };
  } else {
    opts = baselineRefOrOptions ?? {};
  }

  const { journey, baselineRef, graph, allowLegacyUnverifiedExecutor = false } = opts;

  if (journey && run.journeyId !== journey.id) {
    return {
      valid: false,
      reason: `Journey identity mismatch: expected "${journey.id}", got "${run.journeyId}"`,
    };
  }

  if (!perturbationsMatch(perturbation, run.perturbation)) {
    return {
      valid: false,
      reason: `Perturbation identity mismatch: requested ${perturbationKey(perturbation)}, got ${perturbationKey(run.perturbation)}`,
    };
  }

  const exec = run.execution;
  if (!exec) {
    if (!allowLegacyUnverifiedExecutor) {
      return {
        valid: false,
        reason:
          'Missing RunResult.execution validity metadata (enable allowLegacyUnverifiedExecutor or wrap with adaptLegacyExecutor for legacy executors)',
      };
    }
  } else {
    if (
      exec.status === 'infrastructure-crash' ||
      exec.status === 'replay-failed' ||
      exec.status === 'timeout' ||
      exec.status === 'cancelled'
    ) {
      return {
        valid: false,
        reason:
          exec.failureReason ??
          `Execution status was ${exec.status} (infrastructure/harness failure, not an application bug)`,
        reasonCode: 'harness-failure',
      };
    }

    if (exec.status === 'ok' && (exec.timedOut || exec.cancelled)) {
      return {
        valid: false,
        reason: 'Contradictory ExecutionMetadata: status is "ok" while timedOut/cancelled is true',
      };
    }

    if (!exec.replayCompleted) {
      return {
        valid: false,
        reason: exec.failureReason ?? 'Journey replay did not complete',
      };
    }

    if (perturbation.kind !== 'none' && !exec.perturbationApplied) {
      return {
        valid: false,
        reason:
          exec.failureReason ??
          `Requested perturbation (${perturbation.kind}) was not applied during execution`,
        reasonCode: 'perturbation-unapplied',
      };
    }

    if (
      perturbation.kind === 'reorder' &&
      exec.requestedOrder &&
      exec.requestedOrder.join(',') !== perturbation.deliveryOrder.join(',')
    ) {
      return {
        valid: false,
        reason: `Contradictory ExecutionMetadata: requestedOrder [${exec.requestedOrder.join(', ')}] disagrees with perturbation [${perturbation.deliveryOrder.join(', ')}]`,
      };
    }

    if (exec.unmatchedRequests && exec.unmatchedRequests.length > 0) {
      return {
        valid: false,
        reason: `Unmatched requests during replay: ${exec.unmatchedRequests.join(', ')}`,
      };
    }

    if (exec.missingRequests && exec.missingRequests.length > 0) {
      return {
        valid: false,
        reason: `Missing expected requests during replay: ${exec.missingRequests.join(', ')}`,
      };
    }
  }

  const timingIssues = validateTimelineTiming(run.requestTimeline);
  if (timingIssues.length > 0) {
    return {
      valid: false,
      reason: `Invalid request timing metadata: ${timingIssues.join('; ')}`,
    };
  }

  // 4. Reorder: independent cross-check of requested, reported observedOrder, AND timeline-derived order
  if (perturbation.kind === 'reorder') {
    if (graph && !isValidSchedule(perturbation.deliveryOrder, graph)) {
      return {
        valid: false,
        reason: `Requested reorder schedule [${perturbation.deliveryOrder.join(', ')}] violates dependency DAG`,
      };
    }

    const timelineOrder = computeReferenceDeliveryOrder(run.requestTimeline);
    const reportedOrder = exec?.observedOrder;

    if (perturbation.deliveryOrder.length > 0 && timelineOrder.length === 0) {
      return {
        valid: false,
        reason: 'Empty requestTimeline for non-empty reorder schedule',
      };
    }

    if (
      reportedOrder !== undefined &&
      timelineOrder.length > 0 &&
      reportedOrder.join(',') !== timelineOrder.join(',')
    ) {
      return {
        valid: false,
        reason: `Contradictory reorder evidence: executor reported observedOrder [${reportedOrder.join(', ')}] but requestTimeline implies [${timelineOrder.join(', ')}]`,
      };
    }

    const effectiveOrder = timelineOrder.length > 0 ? timelineOrder : (reportedOrder ?? []);
    if (effectiveOrder.join(',') !== perturbation.deliveryOrder.join(',')) {
      return {
        valid: false,
        reason: `Observed response order [${effectiveOrder.join(', ')}] did not match requested order [${perturbation.deliveryOrder.join(', ')}]`,
      };
    }

    if (baselineRef) {
      const match = matchRequestTimelines(
        baselineRef.requestTimeline,
        run.requestTimeline,
        false,
      );
      if (match.ambiguous) {
        return {
          valid: false,
          reason: `Ambiguous request matching across repeated endpoints: ${match.ambiguousKeys.join(', ')}`,
        };
      }
      if (match.missingFromPerturbed.length > 0) {
        return {
          valid: false,
          reason: `Missing baseline request(s) in perturbed run: ${match.missingFromPerturbed.join(', ')}`,
        };
      }
      if (match.unexpectedInPerturbed.length > 0) {
        return {
          valid: false,
          reason: `Unexpected request(s) in perturbed run: ${match.unexpectedInPerturbed.join(', ')}`,
        };
      }
    }
  }

  // 5. Fail: verify target request & failure mode; tolerate legitimate downstream retries/recovery
  if (perturbation.kind === 'fail') {
    const target = findTargetRequest(
      run.requestTimeline,
      perturbation.requestIndex,
      perturbation.requestIdentityKey,
    );
    if (!target) {
      return {
        valid: false,
        reason: `Target request (index=${perturbation.requestIndex}) not observed in requestTimeline during fail(${perturbation.mode})`,
      };
    }
    if (!matchesRequestedFailureMode(target, perturbation.mode)) {
      return {
        valid: false,
        reason: `Target request (index=${perturbation.requestIndex}) did not exhibit affirmative evidence of requested failure mode "${perturbation.mode}" (status=${String(target.status)}, completed=${String(target.completed)}, failedMode=${String(target.failedMode)})`,
      };
    }
    if (baselineRef) {
      const match = matchRequestTimelines(
        baselineRef.requestTimeline,
        run.requestTimeline,
        true, // Permit legitimate downstream retry/recovery requests when target fault is verified!
      );
      if (match.ambiguous) {
        return {
          valid: false,
          reason: `Ambiguous request matching during fail: ${match.ambiguousKeys.join(', ')}`,
        };
      }
    }
  }

  // 6. Hang: verify target request present and pending/probed
  if (perturbation.kind === 'hang') {
    const target = findTargetRequest(
      run.requestTimeline,
      perturbation.requestIndex,
      perturbation.requestIdentityKey,
    );
    if (!target) {
      return {
        valid: false,
        reason: `Target request (index=${perturbation.requestIndex}) missing from requestTimeline during hang`,
      };
    }
    const threshold = perturbation.probeTimeoutMs ?? 5000;
    const showsPending =
      target.completed === false ||
      target.status === 0 ||
      target.deliveredAt >= threshold ||
      run.hangProbe !== undefined;
    if (!showsPending) {
      return {
        valid: false,
        reason: `Target request (index=${perturbation.requestIndex}) completed normally without hang/probe evidence`,
      };
    }
  }

  // 7. Navigate-away: verify target request present and navigation occurred
  if (perturbation.kind === 'navigate-away') {
    const target = findTargetRequest(
      run.requestTimeline,
      perturbation.requestIndex,
      perturbation.requestIdentityKey,
    );
    if (!target) {
      return {
        valid: false,
        reason: `Target request (index=${perturbation.requestIndex}) missing from requestTimeline during navigate-away`,
      };
    }
    if (baselineRef && run.finalUrl === baselineRef.finalUrl && baselineRef.finalUrl !== perturbation.navigateToUrl) {
      return {
        valid: false,
        reason: `Navigate-away did not leave origin page "${baselineRef.finalUrl}" toward "${perturbation.navigateToUrl}"`,
      };
    }
  }

  // 8. Duplicate: verify target step validity & interaction evidence while preserving client-side suppression
  if (perturbation.kind === 'duplicate') {
    if (journey && (perturbation.stepIndex < 0 || perturbation.stepIndex >= journey.steps.length)) {
      return {
        valid: false,
        reason: `Duplicate perturbation stepIndex=${perturbation.stepIndex} out of bounds`,
      };
    }
    const dupInfo = exec?.duplicateInteraction;
    const stepRequests = run.requestTimeline.filter(
      (ev) => ev.stepIndex === perturbation.stepIndex,
    );
    if (dupInfo !== undefined) {
      if (dupInfo.stepIndex !== perturbation.stepIndex) {
        return {
          valid: false,
          reason: `Contradictory duplicateInteraction: reported stepIndex=${dupInfo.stepIndex}, requested stepIndex=${perturbation.stepIndex}`,
        };
      }
      if (dupInfo.attemptsExecuted < 1) {
        return {
          valid: false,
          reason: `Invalid duplicateInteraction: attemptsExecuted=${dupInfo.attemptsExecuted} (< 1)`,
        };
      }
      if (dupInfo.attemptsExecuted < 2 && dupInfo.suppressedByClientUi !== true) {
        return {
          valid: false,
          reason: `Duplicate interaction did not execute a 2nd attempt (attemptsExecuted=${dupInfo.attemptsExecuted}) without client-UI suppression`,
        };
      }
      if (dupInfo.suppressedByClientUi === true && stepRequests.length >= 2) {
        return {
          valid: false,
          reason: `Contradictory duplicateInteraction: suppressedByClientUi=true but ${stepRequests.length} requests were dispatched for stepIndex=${perturbation.stepIndex}`,
        };
      }
    }
    if (baselineRef) {
      if (baselineRef.requestTimeline.length > 0 && run.requestTimeline.length === 0) {
        return {
          valid: false,
          reason: 'Empty requestTimeline on duplicate perturbation when baseline fired requests',
        };
      }
      const match = matchRequestTimelines(
        baselineRef.requestTimeline,
        run.requestTimeline,
        true,
      );
      if (match.missingFromPerturbed.length > 0) {
        return {
          valid: false,
          reason: `Missing baseline request(s) during duplicate replay: ${match.missingFromPerturbed.join(', ')}`,
        };
      }
    }
  }

  return { valid: true };
}

function hasExplicitCleanupAckError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null && 'cleanupAcknowledged' in err) {
    return (err as { cleanupAcknowledged?: unknown }).cleanupAcknowledged === true;
  }
  return false;
}

function buildSummary(
  type: FindingType,
  journey: Journey,
  perturbation: Perturbation,
  comparison: ComparisonResult,
  verdict: 'CONFIRMED' | 'SUSPECTED',
): string {
  const prefix = verdict === 'SUSPECTED' ? '[Suspected] ' : '';
  switch (type) {
    case 'race-reorder': {
      const orderStr =
        perturbation.kind === 'reorder'
          ? `[${perturbation.deliveryOrder.join(', ')}]`
          : 'reordered';
      return `${prefix}Delivering responses in order ${orderStr} during "${journey.name}" diverged from baseline state`;
    }
    case 'double-submit':
      return comparison.duplicateEvidence.duplicateRecordObserved
        ? `${prefix}Duplicate submission during "${journey.name}" created duplicated persisted records`
        : `${prefix}Duplicate submission during "${journey.name}" showed multiple accepted requests without isolated deduplication proof`;
    case 'unhandled-failure': {
      const modeStr = perturbation.kind === 'fail' ? perturbation.mode : 'fault';
      return `${prefix}Injecting ${modeStr} failure during "${journey.name}" left the UI stuck (${comparison.uiStuck.reasons.join(', ') || 'unrecovered'})`;
    }
    case 'hung-request':
      return `${prefix}Hanging request during "${journey.name}" left the UI unresponsive`;
    case 'navigate-away':
      return `${prefix}Delayed response after navigating away during "${journey.name}" leaked stale state onto the destination page`;
    case 'console-error':
      return `${prefix}Perturbation during "${journey.name}" triggered unhandled application exception(s): ${comparison.consoleAnalysis.unhandledAppExceptions[0] ?? 'unknown error'}`;
  }
}

export async function runDetectionEngine(
  explore: ExploreResult,
  executor: JourneyExecutor,
  options: EngineOptions = {},
): Promise<DetectionReport> {
  const startTime = Date.now();
  const budget = options.budget ?? {};

  const baselineCount = budget.baselineCount ?? options.baselineCount ?? 3;
  const confirmRuns = budget.confirmRuns ?? options.confirmRuns ?? 3;
  const maxJourneysPerPage = options.maxJourneysPerPage ?? 10;
  const maxReorderExperiments =
    budget.maxReorderExperiments ?? options.maxReorderPerturbations ?? 20;
  const maxFaultExperiments = budget.maxFaultExperiments ?? 16;
  const maxTotalExperiments = budget.maxTotalExperiments ?? 500;
  const maxExperimentsPerJourney = budget.maxExperimentsPerJourney ?? 60;
  const maxMinimizationEvaluations = budget.maxMinimizationEvaluations ?? 25;
  const maxCandidatePairsToScore = options.maxCandidatePairsToScore ?? 120;
  const executionTimeoutMs = budget.executionTimeoutMs ?? 30_000;
  const maxScanDurationMs = budget.maxScanDurationMs ?? 300_000;
  const cleanupGraceMs = budget.cleanupGraceMs ?? 50;
  const scanSignal = budget.signal;
  const includeStretch = options.includeStretch ?? false;
  const outputPath = options.outputPath;
  const safetyPolicy = options.safetyPolicy ?? {};
  const onEvent = options.onEvent;
  const invariants = options.invariants ?? [];
  const inputOutputBindings = options.inputOutputBindings ?? [];
  const sanitizationOpts = options.sanitization ?? {};
  const allowLegacyUnverifiedExecutor = options.allowLegacyUnverifiedExecutor ?? false;
  const explorationStrategy = options.explorationStrategy ?? 'pairwise';
  const randomSeed = options.randomSeed ?? 1337;

  let totalExperiments = 0;
  let baselineRunsUsed = 0;
  let perturbationRunsUsed = 0;
  let minimizationEvaluationsUsed = 0;
  let confirmationRunsUsed = 0;
  let skippedExperiments = 0;
  let interruptedExperiments = 0;

  const explorationTelemetry: ExplorationTelemetry = {
    candidatePairsGenerated: 0,
    candidatePairsScored: 0,
    candidatePairsPruned: 0,
    schedulesScored: 0,
    uniqueSchedulesExplored: 0,
    adaptiveNeighborsGenerated: 0,
    maxQueueSizeObserved: 0,
    planningDurationMs: 0,
  };

  const adaptiveDecisionTraces: Record<string, AdaptiveDecisionRecord[]> = {};

  const budgetState = {
    exhausted: false,
    cancelled: false,
    cancellationRequested: false,
    cancellationAcknowledged: false,
    unsafeOverlapHalted: false,
    reason: undefined as string | undefined,
    stop: undefined as CoverageStop | undefined,
  };
  const coverage: DetectionCoverage = {
    excludedActions: { 'failed-probe': 0, 'invalid-action': 0 },
    journeys: [],
  };
  let activeCoverage: JourneyCoverage | undefined;
  const isBudgetHalted = (): boolean =>
    budgetState.exhausted || budgetState.cancelled || budgetState.unsafeOverlapHalted;

  const checkBudget = (journeyRunsUsed: number): boolean => {
    if (budgetState.unsafeOverlapHalted) return false;
    if (scanSignal?.aborted) {
      budgetState.cancellationRequested = true;
      budgetState.cancelled = true;
      budgetState.exhausted = true;
      budgetState.reason = 'Scan cancelled via AbortSignal';
      budgetState.stop = 'cancelled';
      return false;
    }
    if (Date.now() - startTime >= maxScanDurationMs) {
      budgetState.exhausted = true;
      budgetState.reason = `Overall scan deadline (${maxScanDurationMs}ms) reached`;
      budgetState.stop = 'deadline';
      return false;
    }
    if (totalExperiments >= maxTotalExperiments) {
      budgetState.exhausted = true;
      budgetState.reason = `Total experiment budget (${maxTotalExperiments}) exhausted`;
      budgetState.stop = 'budget';
      return false;
    }
    if (journeyRunsUsed >= maxExperimentsPerJourney) {
      return false;
    }
    return true;
  };

  const executeWithGuard = async (
    journey: Journey,
    perturbation: Perturbation,
    category: 'baseline' | 'perturbation' | 'minimization' | 'confirmation',
  ): Promise<{
    run?: RunResult;
    errorReason?: string;
    interrupted?: boolean;
    cleanupAcknowledged?: boolean;
    acknowledgedExecutionTimeout?: boolean;
  }> => {
    if (activeCoverage) activeCoverage.executions[category] += 1;
    totalExperiments += 1;
    if (category === 'baseline') baselineRunsUsed += 1;
    else if (category === 'perturbation') perturbationRunsUsed += 1;
    else if (category === 'minimization') minimizationEvaluationsUsed += 1;
    else confirmationRunsUsed += 1;

    const remainingScanMs = Math.max(0, maxScanDurationMs - (Date.now() - startTime));
    const effectiveTimeoutMs = Math.min(executionTimeoutMs, remainingScanMs);

    const execController = new AbortController();
    const onScanAbort = (): void => {
      budgetState.cancellationRequested = true;
      execController.abort(new Error('Scan aborted via AbortSignal'));
    };

    if (scanSignal) {
      if (scanSignal.aborted) {
        onScanAbort();
      } else {
        scanSignal.addEventListener('abort', onScanAbort, { once: true });
      }
    }

    const context: ExecutionContext = {
      signal: execController.signal,
      timeoutMs: effectiveTimeoutMs,
    };

    const settleState = {
      settled: false,
      result: undefined as RunResult | undefined,
      rejectedError: undefined as unknown,
    };
    const isSettled = (): boolean => settleState.settled;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const executionTimeout = new Error(`Execution timed out after ${effectiveTimeoutMs}ms`);
    let abortRejectListener: (() => void) | undefined;

    const execPromise = Promise.resolve()
      .then(() => executor(journey, perturbation, context))
      .then((res) => {
        settleState.settled = true;
        settleState.result = res;
        return res;
      });
    execPromise.catch((e: unknown) => {
      settleState.settled = true;
      settleState.rejectedError = e;
    });

    try {
      const guards: Array<Promise<RunResult>> = [execPromise];

      if (Number.isFinite(effectiveTimeoutMs) && effectiveTimeoutMs > 0) {
        guards.push(
          new Promise<RunResult>((_resolve, reject) => {
            timer = setTimeout(() => {
              budgetState.cancellationRequested = true;
              execController.abort(executionTimeout);
              reject(executionTimeout);
            }, effectiveTimeoutMs);
          }),
        );
      } else if (remainingScanMs <= 0) {
        budgetState.exhausted = true;
        budgetState.reason = `Overall scan deadline (${maxScanDurationMs}ms) reached`;
        budgetState.stop = 'deadline';
        return { errorReason: budgetState.reason, interrupted: true };
      }

      guards.push(
        new Promise<RunResult>((_resolve, reject) => {
          abortRejectListener = (): void => {
            reject(new Error('Execution aborted by AbortSignal'));
          };
          if (execController.signal.aborted) {
            abortRejectListener();
            return;
          }
          execController.signal.addEventListener('abort', abortRejectListener, { once: true });
        }),
      );

      const run = await Promise.race(guards);
      if (run.execution?.cleanupAcknowledged || run.execution?.underlyingCancelled) {
        budgetState.cancellationAcknowledged = true;
      }
      if (run.execution?.status === 'cancelled' || run.execution?.cancelled) {
        budgetState.cancelled = true;
        budgetState.exhausted = true;
        budgetState.cancellationRequested = true;
        budgetState.reason = 'Executor cancelled execution';
        budgetState.stop = 'cancelled';
      }
      if ((run.execution?.status === 'timeout' || run.execution?.timedOut || budgetState.cancelled) &&
          run.execution?.cleanupAcknowledged === false && !run.execution.underlyingCancelled) {
        budgetState.unsafeOverlapHalted = true;
        budgetState.exhausted = true;
        budgetState.reason = 'Executor reported unsuccessful cleanup after interruption';
        budgetState.stop = 'unsafe-overlap';
      }
      return { run };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAbortOrTimeout =
        execController.signal.aborted ||
        Boolean(scanSignal?.aborted) ||
        msg.includes('timed out') ||
        msg.includes('aborted');

      if (isAbortOrTimeout) {
        interruptedExperiments += 1;
        budgetState.cancellationRequested = true;

        if (!isSettled() && cleanupGraceMs > 0) {
          let graceTimer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            execPromise.catch(() => undefined),
            new Promise<void>((resolve) => {
              graceTimer = setTimeout(resolve, cleanupGraceMs);
            }),
          ]);
          if (graceTimer !== undefined) {
            clearTimeout(graceTimer);
          }
        }

        const didSettle = isSettled();
        // P1: Require EXPLICIT runtime cleanup acknowledgement — never infer from static flag or mere rejection!
        const explicitCleanupAck =
          didSettle &&
          (Boolean(settleState.result?.execution?.cleanupAcknowledged) ||
            Boolean(settleState.result?.execution?.underlyingCancelled) ||
            hasExplicitCleanupAckError(settleState.rejectedError));

        if (explicitCleanupAck) {
          budgetState.cancellationAcknowledged = true;
        } else {
          // Cleanup could NOT be established -> halt safely to prevent overlapping executions against leaked resources!
          budgetState.unsafeOverlapHalted = true;
          budgetState.stop = 'unsafe-overlap';
          budgetState.exhausted = true;
          budgetState.reason = didSettle
            ? 'Executor settled after timeout/abort without explicit cleanup acknowledgement; halted safely to prevent unsafe overlap'
            : 'Executor did not acknowledge termination after timeout/abort; halted safely to prevent unsafe overlapping executions';
        }

        if (scanSignal?.aborted) {
          budgetState.cancelled = true;
          budgetState.exhausted = true;
          budgetState.reason = budgetState.reason ?? 'Scan cancelled via AbortSignal';
          budgetState.stop ??= 'cancelled';
        } else if (Date.now() - startTime >= maxScanDurationMs && !budgetState.unsafeOverlapHalted) {
          budgetState.exhausted = true;
          budgetState.reason = `Overall scan deadline (${maxScanDurationMs}ms) reached`;
          budgetState.stop = 'deadline';
        }

        return {
          interrupted: true,
          cleanupAcknowledged: explicitCleanupAck,
          acknowledgedExecutionTimeout: execController.signal.reason === executionTimeout &&
            explicitCleanupAck && !isBudgetHalted(),
          errorReason: `${msg} (cancellationRequested=true, cancellationAcknowledged=${String(explicitCleanupAck)})`,
        };
      }

      return { errorReason: msg };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (scanSignal) scanSignal.removeEventListener('abort', onScanAbort);
      if (abortRejectListener) {
        execController.signal.removeEventListener('abort', abortRejectListener);
      }
    }
  };

  const guided = options.guidedFailure;
  if (guided && (!/^http:\/\/127\.0\.0\.1:/.test(explore.baseUrl) ||
    guided.journey.pageUrl !== explore.baseUrl || guided.journey.template !== (guided.reorder ? 'rapid-reinput' : 'failure') ||
    safetyPolicy.allowMutations || guided.journey.steps.length > 8 ||
    guided.journey.steps.some(step=>step.httpMethod !== 'GET' || !['click','input'].includes(step.action)))) {
    throw new Error('Invalid guided evaluation');
  }
  const journeys = guided ? [guided.journey] : generateJourneys(explore.actions, {
    maxPerPage: maxJourneysPerPage,
  });
  for (const action of explore.actions) {
    const exclusion = discoveryExclusion(action);
    if (exclusion) coverage.excludedActions[exclusion] += 1;
  }

  const confirmedFindings: Finding[] = [];
  const suspectedFindings: Finding[] = [];
  const flakyFindings: FlakyFindingLog[] = [];
  const inconclusiveExperiments: InconclusiveExperimentLog[] = [];
  const skippedUnsafeExperiments: SkippedUnsafeExperimentLog[] = [];

  const confirmedFingerprints = new Set<string>();
  const suspectedFingerprints = new Set<string>();
  const attemptedCandidates = new Set<string>();
  let findingSeq = 0;

  for (const journey of journeys) {
    const journeyCoverage: JourneyCoverage = {
      workflow: {
        source: guided ? 'developer-supplied' : 'automatic', attempted: false, completedReplays: 0,
        expectedBehavior: guided ? 'missing' : 'unspecified', evaluation: 'inconclusive',
      },
      journeyId: sanitizeText(journey.id, sanitizationOpts),
      disposition: 'not-started',
      executions: { baseline: 0, perturbation: 0, minimization: 0, confirmation: 0 },
      ineligiblePerturbations: 0,
      cutoffSkipped: 0,
      budgetSkipped: 0,
      unsafePerturbations: 0,
      invalidPerturbations: 0,
      unappliedPerturbations: 0,
      comparisonInconclusive: 0,
      completedComparisons: 0,
      passedBaselineChecks: 0,
      confirmedBaselineViolations: 0,
      resolvedFindings: 0,
      unresolvedConfirmations: 0,
      incompleteMinimizations: 0,
    };
    coverage.journeys.push(journeyCoverage);
    activeCoverage = journeyCoverage;
    if (isBudgetHalted() || !checkBudget(0)) {
      journeyCoverage.stop = budgetState.stop ?? 'budget';
      skippedExperiments += 1;
      continue;
    }

    // P0: Pre-execution safety policy check BEFORE running baselines!
    const baseSafety = evaluateSafetyPolicy(journey, { kind: 'none' }, safetyPolicy);
    if (!baseSafety.allowed) {
      journeyCoverage.disposition = 'unsafe';
      const reason = baseSafety.reason ?? 'Blocked by SafetyPolicy';
      skippedUnsafeExperiments.push(
        sanitizeSkippedUnsafeLog(
          {
            journeyId: journey.id,
            perturbation: { kind: 'none' },
            reason,
            blockedByPolicy: true,
          },
          sanitizationOpts,
        ),
      );
      onEvent?.({ kind: 'unsafe-skipped', journeyId: journey.id, reason });
      continue;
    }

    let journeyRunsUsed = 0;

    // 1. Collect unperturbed baselines
    const baselines: RunResult[] = [];
    let baselineInvalidReason: string | undefined;

    for (let i = 0; i < baselineCount; i += 1) {
      if (!checkBudget(journeyRunsUsed)) {
        skippedExperiments += baselineCount - i;
        journeyCoverage.budgetSkipped += baselineCount - i;
        journeyCoverage.stop = budgetState.stop ?? 'budget';
        break;
      }
      journeyRunsUsed += 1;
      const execRes = await executeWithGuard(journey, { kind: 'none' }, 'baseline');
      if (journeyCoverage.workflow) {
        journeyCoverage.workflow.attempted = journeyCoverage.executions.baseline > 0;
        if (execRes.run?.execution?.replayCompleted) journeyCoverage.workflow.completedReplays++;
      }
      if (!execRes.run) {
        baselineInvalidReason = execRes.errorReason ?? 'Baseline execution failed';
        inconclusiveExperiments.push(
          sanitizeInconclusiveLog(
            {
              journeyId: journey.id,
              perturbation: { kind: 'none' },
              verdict: 'INCONCLUSIVE',
              reason: baselineInvalidReason,
              ...(execRes.interrupted
                ? {
                    diagnostics: {
                      cancellationRequested: true,
                      cancellationAcknowledged: Boolean(execRes.cleanupAcknowledged),
                      unsafeOverlapHalted: budgetState.unsafeOverlapHalted,
                    },
                  }
                : {}),
            },
            sanitizationOpts,
          ),
        );
        onEvent?.({
          kind: 'inconclusive-experiment',
          journeyId: journey.id,
          reason: baselineInvalidReason,
          totalExperiments,
        });
        break;
      }

      const validity = validateRunExecution(execRes.run, { kind: 'none' }, {
        journey,
        allowLegacyUnverifiedExecutor,
      });
      if (!validity.valid) {
        baselineInvalidReason = validity.reason ?? 'Invalid baseline run';
        inconclusiveExperiments.push(
          sanitizeInconclusiveLog(
            {
              journeyId: journey.id,
              perturbation: { kind: 'none' },
              verdict: 'INCONCLUSIVE',
              reason: baselineInvalidReason,
              ...(execRes.run.execution?.status !== undefined
                ? { executionStatus: execRes.run.execution.status }
                : {}),
            },
            sanitizationOpts,
          ),
        );
        onEvent?.({
          kind: 'inconclusive-experiment',
          journeyId: journey.id,
          reason: baselineInvalidReason,
          totalExperiments,
        });
        break;
      }
      baselines.push(execRes.run);
      // A full reorder needs every reference identity in every baseline.
      // More samples cannot restore a missing key. Preserve independent checks.
      const reference = baselines[0];
      if (reference && i + 1 < baselineCount && !guided && !includeStretch &&
          !journey.id.startsWith('dependent-') && maxReorderExperiments > 0 &&
          (journey.template === 'parallel-actions' || journey.template === 'rapid-reinput') &&
          !inputOutputBindings.length && !invariants.length &&
          !buildDependencyGraph(reference.requestTimeline).timingIssues.length) {
        if (reference.requestTimeline.length < 2) journeyCoverage.eligibilityIssue = 'no-request-pair';
        else {
          const recurring = recurringIdentityKeys(reference, baselines);
          if (assignRequestIdentities(reference.requestTimeline).some(id => !recurring.has(id.key))) {
            journeyCoverage.eligibilityIssue = 'nonrecurring-request';
          }
        }
        if (journeyCoverage.eligibilityIssue) {
          journeyCoverage.disposition = 'no-correctness-checks';
          break;
        }
      }
    }

    if (journeyCoverage.eligibilityIssue) continue;
    if (baselineInvalidReason || baselines.length !== baselineCount || isBudgetHalted()) {
      journeyCoverage.disposition = 'baseline-unusable';
      if (baselineInvalidReason) journeyCoverage.baselineIssue = 'execution-failed';
      if (budgetState.stop) journeyCoverage.stop = budgetState.stop;
      continue;
    }

    if (guided && journeyCoverage.workflow) journeyCoverage.workflow.expectedBehavior = 'observed';
    const baselineRef = baselines[0];
    if (!baselineRef) continue;

    // 1.5 Baseline-independent evaluation of explicitly configured invariants & InputOutputBindings.
    // Evaluated BEFORE unstable-protected-field suppression so naturally occurring or intermittently
    // racy baseline violations can be independently confirmed (3/3) without requiring a clean baseline.
    if (inputOutputBindings.length > 0 || invariants.some((i) => i.checkSingleRun)) {
      let violatingBaseline: RunResult | undefined;
      let baselineEval: ReturnType<typeof evaluateSingleRunInvariants> | undefined;
      for (const bRun of baselines) {
        const evalRes = evaluateSingleRunInvariants(
          bRun,
          journey,
          inputOutputBindings,
          invariants,
        );
        if (evalRes.violated) {
          violatingBaseline = bRun;
          baselineEval = evalRes;
          break;
        }
        if (evalRes.evaluated) journeyCoverage.passedBaselineChecks += 1;
      }

      if (violatingBaseline && baselineEval && baselineEval.violated) {
        const baseGraph = buildDependencyGraph(violatingBaseline.requestTimeline);
        const matchingKeys = recurringIdentityKeys(violatingBaseline, baselines);
        const orderedIdentities = assignRequestIdentities(violatingBaseline.requestTimeline);
        const identities = new Map(violatingBaseline.requestTimeline
          .map((event, position) => [event.index, orderedIdentities[position]?.key]));
        const deliveryIdentities = baseGraph.referenceDeliveryOrder.flatMap((index) => {
          const key = identities.get(index);
          return key !== undefined && matchingKeys.has(key) ? [key] : [];
        });
        const canReproduceByOrder =
          baseGraph.timingIssues.length === 0 && baseGraph.nodes.length >= 2 &&
          deliveryIdentities.length === baseGraph.referenceDeliveryOrder.length;
        const targetPerturbation: Perturbation = canReproduceByOrder
          ? {
              kind: 'reorder',
              deliveryOrder: [...baseGraph.referenceDeliveryOrder],
              deliveryIdentities,
            }
          : { kind: 'none' };
        const origin: ViolationOrigin = canReproduceByOrder
          ? 'reproduced'
          : 'baseline-existing';
        const findingType: FindingType = baselineEval.findingType ?? 'race-reorder';
        const baseFp = `baseline-invariant:${journey.pageUrl}:${findingType}:${baselineEval.violatedInvariants.join(',')}`;
        const basePageFpKey = `${journey.pageUrl}::${baseFp}`;

        onEvent?.({
          kind: 'invariant-violation',
          journeyId: journey.id,
          findingType,
          invariantIds: baselineEval.violatedInvariants,
          totalExperiments,
        });

        if (!confirmedFingerprints.has(basePageFpKey)) {
          let passed = 0;
          let lastFailingRun: RunResult | undefined;
          const attempts: NonNullable<Finding['confirmationAttempts']> = [];

          for (let attempt = 1; attempt <= confirmRuns; attempt += 1) {
            if (!checkBudget(journeyRunsUsed) || isBudgetHalted()) {
              journeyCoverage.stop = budgetState.stop ?? 'budget';
              journeyCoverage.budgetSkipped += confirmRuns - attempt + 1;
              break;
            }
            journeyRunsUsed += 1;
            const execRes = await executeWithGuard(journey, targetPerturbation, 'confirmation');
            if (!execRes.run) {
              attempts.push({
                attempt,
                verdict: 'INCONCLUSIVE',
                validExecution: false,
                matchedFingerprint: false,
                failureReason: execRes.errorReason ?? 'Confirmation execution failed',
                durationMs: 0,
              });
              continue;
            }
            const validation = validateRunExecution(execRes.run, targetPerturbation, {
              journey,
              baselineRef: violatingBaseline,
              graph: baseGraph,
              allowLegacyUnverifiedExecutor,
            });
            if (!validation.valid) {
              attempts.push({
                attempt,
                verdict: 'INCONCLUSIVE',
                validExecution: false,
                matchedFingerprint: false,
                failureReason: validation.reason,
                durationMs: execRes.run.durationMs,
              });
              continue;
            }
            const singleEval = evaluateSingleRunInvariants(
              execRes.run,
              journey,
              inputOutputBindings,
              invariants,
            );
            const matched =
              singleEval.violated &&
              baselineEval.violatedInvariants.every((id) =>
                singleEval.violatedInvariants.includes(id),
              );
            if (matched) {
              passed += 1;
              lastFailingRun = execRes.run;
            }
            attempts.push({
              attempt,
              verdict: matched ? 'CONFIRMED' : 'PASS',
              validExecution: true,
              matchedFingerprint: matched,
              observedFingerprint: matched ? baseFp : undefined,
              durationMs: execRes.run.durationMs,
            });
          }

          if (passed === confirmRuns && lastFailingRun) {
            findingSeq += 1;
            const finalIdentities = assignRequestIdentities(lastFailingRun.requestTimeline);
            const summary =
              origin === 'reproduced' && targetPerturbation.kind === 'reorder'
                ? `Baseline-existing invariant violation reproduced under delivery order [${targetPerturbation.deliveryOrder.join(', ')}] during "${journey.name}": ${baselineEval.summary ?? baselineEval.violatedInvariants.join(', ')}`
                : `Naturally occurring baseline invariant violation during "${journey.name}": ${baselineEval.summary ?? baselineEval.violatedInvariants.join(', ')}`;

            const rawFinding: Finding = {
              id: `finding-${String(findingSeq).padStart(3, '0')}-${findingType}`,
              type: findingType,
              verdict: 'CONFIRMED',
              violationOrigin: origin,
              ...(baselineEval.severity !== undefined ? { severity: baselineEval.severity } : {}),
              evidence: {
                diff:
                  baselineEval.renderedValue !== undefined &&
                  baselineEval.expectedLatestValue !== undefined
                    ? [
                        {
                          field: 'visibleText',
                          baseline: `expected latest "${baselineEval.expectedLatestValue}"`,
                          perturbed: `rendered stale "${baselineEval.renderedValue}"`,
                        },
                      ]
                    : [],
              },
              journey,
              failingOrder: targetPerturbation,
              originalPerturbation: { kind: 'none' },
              requestTimeline: lastFailingRun.requestTimeline,
              baselineTimeline: violatingBaseline.requestTimeline,
              screenshots: {
                baseline: violatingBaseline.screenshotPath,
                failing: lastFailingRun.screenshotPath,
              },
              consoleErrors: lastFailingRun.consoleErrors,
              reproductions: { passed, total: confirmRuns },
              summary,
              fingerprint: baseFp,
              violatedInvariants: baselineEval.violatedInvariants,
              confirmationAttempts: attempts,
              requestIdentities: finalIdentities,
            };

            const sanitized = sanitizeFinding(rawFinding, sanitizationOpts);
            confirmedFingerprints.add(basePageFpKey);
            journeyCoverage.confirmedBaselineViolations += 1;
            journeyCoverage.resolvedFindings += 1;
            confirmedFindings.push(sanitized);
            onEvent?.({
              kind: 'confirmed-finding',
              journeyId: journey.id,
              findingId: sanitized.id,
              findingType: sanitized.type,
              fingerprint: baseFp,
              totalExperiments,
            });
          } else {
            journeyCoverage.unresolvedConfirmations += 1;
            if (attempts.length < confirmRuns || attempts.some((attempt) => !attempt.validExecution)) {
              inconclusiveExperiments.push(sanitizeInconclusiveLog({
                journeyId: journey.id,
                perturbation: targetPerturbation,
                verdict: 'INCONCLUSIVE',
                reason: 'Baseline invariant confirmation did not complete with valid executions',
                diagnostics: { attempts },
              }, sanitizationOpts));
            }
          }
          if (passed > 0 && passed < confirmRuns) {
            flakyFindings.push(
              sanitizeFlakyLog(
                {
                  journeyId: journey.id,
                  findingType,
                  perturbation: targetPerturbation,
                  fingerprint: baseFp,
                  passed,
                  total: confirmRuns,
                  reason: `Baseline invariant violation reproduced ${passed}/${confirmRuns} times`,
                  attempts,
                },
                sanitizationOpts,
              ),
            );
          }
        }
      }
    }

    // 2. Build context-sensitive noise mask & check baseline stability on protected fields
    const mask = buildNoiseMask(baselines, options.noiseMaskConfig);
    if (mask.unstableProtectedFields.length > 0) {
      journeyCoverage.disposition = 'baseline-unusable';
      journeyCoverage.baselineIssue = 'unstable-state';
      const reason = `Unstable baseline on correctness-relevant protected fields: ${mask.unstableProtectedFields.join(', ')}`;
      inconclusiveExperiments.push(
        sanitizeInconclusiveLog(
          {
            journeyId: journey.id,
            perturbation: { kind: 'none' },
            verdict: 'INCONCLUSIVE',
            reason,
            diagnostics: { unstableProtectedFields: mask.unstableProtectedFields },
          },
          sanitizationOpts,
        ),
      );
      onEvent?.({
        kind: 'inconclusive-experiment',
        journeyId: journey.id,
        reason,
        totalExperiments,
      });
      continue;
    }

    // 3. Build dependency graph & check timing validity
    const graph = buildDependencyGraph(baselineRef.requestTimeline);
    if (graph.timingIssues.length > 0) {
      journeyCoverage.disposition = 'baseline-unusable';
      journeyCoverage.baselineIssue = 'invalid-timing';
      const reason = `Invalid baseline timing metadata: ${graph.timingIssues.join('; ')}`;
      inconclusiveExperiments.push(
        sanitizeInconclusiveLog(
          {
            journeyId: journey.id,
            perturbation: { kind: 'none' },
            verdict: 'INCONCLUSIVE',
            reason,
            diagnostics: { timingIssues: graph.timingIssues },
          },
          sanitizationOpts,
        ),
      );
      onEvent?.({
        kind: 'inconclusive-experiment',
        journeyId: journey.id,
        reason,
        totalExperiments,
      });
      continue;
    }

    // 4. Plan perturbations scoped to journey template, exploration strategy, and budgets
    const targetOnly = guided || journey.id.startsWith('dependent-');
    const useAdaptive = !targetOnly && explorationStrategy === 'adaptive';
    const rawPerturbations = planPerturbations(journey, baselineRef, {
      includeBaselines: false,
      maxReorderPerturbations: useAdaptive ? 0 : maxReorderExperiments,
      maxFaultPerturbations: maxFaultExperiments,
      maxCandidatePairsToScore,
      randomSeed,
      explorationStrategy,
      includeFailures: journey.template === 'failure',
      includeDuplicates: journey.template === 'repeat-click',
      includeStretch,
      telemetryOut: explorationTelemetry,
    });

    // Never perturb a setup step. Identity recurrence and safety still gate dispatch below.
    const candidates = targetOnly ? baselineRef.requestTimeline.filter(ev =>
      ev.stepIndex === journey.steps.length - 1 && ev.method === 'GET' &&
      (!guided || new URL(ev.url, journey.pageUrl).pathname === guided.path)) : [];
    const target = candidates.length === 1 ? candidates[0] : undefined;
    const staticPerturbations: Perturbation[] = targetOnly ? [] : rawPerturbations.filter((p) => {
      if (p.kind === 'hang') return journey.template === 'failure';
      if (p.kind === 'navigate-away') return journey.template === 'click-then-navigate';
      return true;
    });

    const adaptiveQueue = useAdaptive
      ? new AdaptiveScheduleQueue(journey, graph, {
          maxSchedules: maxReorderExperiments,
          maxCandidatePairsToScore,
          randomSeed,
          telemetryOut: explorationTelemetry,
        })
      : undefined;

    const baselineIdentities = assignRequestIdentities(baselineRef.requestTimeline);
    if (targetOnly) {
      const key = baselineIdentities.find((_, i)=>baselineRef.requestTimeline[i] === target)?.key;
      if (guided?.reorder) {
        const order = [...graph.referenceDeliveryOrder];
        const prior = baselineRef.requestTimeline.at(-2);
        if (target && prior && maxReorderExperiments>0 && order.at(-1)===target.index &&
            order.at(-2)===prior.index && prior.stepIndex===journey.steps.length-2 &&
            prior.method==='GET' && new URL(prior.url).pathname===guided.path) {
          order.splice(-2,2,target.index,prior.index);
          if (isValidSchedule(order,graph)) {
            staticPerturbations.push({kind:'reorder',deliveryOrder:order,
              deliveryIdentities:order.map(i=>baselineIdentities[i]?.key ?? '')});
          }
        }
        if (!staticPerturbations.length) journeyCoverage.ineligiblePerturbations++;
      } else if (target && key && maxFaultExperiments > 0) {
        staticPerturbations.push({ kind:'fail', mode:'abort', requestIndex:target.index, requestIdentityKey:key });
      } else journeyCoverage.ineligiblePerturbations++;
    }
    const recurringKeys = recurringIdentityKeys(baselineRef, baselines);
    const idByIdx = new Map<number, string>();
    for (let i = 0; i < baselineRef.requestTimeline.length; i += 1) {
      const ev = baselineRef.requestTimeline[i];
      const id = baselineIdentities[i];
      if (ev && id) idByIdx.set(ev.index, id.key);
    }

    // 5. Execute perturbations
    const cutoff = new FailureCutoff();
    let staticIdx = 0;
    while (
      (adaptiveQueue && adaptiveQueue.hasNext()) ||
      staticIdx < staticPerturbations.length
    ) {
      const adaptiveItem = adaptiveQueue?.hasNext() ? adaptiveQueue.popNext() : undefined;
      let perturbation: Perturbation;
      if (adaptiveItem) {
        const deliveryIdentities = adaptiveItem.deliveryOrder
          .map((idx) => idByIdx.get(idx))
          .filter((k): k is string => k !== undefined);
        perturbation = {
          kind: 'reorder',
          deliveryOrder: adaptiveItem.deliveryOrder,
          swaps: adaptiveItem.swaps,
          deliveryIdentities,
        };
      } else {
        const nextStatic = staticPerturbations[staticIdx];
        staticIdx += 1;
        if (!nextStatic) continue;
        perturbation = nextStatic;
      }

      // P0: Per-perturbation safety check (e.g. baseline discovered a POST on an unannotated GET-looking step)
      const pertSafety = evaluateSafetyPolicy(journey, perturbation, safetyPolicy, baselineRef);
      if (!pertSafety.allowed) {
        journeyCoverage.unsafePerturbations += 1;
        const reason = pertSafety.reason ?? 'Blocked by SafetyPolicy';
        skippedUnsafeExperiments.push(
          sanitizeSkippedUnsafeLog(
            { journeyId: journey.id, perturbation, reason, blockedByPolicy: true },
            sanitizationOpts,
          ),
        );
        onEvent?.({ kind: 'unsafe-skipped', journeyId: journey.id, reason });
        continue;
      }

      if (isBudgetHalted() || !checkBudget(journeyRunsUsed)) {
        journeyCoverage.stop = budgetState.stop ?? 'budget';
        journeyCoverage.budgetSkipped +=
          (adaptiveQueue?.pendingCount() ?? 0) + staticPerturbations.length - staticIdx + 1;
        skippedExperiments +=
          (adaptiveQueue ? adaptiveQueue.remainingBudget() : 0) +
          Math.max(0, staticPerturbations.length - staticIdx) +
          1;
        break;
      }

      const requiredKeys = requiredIdentityKeys(perturbation, baselineRef, idByIdx);
      if (requiredKeys.some((key) => key === undefined || !recurringKeys.has(key))) {
        journeyCoverage.eligibilityIssue = 'nonrecurring-request';
        journeyCoverage.ineligiblePerturbations += 1;
        continue;
      }
      if (cutoff.skips(requiredKeys)) {
        journeyCoverage.cutoffSkipped += 1;
        continue;
      }

      journeyRunsUsed += 1;
      const execRes = await executeWithGuard(journey, perturbation, 'perturbation');
      if (!execRes.run) {
        journeyCoverage.invalidPerturbations += 1;
        cutoff.record(perturbation, undefined, execRes.acknowledgedExecutionTimeout);
        if (adaptiveItem && adaptiveQueue) {
          adaptiveQueue.recordOutcome(adaptiveItem, 'inconclusive');
        }
        const reason = execRes.errorReason ?? 'Perturbation execution failed';
        inconclusiveExperiments.push(
          sanitizeInconclusiveLog(
            {
              journeyId: journey.id,
              perturbation,
              verdict: 'INCONCLUSIVE',
              reason,
              ...(execRes.interrupted
                ? {
                    diagnostics: {
                      cancellationRequested: true,
                      cancellationAcknowledged: Boolean(execRes.cleanupAcknowledged),
                      unsafeOverlapHalted: budgetState.unsafeOverlapHalted,
                    },
                  }
                : {}),
            },
            sanitizationOpts,
          ),
        );
        onEvent?.({
          kind: 'inconclusive-experiment',
          journeyId: journey.id,
          reason,
          totalExperiments,
        });
        if (isBudgetHalted()) {
          journeyCoverage.stop = budgetState.stop ?? 'budget';
          journeyCoverage.budgetSkipped +=
            (adaptiveQueue?.pendingCount() ?? 0) + staticPerturbations.length - staticIdx;
          skippedExperiments +=
            (adaptiveQueue ? adaptiveQueue.remainingBudget() : 0) +
            Math.max(0, staticPerturbations.length - staticIdx);
          break;
        }
        continue;
      }

      const perturbedRun = execRes.run;
      const validity = validateRunExecution(perturbedRun, perturbation, {
        journey,
        baselineRef,
        graph,
        allowLegacyUnverifiedExecutor,
      });
      if (!validity.valid) {
        if (validity.reasonCode === 'perturbation-unapplied') {
          journeyCoverage.unappliedPerturbations += 1;
        } else {
          journeyCoverage.invalidPerturbations += 1;
        }
        if (!isBudgetHalted()) {
          cutoff.record(perturbation, validity.reasonCode ? perturbedRun.execution : undefined);
        }
        if (adaptiveItem && adaptiveQueue) {
          adaptiveQueue.recordOutcome(adaptiveItem, 'inconclusive');
        }
        const reason = validity.reason ?? 'Invalid perturbation execution';
        inconclusiveExperiments.push(
          sanitizeInconclusiveLog(
            {
              journeyId: journey.id,
              perturbation,
              verdict: 'INCONCLUSIVE',
              reason,
              ...(perturbedRun.execution?.status !== undefined
                ? { executionStatus: perturbedRun.execution.status }
                : {}),
            },
            sanitizationOpts,
          ),
        );
        onEvent?.({
          kind: 'inconclusive-experiment',
          journeyId: journey.id,
          reason,
          totalExperiments,
        });
        continue;
      }

      cutoff.record(perturbation);
      const comparison = compareRun(baselineRef, perturbedRun, mask);
      const classification = classify(comparison, perturbation, {
        journey,
        baselineRef,
        perturbed: perturbedRun,
        invariants,
        inputOutputBindings,
      });
      if (classification?.verdict !== 'INCONCLUSIVE') journeyCoverage.completedComparisons += 1;

      if (!classification) {
        if (adaptiveItem && adaptiveQueue) {
          adaptiveQueue.recordOutcome(adaptiveItem, 'pass');
        }
        continue;
      }

      if (classification.verdict === 'INCONCLUSIVE') {
        journeyCoverage.comparisonInconclusive += 1;
        if (adaptiveItem && adaptiveQueue) {
          adaptiveQueue.recordOutcome(adaptiveItem, 'inconclusive');
        }
        inconclusiveExperiments.push(
          sanitizeInconclusiveLog(
            {
              journeyId: journey.id,
              perturbation,
              verdict: 'INCONCLUSIVE',
              reason: classification.reason,
            },
            sanitizationOpts,
          ),
        );
        onEvent?.({
          kind: 'inconclusive-experiment',
          journeyId: journey.id,
          reason: classification.reason,
          totalExperiments,
        });
        continue;
      }

      if (classification.verdict === 'SUSPECTED') {
        onEvent?.({
          kind: 'suspected-divergence',
          journeyId: journey.id,
          findingType: classification.type,
          totalExperiments,
        });
      } else if (classification.verdict === 'CONFIRMED') {
        onEvent?.({
          kind: 'invariant-violation',
          journeyId: journey.id,
          findingType: classification.type,
          invariantIds: classification.violatedInvariants,
          totalExperiments,
        });
      }

      if (adaptiveItem && adaptiveQueue) {
        const fbOutcome: AdaptiveOutcome =
          classification.verdict === 'CONFIRMED' ? 'confirmed' : 'suspected';
        adaptiveQueue.recordOutcome(adaptiveItem, fbOutcome);
      }

      const pertIdentities = assignRequestIdentities(perturbedRun.requestTimeline);
      const fingerprint = computeFailureFingerprint(
        classification,
        comparison,
        pertIdentities,
      );
      const pageFpKey = `${journey.pageUrl}::${fingerprint}`;

      if (
        confirmedFingerprints.has(pageFpKey) ||
        suspectedFingerprints.has(pageFpKey)
      ) {
        continue;
      }

      const candidateKey = `${journey.id}::${perturbationKey(perturbation)}::${fingerprint}`;
      if (attemptedCandidates.has(candidateKey)) {
        continue;
      }
      attemptedCandidates.add(candidateKey);

      // 6. Minimize reorder schedules via DAG-aware delta-debugging
      let minimalPerturbation: Perturbation = perturbation;
      if (perturbation.kind === 'reorder') {
        const minimization = { invalidTrial: false };
        const remainingJourneyBudget = Math.max(
          0,
          maxExperimentsPerJourney - journeyRunsUsed,
        );
        const remainingTotalBudget = Math.max(0, maxTotalExperiments - totalExperiments);
        const allowedMinEvals = Math.min(
          maxMinimizationEvaluations,
          remainingJourneyBudget,
          remainingTotalBudget,
        );

        const minRes = await minimizeReorder(
          perturbation.deliveryOrder,
          graph,
          async (candidateOrder) => {
            if (isBudgetHalted() || !checkBudget(journeyRunsUsed)) {
              journeyCoverage.stop = budgetState.stop ?? 'budget';
              minimization.invalidTrial = true;
              return false;
            }
            journeyRunsUsed += 1;
            const candPert: Perturbation = {
              kind: 'reorder',
              deliveryOrder: candidateOrder,
              deliveryIdentities: candidateOrder.flatMap((index) => {
                const key = idByIdx.get(index);
                return key === undefined ? [] : [key];
              }),
            };
            const candExec = await executeWithGuard(journey, candPert, 'minimization');
            if (!candExec.run) {
              minimization.invalidTrial = true;
              return false;
            }
            const candValid = validateRunExecution(candExec.run, candPert, {
              journey,
              baselineRef,
              graph,
              allowLegacyUnverifiedExecutor,
            });
            if (!candValid.valid) {
              minimization.invalidTrial = true;
              return false;
            }
            const candComp = compareRun(baselineRef, candExec.run, mask);
            const candClass = classify(candComp, candPert, {
              journey,
              baselineRef,
              perturbed: candExec.run,
              invariants,
              inputOutputBindings,
            });
            if (candClass?.verdict === 'INCONCLUSIVE') {
              minimization.invalidTrial = true;
              return false;
            }
            if (!candClass) return false;
            const candIds = assignRequestIdentities(candExec.run.requestTimeline);
            return computeFailureFingerprint(candClass, candComp, candIds) === fingerprint;
          },
          {
            maxEvaluations: allowedMinEvals,
            ...(scanSignal !== undefined ? { signal: scanSignal } : {}),
            assumeReferencePasses: true,
          },
        );

        if (minimization.invalidTrial || (maxMinimizationEvaluations > 0 &&
            minRes.guarantee !== '1-minimal-relative-to-reference-order')) {
          journeyCoverage.incompleteMinimizations += 1;
        }
        if (minRes.valid) {
          minimalPerturbation = {
            kind: 'reorder',
            deliveryOrder: minRes.minimalOrder,
            swaps: minRes.minimalSwaps,
            deliveryIdentities: minRes.minimalOrder.flatMap((index) => {
              const key = idByIdx.get(index);
              return key === undefined ? [] : [key];
            }),
          };
        }
      }

      // 7. Confirm 3-of-3 independent reproducibility
      const confirmExecutor: JourneyExecutor = async (j, p) => {
        if (isBudgetHalted() || !checkBudget(journeyRunsUsed)) {
          journeyCoverage.stop = budgetState.stop ?? 'budget';
          journeyCoverage.budgetSkipped += 1;
          throw new Error(budgetState.reason ?? 'Execution budget exhausted during confirmation');
        }
        journeyRunsUsed += 1;
        const res = await executeWithGuard(j, p, 'confirmation');
        if (!res.run) {
          throw new Error(res.errorReason ?? 'Confirmation run failed');
        }
        return res.run;
      };

      const confirmation = await confirmReproducibility(
        journey,
        minimalPerturbation,
        fingerprint,
        classification.type,
        baselineRef,
        mask,
        confirmExecutor,
        {
          confirmRuns,
          invariants,
          inputOutputBindings,
          executionContext: {
            timeoutMs: executionTimeoutMs,
            ...(scanSignal !== undefined ? { signal: scanSignal } : {}),
          },
          validateRun: (run, pert) =>
            validateRunExecution(run, pert, {
              journey,
              baselineRef,
              graph,
              allowLegacyUnverifiedExecutor,
            }),
        },
      );

      if (
        confirmation.confirmed &&
        confirmation.lastFailingRun &&
        confirmation.lastComparison &&
        confirmation.lastClassification
      ) {
        journeyCoverage.resolvedFindings += 1;
        findingSeq += 1;
        const finalVerdict =
          confirmation.lastClassification.verdict === 'CONFIRMED'
            ? 'CONFIRMED'
            : 'SUSPECTED';
        const finalIdentities = assignRequestIdentities(
          confirmation.lastFailingRun.requestTimeline,
        );

        const rawFinding: Finding = {
          id: `finding-${String(findingSeq).padStart(3, '0')}-${confirmation.lastClassification.type}`,
          type: confirmation.lastClassification.type,
          verdict: finalVerdict,
          ...(confirmation.lastClassification.violationOrigin !== undefined
            ? { violationOrigin: confirmation.lastClassification.violationOrigin }
            : {}),
          evidence: confirmation.lastClassification.evidence,
          journey,
          failingOrder: minimalPerturbation,
          originalPerturbation: perturbation,
          requestTimeline: confirmation.lastFailingRun.requestTimeline,
          baselineTimeline: baselineRef.requestTimeline,
          screenshots: {
            baseline: baselineRef.screenshotPath,
            failing: confirmation.lastFailingRun.screenshotPath,
          },
          consoleErrors: confirmation.lastComparison.newConsoleErrors,
          reproductions: {
            passed: confirmation.passed,
            total: confirmation.total,
          },
          summary: buildSummary(
            confirmation.lastClassification.type,
            journey,
            minimalPerturbation,
            confirmation.lastComparison,
            finalVerdict,
          ),
          fingerprint,
          violatedInvariants: confirmation.lastClassification.violatedInvariants,
          confirmationAttempts: confirmation.attempts,
          requestIdentities: finalIdentities,
        };

        if (confirmation.lastClassification.severity !== undefined) {
          rawFinding.severity = confirmation.lastClassification.severity;
        }

        const sanitized = sanitizeFinding(rawFinding, sanitizationOpts);

        if (finalVerdict === 'CONFIRMED') {
          confirmedFingerprints.add(pageFpKey);
          confirmedFindings.push(sanitized);
          onEvent?.({
            kind: 'confirmed-finding',
            journeyId: journey.id,
            findingId: sanitized.id,
            findingType: sanitized.type,
            fingerprint,
            totalExperiments,
          });
        } else {
          suspectedFingerprints.add(pageFpKey);
          suspectedFindings.push(sanitized);
        }
      } else if (confirmation.inconclusive) {
        journeyCoverage.unresolvedConfirmations += 1;
        if (scanSignal?.aborted && !isBudgetHalted()) checkBudget(journeyRunsUsed);
        const reason = confirmation.inconclusiveReason ?? 'Confirmation runs were invalid';
        inconclusiveExperiments.push(
          sanitizeInconclusiveLog(
            {
              journeyId: journey.id,
              perturbation: minimalPerturbation,
              verdict: 'INCONCLUSIVE',
              reason,
              diagnostics: { attempts: confirmation.attempts },
            },
            sanitizationOpts,
          ),
        );
        onEvent?.({
          kind: 'inconclusive-experiment',
          journeyId: journey.id,
          reason,
          totalExperiments,
        });
      } else if (confirmation.flakyLog) {
        journeyCoverage.unresolvedConfirmations += 1;
        flakyFindings.push(sanitizeFlakyLog(confirmation.flakyLog, sanitizationOpts));
      }
    }

    if (adaptiveQueue) {
      adaptiveDecisionTraces[journey.id] = adaptiveQueue
        .getDecisions()
        .map((rec) => sanitizeAdaptiveDecisionRecord(rec, sanitizationOpts));
    }
    const completed = journeyCoverage.completedComparisons + journeyCoverage.passedBaselineChecks +
      journeyCoverage.confirmedBaselineViolations;
    if (budgetState.stop) journeyCoverage.stop = budgetState.stop;
    const hasGaps = journeyCoverage.stop || journeyCoverage.ineligiblePerturbations ||
      journeyCoverage.cutoffSkipped || journeyCoverage.unsafePerturbations || journeyCoverage.invalidPerturbations ||
      journeyCoverage.unappliedPerturbations || journeyCoverage.comparisonInconclusive ||
      journeyCoverage.unresolvedConfirmations || journeyCoverage.incompleteMinimizations;
    journeyCoverage.disposition = journeyCoverage.unresolvedConfirmations || (completed > 0 && hasGaps)
      ? 'partial'
      : completed === 0 ? 'no-correctness-checks' : 'evaluated';
    if (guided && journeyCoverage.workflow && journeyCoverage.disposition === 'evaluated' &&
        journeyCoverage.completedComparisons > 0) journeyCoverage.workflow.evaluation = 'evaluated';
  }

  if (outputPath) {
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, JSON.stringify(confirmedFindings, null, 2), 'utf8');
  }

  const elapsedMs = Date.now() - startTime;
  const budgetReport: BudgetReport = {
    exhausted: budgetState.exhausted,
    cancelled: budgetState.cancelled,
    cancellationRequested: budgetState.cancellationRequested,
    cancellationAcknowledged: budgetState.cancellationAcknowledged,
    unsafeOverlapHalted: budgetState.unsafeOverlapHalted,
    ...(budgetState.reason !== undefined ? { reason: budgetState.reason } : {}),
    skippedExperiments,
    interruptedExperiments,
    usage: {
      totalExperiments,
      baselineRuns: baselineRunsUsed,
      perturbationRuns: perturbationRunsUsed,
      minimizationEvaluations: minimizationEvaluationsUsed,
      confirmationRuns: confirmationRunsUsed,
      elapsedMs,
    },
    limits: {
      maxTotalExperiments,
      maxExperimentsPerJourney,
      maxFaultExperiments,
      maxReorderExperiments,
      maxMinimizationEvaluations,
      executionTimeoutMs,
      maxScanDurationMs,
    },
  };

  return {
    findings: confirmedFindings,
    confirmedFindings,
    suspectedFindings,
    flakyFindings,
    inconclusiveExperiments,
    skippedUnsafeExperiments,
    explorationTelemetry,
    adaptiveDecisionTraces,
    budgetReport,
    coverage,
    stats: {
      journeysGenerated: journeys.length,
      totalRunsExecuted: totalExperiments,
      confirmedFindings: confirmedFindings.length,
      suspectedFindings: suspectedFindings.length,
      flakyDropped: flakyFindings.length,
      inconclusiveCount: inconclusiveExperiments.length,
      skippedUnsafeCount: skippedUnsafeExperiments.length,
      durationMs: elapsedMs,
    },
  };
}
