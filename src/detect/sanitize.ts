import type {
  ConfirmationAttemptRecord,
  Finding,
  FindingDiff,
  FindingEvidence,
  FlakyFindingLog,
  InconclusiveExperimentLog,
  Journey,
  JourneyStep,
  Perturbation,
  RequestEvent,
  RequestIdentity,
  SanitizationOptions,
  SkippedUnsafeExperimentLog,
} from '../contracts.js';
import type { AdaptiveDecisionRecord } from './adaptive.js';
import {
  fingerprintRequestBody,
  isValidBodyFingerprint,
  normalizeRequestUrl,
  SENSITIVE_KEY_PATTERN,
} from './requestIdentity.js';

const DEFAULT_MAX_DIFF_LENGTH = 2000;
const DEFAULT_MAX_DIAGNOSTICS_LENGTH = 1000;

const BUILTIN_SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /\bBasic\s+[A-Za-z0-9+/]+=*/gi,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/g,
  /\bsk_(live|test)_[A-Za-z0-9]{8,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /((?:authorization|cookie|set-cookie|x-api-key)\s*[:=]\s*)[^\s;,"'}\]]+/gi,
  /((?:password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?id)\s*[:=]\s*["']?)[^\s&;,"'}\]]+/gi,
];

function truncate(input: string, maxLen: number): string {
  if (maxLen <= 0 || input.length <= maxLen) {
    return input;
  }
  return `${input.slice(0, maxLen)}...[truncated]`;
}

/**
 * Redacts credentials, tokens, cookies, and sensitive key-value patterns from free-form text
 * and applies a configurable length limit.
 */
export function sanitizeText(
  input: string,
  options: SanitizationOptions = {},
  maxLenOverride?: number,
): string {
  let out = input;
  for (const pat of BUILTIN_SECRET_PATTERNS) {
    out = out.replace(pat, (...args: unknown[]) => {
      const group1 = args[1];
      if (typeof group1 === 'string' && group1.length > 0 && args.length > 3) {
        return `${group1}<REDACTED>`;
      }
      return '<REDACTED>';
    });
  }
  for (const extra of options.extraSecretPatterns ?? []) {
    out = out.replace(extra, '<REDACTED>');
  }
  const limit = maxLenOverride ?? options.maxDiffLength ?? DEFAULT_MAX_DIFF_LENGTH;
  return truncate(out, limit);
}

/** Sanitizes a URL by stripping userinfo and redacting sensitive query parameters. */
export function sanitizeUrl(rawUrl: string): string {
  return normalizeRequestUrl(rawUrl);
}

/**
 * Recursively sanitizes JSON-like values (API state snapshots, diagnostics),
 * redacting sensitive keys, inline secret strings, and handling circular references.
 */
export function sanitizeJsonValue(
  value: unknown,
  options: SanitizationOptions = {},
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (typeof value === 'string') {
    return sanitizeText(
      value,
      options,
      options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH,
    );
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '<CYCLE>';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, options, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = '<REDACTED>';
    } else {
      out[k] = sanitizeJsonValue(v, options, seen);
    }
  }
  return out;
}

/**
 * Allowlisted sanitization for RequestIdentity (never spreads untrusted properties).
 */
export function sanitizeRequestIdentity(
  identity: RequestIdentity,
  options: SanitizationOptions = {},
): RequestIdentity {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  const out: RequestIdentity = {
    key: sanitizeText(identity.key, options, maxDiag),
    method: identity.method.toUpperCase(),
    normalizedUrl: sanitizeUrl(identity.normalizedUrl),
    occurrence: identity.occurrence,
  };
  if (isValidBodyFingerprint(identity.bodyFingerprint)) {
    out.bodyFingerprint = identity.bodyFingerprint.trim().toLowerCase();
  }
  if (identity.stepIndex !== undefined) {
    out.stepIndex = identity.stepIndex;
  }
  if (identity.initiator !== undefined) {
    out.initiator = sanitizeText(identity.initiator, options, maxDiag);
  }
  return out;
}

/**
 * Allowlisted sanitization for RequestEvent:
 * - Strips raw `requestBody` completely (retaining only validated hex `requestBodyFingerprint`).
 * - Redacts URL userinfo and sensitive query params.
 * - Explicitly constructs output fields (no object spread).
 */
export function sanitizeRequestEvent(
  event: RequestEvent,
  options: SanitizationOptions = {},
): RequestEvent {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  const safeFp = isValidBodyFingerprint(event.requestBodyFingerprint)
    ? event.requestBodyFingerprint.trim().toLowerCase()
    : fingerprintRequestBody(event.requestBody);

  const sanitized: RequestEvent = {
    index: event.index,
    method: event.method,
    url: sanitizeUrl(event.url),
    sentAt: event.sentAt,
    deliveredAt: event.deliveredAt,
  };
  if (event.status !== undefined) sanitized.status = event.status;
  if (event.failedMode !== undefined) sanitized.failedMode = event.failedMode;
  if (event.stepIndex !== undefined) sanitized.stepIndex = event.stepIndex;
  if (event.completed !== undefined) sanitized.completed = event.completed;
  if (safeFp !== undefined) sanitized.requestBodyFingerprint = safeFp;
  if (event.initiator !== undefined) {
    sanitized.initiator = sanitizeText(event.initiator, options, maxDiag);
  }
  if (event.identity !== undefined) {
    sanitized.identity = sanitizeRequestIdentity(event.identity, options);
  }
  return sanitized;
}

/** Allowlisted sanitization for JourneyStep (sanitizes url, value, label, selector). */
export function sanitizeJourneyStep(
  step: JourneyStep,
  options: SanitizationOptions = {},
): JourneyStep {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  const out: JourneyStep = {
    action: step.action,
  };
  if (step.selector !== undefined) out.selector = sanitizeText(step.selector, options, maxDiag);
  if (step.value !== undefined) out.value = sanitizeText(step.value, options, maxDiag);
  if (step.url !== undefined) out.url = sanitizeUrl(step.url);
  if (step.delayMs !== undefined) out.delayMs = step.delayMs;
  if (step.actionId !== undefined) out.actionId = sanitizeText(step.actionId, options, maxDiag);
  if (step.httpMethod !== undefined) out.httpMethod = step.httpMethod;
  if (step.label !== undefined) out.label = sanitizeText(step.label, options, maxDiag);
  if (step.repeatable !== undefined) out.repeatable = step.repeatable;
  if (step.mutationSemantics !== undefined) out.mutationSemantics = step.mutationSemantics;
  return out;
}

/** Allowlisted sanitization for Journey (sanitizes pageUrl, name, and every step). */
export function sanitizeJourney(
  journey: Journey,
  options: SanitizationOptions = {},
): Journey {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  return {
    id: sanitizeText(journey.id, options, maxDiag),
    name: sanitizeText(journey.name, options, maxDiag),
    pageUrl: sanitizeUrl(journey.pageUrl),
    template: journey.template,
    steps: journey.steps.map((s) => sanitizeJourneyStep(s, options)),
    priority: journey.priority,
  };
}

/** Allowlisted sanitization for Perturbation (sanitizes navigateToUrl, identity keys). */
export function sanitizePerturbation(
  perturbation: Perturbation,
  options: SanitizationOptions = {},
): Perturbation {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  switch (perturbation.kind) {
    case 'none':
      return { kind: 'none' };
    case 'reorder':
      return {
        kind: 'reorder',
        deliveryOrder: [...perturbation.deliveryOrder],
        ...(perturbation.swaps !== undefined
          ? { swaps: perturbation.swaps.map(([a, b]): [number, number] => [a, b]) }
          : {}),
        ...(perturbation.deliveryIdentities !== undefined
          ? {
              deliveryIdentities: perturbation.deliveryIdentities.map((id) =>
                sanitizeText(id, options, maxDiag),
              ),
            }
          : {}),
      };
    case 'fail':
      return {
        kind: 'fail',
        requestIndex: perturbation.requestIndex,
        mode: perturbation.mode,
        ...(perturbation.requestIdentityKey !== undefined
          ? { requestIdentityKey: sanitizeText(perturbation.requestIdentityKey, options, maxDiag) }
          : {}),
      };
    case 'duplicate':
      return {
        kind: 'duplicate',
        stepIndex: perturbation.stepIndex,
        ...(perturbation.delayMs !== undefined ? { delayMs: perturbation.delayMs } : {}),
      };
    case 'hang':
      return {
        kind: 'hang',
        requestIndex: perturbation.requestIndex,
        ...(perturbation.probeTimeoutMs !== undefined
          ? { probeTimeoutMs: perturbation.probeTimeoutMs }
          : {}),
        ...(perturbation.requestIdentityKey !== undefined
          ? { requestIdentityKey: sanitizeText(perturbation.requestIdentityKey, options, maxDiag) }
          : {}),
      };
    case 'navigate-away':
      return {
        kind: 'navigate-away',
        requestIndex: perturbation.requestIndex,
        navigateToUrl: sanitizeUrl(perturbation.navigateToUrl),
        ...(perturbation.releaseAfterMs !== undefined
          ? { releaseAfterMs: perturbation.releaseAfterMs }
          : {}),
        ...(perturbation.requestIdentityKey !== undefined
          ? { requestIdentityKey: sanitizeText(perturbation.requestIdentityKey, options, maxDiag) }
          : {}),
      };
  }
}

function sanitizeDiff(diff: FindingDiff, options: SanitizationOptions): FindingDiff {
  const maxDiff = options.maxDiffLength ?? DEFAULT_MAX_DIFF_LENGTH;
  const sanitizeFieldVal = (val: string): string => {
    if (diff.field === 'url') {
      return sanitizeUrl(val);
    }
    if (diff.field === 'api') {
      try {
        const parsed = JSON.parse(val) as unknown;
        const redactedJson = JSON.stringify(sanitizeJsonValue(parsed, options));
        return truncate(redactedJson, maxDiff);
      } catch {
        return sanitizeText(val, options, maxDiff);
      }
    }
    return sanitizeText(val, options, maxDiff);
  };

  const out: FindingDiff = {
    field: diff.field,
    baseline: sanitizeFieldVal(diff.baseline),
    perturbed: sanitizeFieldVal(diff.perturbed),
  };

  if (options.includeRawDiffs) {
    if (diff.rawBaseline !== undefined) {
      out.rawBaseline = sanitizeFieldVal(diff.rawBaseline);
    }
    if (diff.rawPerturbed !== undefined) {
      out.rawPerturbed = sanitizeFieldVal(diff.rawPerturbed);
    }
  }
  return out;
}

function sanitizeEvidence(
  evidence: FindingEvidence,
  options: SanitizationOptions,
): FindingEvidence {
  const out: FindingEvidence = {
    diff: evidence.diff.map((d) => sanitizeDiff(d, options)),
  };
  if (evidence.dataDuplicated !== undefined) out.dataDuplicated = evidence.dataDuplicated;
  if (evidence.dataLost !== undefined) out.dataLost = evidence.dataLost;
  if (evidence.uiStuck !== undefined) out.uiStuck = evidence.uiStuck;
  if (evidence.wrongPageEffect !== undefined) out.wrongPageEffect = evidence.wrongPageEffect;
  if (evidence.consoleOnly !== undefined) out.consoleOnly = evidence.consoleOnly;
  if (evidence.multipleRequestsObserved !== undefined) {
    out.multipleRequestsObserved = evidence.multipleRequestsObserved;
  }
  if (evidence.duplicateSuspected !== undefined) {
    out.duplicateSuspected = evidence.duplicateSuspected;
  }
  if (evidence.duplicateSideEffectsConfirmed !== undefined) {
    out.duplicateSideEffectsConfirmed = evidence.duplicateSideEffectsConfirmed;
  }
  return out;
}

function sanitizeConfirmationAttempt(
  attempt: ConfirmationAttemptRecord,
  options: SanitizationOptions,
): ConfirmationAttemptRecord {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  const out: ConfirmationAttemptRecord = {
    attempt: attempt.attempt,
    verdict: attempt.verdict,
    validExecution: attempt.validExecution,
    matchedFingerprint: attempt.matchedFingerprint,
    durationMs: attempt.durationMs,
  };
  if (attempt.observedFingerprint !== undefined) {
    out.observedFingerprint = sanitizeText(attempt.observedFingerprint, options, maxDiag);
  }
  if (attempt.failureReason !== undefined) {
    out.failureReason = sanitizeText(attempt.failureReason, options, maxDiag);
  }
  return out;
}

function sanitizeScreenshotPath(path: string, options: SanitizationOptions): string {
  if (options.omitScreenshotPaths) {
    return '<OMITTED>';
  }
  // Note: this sanitizes ONLY the file path string, NEVER screenshot pixel contents.
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  return sanitizeText(path, options, maxDiag);
}

/**
 * Explicit allowlisted sanitization boundary for exported `Finding` objects.
 * Does NOT use object spreading (`{ ...finding }`), preventing uninspected nested fields
 * from escaping into shareable reports.
 */
export function sanitizeFinding(
  finding: Finding,
  options: SanitizationOptions = {},
): Finding {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;

  const out: Finding = {
    id: sanitizeText(finding.id, options, maxDiag),
    type: finding.type,
    evidence: sanitizeEvidence(finding.evidence, options),
    journey: sanitizeJourney(finding.journey, options),
    failingOrder: sanitizePerturbation(finding.failingOrder, options),
    requestTimeline: finding.requestTimeline.map((ev) => sanitizeRequestEvent(ev, options)),
    baselineTimeline: finding.baselineTimeline.map((ev) => sanitizeRequestEvent(ev, options)),
    screenshots: {
      baseline: sanitizeScreenshotPath(finding.screenshots.baseline, options),
      failing: sanitizeScreenshotPath(finding.screenshots.failing, options),
    },
    consoleErrors: finding.consoleErrors.map((err) => sanitizeText(err, options, maxDiag)),
    reproductions: {
      passed: finding.reproductions.passed,
      total: finding.reproductions.total,
    },
    summary: sanitizeText(finding.summary, options, maxDiag),
  };

  if (finding.verdict !== undefined) out.verdict = finding.verdict;
  if (finding.violationOrigin !== undefined) out.violationOrigin = finding.violationOrigin;
  if (finding.severity !== undefined) out.severity = finding.severity;
  if (finding.originalPerturbation !== undefined) {
    out.originalPerturbation = sanitizePerturbation(finding.originalPerturbation, options);
  }
  if (finding.fingerprint !== undefined) {
    out.fingerprint = sanitizeText(finding.fingerprint, options, maxDiag);
  }
  if (finding.violatedInvariants !== undefined) {
    out.violatedInvariants = finding.violatedInvariants.map((inv) =>
      sanitizeText(inv, options, maxDiag),
    );
  }
  if (finding.confirmationAttempts !== undefined) {
    out.confirmationAttempts = finding.confirmationAttempts.map((a) =>
      sanitizeConfirmationAttempt(a, options),
    );
  }
  if (finding.requestIdentities !== undefined) {
    out.requestIdentities = finding.requestIdentities.map((id) =>
      sanitizeRequestIdentity(id, options),
    );
  }

  return out;
}

export function sanitizeFlakyLog(
  log: FlakyFindingLog,
  options: SanitizationOptions = {},
): FlakyFindingLog {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  const out: FlakyFindingLog = {
    journeyId: sanitizeText(log.journeyId, options, maxDiag),
    findingType: log.findingType,
    perturbation: sanitizePerturbation(log.perturbation, options),
    fingerprint: sanitizeText(log.fingerprint, options, maxDiag),
    passed: log.passed,
    total: log.total,
    reason: sanitizeText(log.reason, options, maxDiag),
  };
  if (log.attempts !== undefined) {
    out.attempts = log.attempts.map((a) => sanitizeConfirmationAttempt(a, options));
  }
  return out;
}

export function sanitizeInconclusiveLog(
  log: InconclusiveExperimentLog,
  options: SanitizationOptions = {},
): InconclusiveExperimentLog {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  const out: InconclusiveExperimentLog = {
    journeyId: sanitizeText(log.journeyId, options, maxDiag),
    perturbation: sanitizePerturbation(log.perturbation, options),
    verdict: 'INCONCLUSIVE',
    reason: sanitizeText(log.reason, options, maxDiag),
  };
  if (log.executionStatus !== undefined) out.executionStatus = log.executionStatus;
  if (log.diagnostics !== undefined) {
    out.diagnostics = sanitizeJsonValue(log.diagnostics, options) as Record<string, unknown>;
  }
  return out;
}

export function sanitizeSkippedUnsafeLog(
  log: SkippedUnsafeExperimentLog,
  options: SanitizationOptions = {},
): SkippedUnsafeExperimentLog {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  return {
    journeyId: sanitizeText(log.journeyId, options, maxDiag),
    perturbation: sanitizePerturbation(log.perturbation, options),
    reason: sanitizeText(log.reason, options, maxDiag),
    blockedByPolicy: true,
  };
}

export function sanitizeAdaptiveDecisionRecord(
  record: AdaptiveDecisionRecord,
  options: SanitizationOptions = {},
): AdaptiveDecisionRecord {
  const maxDiag = options.maxDiagnosticsLength ?? DEFAULT_MAX_DIAGNOSTICS_LENGTH;
  const out: AdaptiveDecisionRecord = {
    step: record.step,
    selectedOrder: [...record.selectedOrder],
    score: record.score,
    source: record.source,
    neighborsAdded: record.neighborsAdded,
    boostedPairs: record.boostedPairs.map((p) => sanitizeText(p, options, maxDiag)),
  };
  if (record.outcome !== undefined) {
    out.outcome = record.outcome;
  }
  return out;
}
