/**
 * Shared contracts for OutOfOrder (Member 1 <-> Member 2 <-> Member 3).
 *
 * All hardening additions are backward-compatible optional fields on existing
 * interfaces so Member 1 (execution) and Member 3 (report UI) remain compatible.
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type FailureMode = '500' | 'abort' | 'timeout' | 'malformed';

export type FindingType =
  | 'race-reorder'
  | 'unhandled-failure'
  | 'double-submit'
  | 'console-error'
  | 'hung-request'
  | 'navigate-away';

export type FindingSeverity = 'Critical' | 'High' | 'Medium' | 'Low';

/**
 * Explicit four-way detection verdict:
 * - PASS: Valid execution with no correctness violation or clean expected recovery.
 * - SUSPECTED: Reproducible behavioral divergence without sufficient correctness-invariant evidence.
 * - CONFIRMED: Established correctness invariant violated and reproduced 3/3 on valid runs.
 * - INCONCLUSIVE: Infrastructure crash, replay failure, unapplied perturbation, invalid schedule,
 *   unstable correctness-relevant baseline, missing evidence, timeout, or cancellation.
 */
export type DetectionVerdict = 'PASS' | 'SUSPECTED' | 'CONFIRMED' | 'INCONCLUSIVE';

export type ExecutionStatus =
  | 'ok'
  | 'infrastructure-crash'
  | 'application-crash'
  | 'replay-failed'
  | 'timeout'
  | 'cancelled';

export type IsolationStatus = 'isolated' | 'shared' | 'unknown';

export type ActionKind = 'input' | 'click' | 'link' | 'submit';

export type JourneyTemplate =
  | 'rapid-reinput'
  | 'click-then-navigate'
  | 'parallel-actions'
  | 'repeat-click'
  | 'failure'
  | 'hung-request'
  | 'navigate-away';

export type ExplorationStrategy = 'random' | 'pairwise' | 'risk-guided' | 'adaptive';

/**
 * Explicit expected mutation semantics for an action/step.
 * Absence of annotation MUST be treated conservatively as 'unknown' (never assumed idempotent).
 */
export type MutationSemantics = 'idempotent' | 'repeatable' | 'unknown';

export type BackendEnvironment =
  | 'mock-synthetic'
  | 'isolated-disposable'
  | 'shared'
  | 'production'
  | 'unknown';

/**
 * Pre-execution safety and authorization policy enforced BEFORE invoking potentially
 * state-changing journeys (including their baselines).
 */
export interface SafetyPolicy {
  /** Explicitly authorize state-changing / mutation journeys (default: false — read-only only). */
  allowMutations?: boolean;
  /** Declared execution environment; mutations require 'mock-synthetic' or 'isolated-disposable'. */
  environment?: BackendEnvironment;
  /** Optional allowlist of permitted target URL origins (e.g. ['http://localhost:3000']). */
  allowedOrigins?: readonly string[];
  /**
   * Explicit acknowledgement that backend isolation/reset is enforced by the execution harness.
   * Note: this configuration claim does not independently prove backend isolation; Member 1
   * must enforce isolation at the browser/network/backend layer.
   */
  isolationVerified?: boolean;
}

export interface SkippedUnsafeExperimentLog {
  journeyId: string;
  perturbation: Perturbation;
  reason: string;
  blockedByPolicy: true;
}

export type EngineEvent =
  | {
      kind: 'suspected-divergence';
      journeyId: string;
      findingType: FindingType;
      totalExperiments: number;
    }
  | {
      kind: 'invariant-violation';
      journeyId: string;
      findingType: FindingType;
      invariantIds: string[];
      totalExperiments: number;
    }
  | {
      kind: 'confirmed-finding';
      journeyId: string;
      findingId: string;
      findingType: FindingType;
      fingerprint: string;
      totalExperiments: number;
    }
  | {
      kind: 'inconclusive-experiment';
      journeyId: string;
      reason: string;
      totalExperiments: number;
    }
  | {
      kind: 'unsafe-skipped';
      journeyId: string;
      reason: string;
    };

export interface ExplorationTelemetry {
  candidatePairsGenerated: number;
  candidatePairsScored: number;
  candidatePairsPruned: number;
  schedulesScored: number;
  uniqueSchedulesExplored: number;
  adaptiveNeighborsGenerated: number;
  maxQueueSizeObserved: number;
  planningDurationMs: number;
}

/**
 * Structured browser error event distinguishing ordinary console.error logging
 * from uncaught page errors, unhandled promise rejections, and network errors.
 */
export type BrowserErrorKind =
  | 'console-error'
  | 'page-error'
  | 'unhandled-rejection'
  | 'network-error';

export interface BrowserErrorEvent {
  kind: BrowserErrorKind;
  message: string;
  source?: string;
  stack?: string;
  statusCode?: number;
}

export interface ExploredAction {
  observation?: {
    control: 'input' | 'search-form' | 'button' | 'unsupported';
    textChanged: boolean;
    requests: number;
    navigated: boolean;
  };
  prefix?: JourneyStep[];
  /** Discovery required activation before text entry. */
  activateInput?: boolean;
  id: string;
  pageUrl: string;
  selector: string;
  label: string;
  kind: ActionKind;
  async: boolean;
  overlapping?: boolean;
  /** Omitted when the discovery provider does not report probe completion. */
  probeStatus?: 'completed' | 'failed' | 'not-probed';
  httpMethod?: HttpMethod;
  requestUrlPattern?: string;
  sampleValues?: [string, string];
  targetUrl?: string;
  /** True when repeating this mutation is intentionally allowed (e.g. "Add to cart", "Post comment"). */
  repeatable?: boolean;
  /** Explicit expected mutation semantics ('idempotent' | 'repeatable' | 'unknown'). */
  mutationSemantics?: MutationSemantics;
}

export interface ExploreResult {
  pages?: string[];
  loadedPages?: number;
  failedPages?: number;
  truncated?: boolean;
  baseUrl: string;
  exploredAt: string;
  actions: ExploredAction[];
}

export interface JourneyStep {
  /** Discovery required activation before text entry. */
  activateInput?: boolean;
  action: 'goto' | 'input' | 'click' | 'wait' | 'navigate';
  selector?: string;
  value?: string;
  url?: string;
  delayMs?: number;
  actionId?: string;
  httpMethod?: HttpMethod;
  label?: string;
  /** True when repeating this mutation step is intentionally allowed. */
  repeatable?: boolean;
  /** Explicit expected mutation semantics ('idempotent' | 'repeatable' | 'unknown'). */
  mutationSemantics?: MutationSemantics;
}

export interface Journey {
  id: string;
  name: string;
  pageUrl: string;
  template: JourneyTemplate;
  steps: JourneyStep[];
  priority: number;
}

/**
 * Provisional composite identity for an HTTP request, avoiding reliance on positional
 * numeric indices alone when repeated or conditional requests shift timelines.
 */
export interface RequestIdentity {
  /** Deterministic composite key (never contains raw credentials or sensitive body fields). */
  key: string;
  method: string;
  /** Sanitized, normalized URL (including origin for absolute URLs + sorted redacted query). */
  normalizedUrl: string;
  /** Redacted SHA-256 fingerprint of request body when available. */
  bodyFingerprint?: string;
  /** Step index in Journey.steps that initiated this request, if known. */
  stepIndex?: number;
  /** 0-based occurrence ordinal among requests sharing the same base signature in this run. */
  occurrence: number;
  /** Optional initiator source (e.g. script/component/actionId). */
  initiator?: string;
}

export type Perturbation =
  | { kind: 'none' }
  | {
      kind: 'reorder';
      /** Permutation of request indices specifying response delivery order. */
      deliveryOrder: number[];
      /** Inverted pairs relative to the baseline reference response delivery order. */
      swaps?: Array<[number, number]>;
      /** Optional composite request identities corresponding to deliveryOrder. */
      deliveryIdentities?: string[];
    }
  | {
      kind: 'fail';
      requestIndex: number;
      mode: FailureMode;
      requestIdentityKey?: string;
    }
  | {
      kind: 'duplicate';
      stepIndex: number;
      delayMs?: number;
    }
  | {
      kind: 'hang';
      requestIndex: number;
      probeTimeoutMs?: number;
      requestIdentityKey?: string;
    }
  | {
      kind: 'navigate-away';
      requestIndex: number;
      navigateToUrl: string;
      releaseAfterMs?: number;
      requestIdentityKey?: string;
    };

export interface RequestEvent {
  index: number;
  method: string;
  url: string;
  /** Time in ms from journey start when the request was dispatched. */
  sentAt: number;
  /** Time in ms from journey start when the response was delivered to the page (or failed). */
  deliveredAt: number;
  status?: number;
  failedMode?: FailureMode;
  stepIndex?: number;
  completed?: boolean;
  /** Optional request body (redacted before fingerprinting; stripped on export). */
  requestBody?: string | Record<string, unknown>;
  /** Optional precomputed hex body fingerprint (16-64 hex chars) from Member 1. */
  requestBodyFingerprint?: string;
  /** Optional initiator tag (script/stack/actionId). */
  initiator?: string;
  /** Optional composite identity assigned by RequestIdentity layer. */
  identity?: RequestIdentity;
}

export interface HangProbeResult {
  cancelResponded: boolean;
  backResponded: boolean;
  linkResponded: boolean;
  elapsedMs: number;
  /** Which recovery controls were actually present/attempted in the UI. */
  attemptedControls?: Array<'cancel' | 'back' | 'link'>;
}

export interface DuplicateInteractionEvidence {
  stepIndex: number;
  attemptsExecuted: number;
  /** True when the 2nd click/submit was prevented by client-side UI (e.g. disabled button). */
  suppressedByClientUi?: boolean;
}

/**
 * Execution validity envelope returned by Member 1's executor (or compatibility adapter).
 * Allows the detection engine to reject invalid/failed experiments as INCONCLUSIVE
 * instead of misreporting infrastructure failures as application bugs.
 */
export type ViolationOrigin =
  | 'baseline-existing'
  | 'perturbation-induced'
  | 'reproduced';

export interface ExecutionMetadata {
  status: ExecutionStatus;
  replayCompleted: boolean;
  perturbationApplied: boolean;
  requestedOrder?: number[];
  observedOrder?: number[];
  unmatchedRequests?: string[];
  missingRequests?: string[];
  timedOut?: boolean;
  cancelled?: boolean;
  /** Honest indicator of whether the underlying browser operation was actually cancelled. */
  underlyingCancelled?: boolean;
  /** Honest indicator of whether cleanup completed after timeout/cancellation. */
  cleanupAcknowledged?: boolean;
  /** Optional affirmative interaction evidence for `duplicate` perturbations. */
  duplicateInteraction?: DuplicateInteractionEvidence;
  /** True only when an authorized backend reset endpoint was called and returned HTTP 2xx. */
  resetVerified?: boolean;
  isolationStatus?: IsolationStatus;
  /** Stable harness cause for grouping equivalent failures. Human failure text is diagnostic only. */
  failureCode?: 'navigation-failed' | 'step-not-actionable' | 'browser-disconnected' | 'context-setup-failed';
  failureReason?: string;
  diagnostics?: Record<string, unknown>;
}

export interface ExecutionContext {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface RunResult {
  journeyId: string;
  perturbation: Perturbation;
  finalUrl: string;
  visibleText: string;
  domHtml: string;
  apiState: Record<string, unknown>;
  consoleErrors: string[];
  /** Additive structured browser error events (preferred over untyped consoleErrors strings). */
  browserErrors?: BrowserErrorEvent[];
  requestTimeline: RequestEvent[];
  screenshotPath: string;
  durationMs: number;
  hangProbe?: HangProbeResult;
  /** True when the application itself crashed (pageerror/fatal crash). */
  crashed?: boolean;
  /** Execution validity metadata for distinguishing valid runs from infrastructure failures. */
  execution?: ExecutionMetadata;
}

export interface FindingDiff {
  field: 'visibleText' | 'dom' | 'url' | 'api' | 'console';
  baseline: string;
  perturbed: string;
  /** Unmasked raw baseline value (omitted from sanitized exports by default). */
  rawBaseline?: string;
  /** Unmasked raw perturbed value (omitted from sanitized exports by default). */
  rawPerturbed?: string;
}

export interface FindingEvidence {
  dataDuplicated?: boolean;
  dataLost?: boolean;
  uiStuck?: boolean;
  wrongPageEffect?: boolean;
  consoleOnly?: boolean;
  multipleRequestsObserved?: boolean;
  duplicateSuspected?: boolean;
  duplicateSideEffectsConfirmed?: boolean;
  diff: FindingDiff[];
}

export interface ConfirmationAttemptRecord {
  attempt: number;
  verdict: DetectionVerdict;
  validExecution: boolean;
  matchedFingerprint: boolean;
  observedFingerprint?: string;
  failureReason?: string;
  durationMs: number;
}

export interface Finding {
  id: string;
  type: FindingType;
  /** Backward-compatible explicit verdict ('CONFIRMED' or 'SUSPECTED'). */
  verdict?: DetectionVerdict;
  /** Distinguishes naturally occurring baseline violations from perturbation-induced or schedule-reproduced violations. */
  violationOrigin?: ViolationOrigin;
  severity?: FindingSeverity;
  evidence: FindingEvidence;
  journey: Journey;
  /** The minimized perturbation (after delta-debugging for reorders). */
  failingOrder: Perturbation;
  /** Original failing perturbation prior to minimization (retained for auditability). */
  originalPerturbation?: Perturbation;
  requestTimeline: RequestEvent[];
  baselineTimeline: RequestEvent[];
  screenshots: { baseline: string; failing: string };
  consoleErrors: string[];
  reproductions: { passed: number; total: number };
  summary: string;
  /** Canonical failure fingerprint used for minimization & confirmation matching. */
  fingerprint?: string;
  /** Names/IDs of correctness invariants violated, when confirmed via invariants. */
  violatedInvariants?: string[];
  /** Per-attempt audit trail of all reproduction attempts. */
  confirmationAttempts?: ConfirmationAttemptRecord[];
  /** Composite request identities observed in the failing run. */
  requestIdentities?: RequestIdentity[];
}

export type JourneyExecutor = (
  journey: Journey,
  perturbation: Perturbation,
  context?: ExecutionContext,
) => Promise<RunResult>;

export interface FlakyFindingLog {
  journeyId: string;
  findingType: FindingType;
  perturbation: Perturbation;
  fingerprint: string;
  passed: number;
  total: number;
  reason: string;
  attempts?: ConfirmationAttemptRecord[];
}

export interface InconclusiveExperimentLog {
  journeyId: string;
  perturbation: Perturbation;
  verdict: 'INCONCLUSIVE';
  reason: string;
  executionStatus?: ExecutionStatus;
  diagnostics?: Record<string, unknown>;
}

export interface ExecutionBudget {
  /** Maximum total executor invocations across the entire scan (default: 500). */
  maxTotalExperiments?: number;
  /** Maximum executor invocations per journey (default: 60). */
  maxExperimentsPerJourney?: number;
  /** Number of baseline runs per journey (default: 3). */
  baselineCount?: number;
  /** Maximum fault-injection experiments per journey (default: 16). */
  maxFaultExperiments?: number;
  /** Maximum reorder experiments per journey (default: 20). */
  maxReorderExperiments?: number;
  /** Maximum delta-debugging evaluations per failing candidate (default: 25). */
  maxMinimizationEvaluations?: number;
  /** Number of independent reproduction attempts required (default: 3). */
  confirmRuns?: number;
  /** Per-execution timeout in milliseconds (default: 30000). */
  executionTimeoutMs?: number;
  /** Overall scan wall-clock deadline in milliseconds (default: 300000). */
  maxScanDurationMs?: number;
  /** Grace window (ms) to wait for executor cleanup after timeout/abort before halting safely (default: 50). */
  cleanupGraceMs?: number;
  /** Optional AbortSignal for cooperative cancellation. */
  signal?: AbortSignal;
}

export interface BudgetReport {
  exhausted: boolean;
  cancelled: boolean;
  /** True when cancellation was requested via AbortSignal or timeout. */
  cancellationRequested?: boolean;
  /** True only when the executor acknowledged cancellation / settled cleanup cleanly. */
  cancellationAcknowledged?: boolean;
  /** True when the scan halted safely because an executor could not guarantee termination/isolation after timeout. */
  unsafeOverlapHalted?: boolean;
  reason?: string;
  skippedExperiments: number;
  interruptedExperiments: number;
  usage: {
    totalExperiments: number;
    baselineRuns: number;
    perturbationRuns: number;
    minimizationEvaluations: number;
    confirmationRuns: number;
    elapsedMs: number;
  };
  limits: {
    maxTotalExperiments: number;
    maxExperimentsPerJourney: number;
    maxFaultExperiments: number;
    maxReorderExperiments: number;
    maxMinimizationEvaluations: number;
    executionTimeoutMs: number;
    maxScanDurationMs: number;
  };
}

export interface InvariantViolation {
  invariantId: string;
  description: string;
  findingType?: FindingType;
  severity?: FindingSeverity;
  evidenceFlags?: Partial<Omit<FindingEvidence, 'diff'>>;
}

export interface ApplicationInvariant<TComparison = unknown> {
  id: string;
  description: string;
  appliesTo?: (journey: Journey, perturbation: Perturbation) => boolean;
  check: (ctx: {
    journey: Journey;
    perturbation: Perturbation;
    baselineRef: RunResult;
    perturbed: RunResult;
    comparison: TComparison;
  }) => InvariantViolation | null;
  /** Optional baseline-independent check evaluated against any single RunResult (including baselines). */
  checkSingleRun?: (ctx: {
    journey: Journey;
    run: RunResult;
  }) => InvariantViolation | null;
}

/**
 * Extensible input-to-output binding for generic stale-response detection.
 * Maps a RunResult to the logical input/selection value rendered by the UI/API
 * without hardcoding demo-specific DOM text formatting or JSON keys.
 */
export interface InputOutputBinding {
  id: string;
  description: string;
  appliesTo?: (journey: Journey) => boolean;
  extractRenderedValue: (run: RunResult) => string | undefined;
}

export interface SanitizationOptions {
  /** Whether to include redacted rawBaseline/rawPerturbed on diffs (default: false). */
  includeRawDiffs?: boolean;
  /** Maximum characters per exported diff string (default: 2000). */
  maxDiffLength?: number;
  /** Maximum characters per exported diagnostic/console string (default: 1000). */
  maxDiagnosticsLength?: number;
  /** Optional caller-supplied regex patterns to redact in addition to built-in secret patterns. */
  extraSecretPatterns?: readonly RegExp[];
  /** Omit screenshot paths from shareable sanitized reports (default: false). Note: pixel contents are never sanitized automatically. */
  omitScreenshotPaths?: boolean;
}
