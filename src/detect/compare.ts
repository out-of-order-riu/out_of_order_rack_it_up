import { load } from 'cheerio';
import type {
  ApplicationInvariant,
  BrowserErrorEvent,
  DetectionVerdict,
  FindingDiff,
  FindingEvidence,
  FindingSeverity,
  FindingType,
  InputOutputBinding,
  Journey,
  Perturbation,
  RunResult,
  ViolationOrigin,
} from '../contracts.js';
import {
  maskDomHtml,
  maskJsonValue,
  maskVisibleText,
  normalizeVolatileString,
  type NoiseMask,
} from './noiseMask.js';
import { normalizeRequestUrl } from './requestIdentity.js';

export interface UiStuckResult {
  stuck: boolean;
  reasons: string[];
}

export interface DuplicateEvidence {
  multipleRequestsObserved: boolean;
  sameEndpointMutationRequests: number;
  acceptedMutationRequests: number;
  rejectedMutationRequests: number;
  isolatedBackend: boolean;
  /** True only when newly created persisted records duplicate an existing record's payload. */
  duplicateRecordObserved: boolean;
  /** True when any non-denylisted array grew (may be distinct items, not necessarily duplicate). */
  persistedEntityGrew: boolean;
  harmlessNotificationOnly: boolean;
  missingBackendEvidence: boolean;
}

export interface ConsoleAnalysis {
  allNewErrors: string[];
  /** Confirmed uncaught page errors or unhandled promise rejections. */
  unhandledAppExceptions: string[];
  /** Ordinary console.error() logs (not proven to be unhandled exceptions). */
  loggedConsoleErrors: string[];
  /** Ordinary browser HTTP/network failure logs. */
  browserNetworkLogs: string[];
}

export interface ComparisonResult {
  diffs: FindingDiff[];
  visibleTextChanged: boolean;
  domChanged: boolean;
  urlChanged: boolean;
  apiChanged: boolean;
  dataDuplicated: boolean;
  dataLost: boolean;
  uiStuck: UiStuckResult;
  crashed: boolean;
  hungUnresponsive: boolean;
  hangMissingProbe: boolean;
  wrongPageEffect: boolean;
  missingDestinationReference: boolean;
  newConsoleErrors: string[];
  consoleAnalysis: ConsoleAnalysis;
  duplicateEvidence: DuplicateEvidence;
  maskedBaselineText: string;
  maskedPerturbedText: string;
  maskedBaselineApi: string;
  maskedPerturbedApi: string;
}

export interface ClassificationResult {
  verdict: DetectionVerdict;
  violationOrigin?: ViolationOrigin;
  type: FindingType;
  severity?: FindingSeverity;
  evidence: FindingEvidence;
  violatedInvariants: string[];
  reason: string;
}

export interface SingleRunInvariantEvaluation {
  /** A configured rule ran, or a binding provided a comparable rendered value. */
  evaluated: boolean;
  violated: boolean;
  violatedInvariants: string[];
  findingType?: FindingType;
  severity?: FindingSeverity;
  matchedBindingId?: string;
  renderedValue?: string;
  expectedLatestValue?: string;
  summary?: string;
}

export interface ClassifyOptions {
  journey?: Journey;
  baselineRef?: RunResult;
  perturbed?: RunResult;
  invariants?: readonly ApplicationInvariant<ComparisonResult>[];
  inputOutputBindings?: readonly InputOutputBinding[];
}

const LOADING_SELECTOR =
  '[aria-busy="true"], .spinner, .loading, [role="progressbar"], [data-loading="true"], .skeleton, [role="status"]';

const LOADING_STATUS_CUE_PATTERN =
  /\b(?:loading|loader|spinner|busy|fetching|retrieving|processing|waiting)\b|\bplease\s+wait\b/i;

const UNRELATED_ARRAY_KEY_PATTERN =
  /^(notifications?|toasts?|logs?|audit[-_]?logs?|events?|telemetry|analytics|warnings?|errors?|messages?|history|metrics)$/i;

const ENTITY_ID_OR_VOLATILE_RECORD_KEYS =
  /^(id|uuid|orderId|recordId|createdAt|updatedAt|timestamp|requestId|nonce)$/i;

const BROWSER_NETWORK_LOG_PATTERN =
  /(Failed to load resource|net::ERR_|NetworkError when attempting to fetch|the server responded with a status of [45]\d\d|Load failed|AbortError: The user aborted a request)/i;

const UNHANDLED_EXCEPTION_PATTERN =
  /(UnhandledPromiseRejection|Uncaught\s+(TypeError|ReferenceError|RangeError|SyntaxError|Error)|SyntaxError:\s*Unexpected|TypeError:|ReferenceError:|RangeError:|ChunkLoadError|FatalError)/i;

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface CheerioDomNode {
  attribs?: Record<string, string>;
  parent?: CheerioDomNode | null;
}

function isNodeSelfHidden(attribs: Record<string, string>): boolean {
  if ('hidden' in attribs) return true;
  if (attribs['aria-hidden'] === 'true') return true;
  const classes = (attribs['class'] ?? '').split(/\s+/);
  if (classes.includes('hidden') || classes.includes('sr-only')) return true;
  const style = (attribs['style'] ?? '').toLowerCase().replace(/\s+/g, '');
  if (
    style.includes('display:none') ||
    style.includes('visibility:hidden') ||
    style.includes('opacity:0')
  ) {
    return true;
  }
  return false;
}

function isElementOrAncestorHidden(node: CheerioDomNode): boolean {
  let current: CheerioDomNode | null | undefined = node;
  while (current) {
    if (current.attribs && isNodeSelfHidden(current.attribs)) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function isLoadingIndicator(attributes: Record<string, string>, text: string): boolean {
  if (attributes['role'] !== 'status') {
    return true;
  }

  const classes = (attributes['class'] ?? '').split(/\s+/);
  if (
    attributes['aria-busy'] === 'true' ||
    attributes['data-loading'] === 'true' ||
    classes.some((className) => ['spinner', 'loading', 'skeleton'].includes(className))
  ) {
    return true;
  }

  const statusDescription = [
    attributes.id,
    attributes['aria-label'],
    text,
  ].filter(Boolean).join(' ');
  return LOADING_STATUS_CUE_PATTERN.test(statusDescription);
}

function countVisibleLoadingIndicators(html: string): number {
  const $ = load(html);
  let count = 0;
  $(LOADING_SELECTOR).each((_idx, el) => {
    const domNode = el as unknown as CheerioDomNode;
    if (
      isLoadingIndicator(domNode.attribs ?? {}, $(el).text()) &&
      !isElementOrAncestorHidden(domNode)
    ) {
      count += 1;
    }
  });
  return count;
}

export function detectUiStuck(
  domHtml: string,
  visibleText: string,
  baselineDomHtml: string,
  baselineVisibleText: string,
  crashed = false,
): UiStuckResult {
  const reasons: string[] = [];

  if (crashed) {
    reasons.push('application-crashed');
  }

  const trimmedPerturbed = visibleText.trim();
  const trimmedBaseline = baselineVisibleText.trim();
  if (trimmedPerturbed.length === 0 && trimmedBaseline.length > 0) {
    reasons.push('blank-body');
  }

  const baselineLoaders = countVisibleLoadingIndicators(baselineDomHtml);
  const perturbedLoaders = countVisibleLoadingIndicators(domHtml);
  if (perturbedLoaders > baselineLoaders) {
    reasons.push('visible-loading-indicator');
  }

  return {
    stuck: reasons.length > 0,
    reasons,
  };
}

/**
 * Classifies browser errors into unhandled application exceptions, ordinary console.error
 * logs, and browser network error logs.
 *
 * When structured `browserErrors` are present, uses explicit `kind` metadata.
 * When falling back to legacy `consoleErrors: string[]`, only strings matching explicit
 * unhandled-exception patterns count as `unhandledAppExceptions`; arbitrary console.error
 * calls are placed in `loggedConsoleErrors` so handled logs are not overstated as crashes.
 */
export function analyzeConsoleErrors(
  perturbedErrors: readonly string[],
  mask: NoiseMask,
  browserErrors?: readonly BrowserErrorEvent[],
): ConsoleAnalysis {
  const allNewErrors: string[] = [];
  const unhandledAppExceptions: string[] = [];
  const loggedConsoleErrors: string[] = [];
  const browserNetworkLogs: string[] = [];
  const seen = new Set<string>();

  if (browserErrors && browserErrors.length > 0) {
    for (const ev of browserErrors) {
      const normalized = normalizeVolatileString(ev.message);
      if (mask.baselineConsoleErrors.has(normalized) || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      allNewErrors.push(ev.message);

      if (ev.kind === 'page-error' || ev.kind === 'unhandled-rejection') {
        unhandledAppExceptions.push(ev.message);
      } else if (ev.kind === 'network-error') {
        browserNetworkLogs.push(ev.message);
      } else {
        loggedConsoleErrors.push(ev.message);
      }
    }
    return {
      allNewErrors,
      unhandledAppExceptions,
      loggedConsoleErrors,
      browserNetworkLogs,
    };
  }

  for (const err of perturbedErrors) {
    const normalized = normalizeVolatileString(err);
    if (mask.baselineConsoleErrors.has(normalized) || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    allNewErrors.push(err);

    if (UNHANDLED_EXCEPTION_PATTERN.test(err)) {
      unhandledAppExceptions.push(err);
    } else if (BROWSER_NETWORK_LOG_PATTERN.test(err)) {
      browserNetworkLogs.push(err);
    } else {
      // Do NOT treat arbitrary console.error() logs as unhandled application exceptions
      loggedConsoleErrors.push(err);
    }
  }

  return {
    allNewErrors,
    unhandledAppExceptions,
    loggedConsoleErrors,
    browserNetworkLogs,
  };
}

/** Normalizes a record for payload-duplication comparison (ignoring unique generated IDs/timestamps). */
function recordPayloadSignature(item: unknown): string {
  if (item === null || item === undefined || typeof item !== 'object') {
    return JSON.stringify(item);
  }
  if (Array.isArray(item)) {
    return JSON.stringify(item.map((x) => recordPayloadSignature(x)));
  }
  const obj = item as Record<string, unknown>;
  const filtered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj).sort(([a], [b]) => a.localeCompare(b))) {
    if (!ENTITY_ID_OR_VOLATILE_RECORD_KEYS.test(k)) {
      filtered[k] = v;
    }
  }
  // If every key was an ID key, fall back to full object so distinct IDs aren't conflated
  if (Object.keys(filtered).length === 0) {
    return JSON.stringify(obj);
  }
  return JSON.stringify(filtered);
}

function hasDuplicatePayloadRecords(
  baseArr: readonly unknown[],
  pertArr: readonly unknown[],
): boolean {
  if (pertArr.length <= baseArr.length) {
    return false;
  }
  const pertCounts = new Map<string, number>();
  for (const item of pertArr) {
    const sig = recordPayloadSignature(item);
    pertCounts.set(sig, (pertCounts.get(sig) ?? 0) + 1);
  }
  const baseCounts = new Map<string, number>();
  for (const item of baseArr) {
    const sig = recordPayloadSignature(item);
    baseCounts.set(sig, (baseCounts.get(sig) ?? 0) + 1);
  }
  // Duplicate payload exists iff at least one record signature appears MORE times in perturbed
  // AND appears at least twice in perturbed (i.e. an actual duplicate of an existing record).
  for (const [sig, pCount] of pertCounts.entries()) {
    const bCount = baseCounts.get(sig) ?? 0;
    if (pCount >= 2 && pCount > bCount) {
      return true;
    }
  }
  return false;
}

function detectApiMutation(
  baselineApi: unknown,
  perturbedApi: unknown,
): { duplicateRecordObserved: boolean; persistedEntityGrew: boolean; dataLost: boolean } {
  let duplicateRecordObserved = false;
  let persistedEntityGrew = false;
  let dataLost = false;

  const inspect = (baseVal: unknown, pertVal: unknown, keyName: string): void => {
    if (UNRELATED_ARRAY_KEY_PATTERN.test(keyName)) {
      return;
    }

    if (Array.isArray(baseVal) && Array.isArray(pertVal)) {
      if (pertVal.length > baseVal.length) {
        persistedEntityGrew = true;
        if (hasDuplicatePayloadRecords(baseVal, pertVal)) {
          duplicateRecordObserved = true;
        }
      } else if (pertVal.length < baseVal.length) {
        dataLost = true;
      }
      return;
    }

    if (
      baseVal !== null &&
      pertVal !== null &&
      typeof baseVal === 'object' &&
      typeof pertVal === 'object' &&
      !Array.isArray(baseVal) &&
      !Array.isArray(pertVal)
    ) {
      const baseObj = baseVal as Record<string, unknown>;
      const pertObj = pertVal as Record<string, unknown>;
      for (const key of Object.keys(baseObj)) {
        if (!(key in pertObj)) {
          if (!UNRELATED_ARRAY_KEY_PATTERN.test(key)) {
            dataLost = true;
          }
        } else {
          inspect(baseObj[key], pertObj[key], key);
        }
      }
    }
  };

  inspect(baselineApi, perturbedApi, '');
  return { duplicateRecordObserved, persistedEntityGrew, dataLost };
}

function isHarmlessDuplicateNotification(
  baselineDom: string,
  perturbedDom: string,
  apiChanged: boolean,
  urlChanged: boolean,
): boolean {
  if (apiChanged || urlChanged) {
    return false;
  }
  const $base = load(baselineDom);
  const $pert = load(perturbedDom);
  const notificationSelector = '[role="status"], [role="alert"], .toast, .notification, .notice';
  $base(notificationSelector).remove();
  $pert(notificationSelector).remove();
  return $base.html().replace(/\s+/g, ' ').trim() === $pert.html().replace(/\s+/g, ' ').trim();
}

function evaluateDuplicateEvidence(
  baselineRef: RunResult,
  perturbed: RunResult,
  duplicateRecordObserved: boolean,
  persistedEntityGrew: boolean,
  apiChanged: boolean,
  urlChanged: boolean,
): DuplicateEvidence {
  const mutationReqs = perturbed.requestTimeline.filter((ev) =>
    MUTATION_METHODS.has(ev.method.toUpperCase()),
  );

  // Count maximum repeated mutations targeting the SAME normalized endpoint
  const countsByEndpoint = new Map<string, number>();
  for (const ev of mutationReqs) {
    const ep = `${ev.method.toUpperCase()} ${normalizeRequestUrl(ev.url)}`;
    countsByEndpoint.set(ep, (countsByEndpoint.get(ep) ?? 0) + 1);
  }
  let sameEndpointMutationRequests = 0;
  for (const count of countsByEndpoint.values()) {
    if (count > sameEndpointMutationRequests) {
      sameEndpointMutationRequests = count;
    }
  }

  const multipleRequestsObserved = sameEndpointMutationRequests >= 2;
  const acceptedMutationRequests = mutationReqs.filter(
    (ev) => ev.status !== undefined && ev.status >= 200 && ev.status < 300,
  ).length;
  const rejectedMutationRequests = mutationReqs.filter(
    (ev) => ev.status !== undefined && (ev.status === 409 || ev.status === 429 || ev.status >= 400),
  ).length;

  const isolatedBackend = perturbed.execution?.isolationStatus === 'isolated';
  const missingBackendEvidence = Object.keys(perturbed.apiState).length === 0;
  const harmlessNotificationOnly = isHarmlessDuplicateNotification(
    baselineRef.domHtml,
    perturbed.domHtml,
    apiChanged,
    urlChanged,
  );

  return {
    multipleRequestsObserved,
    sameEndpointMutationRequests,
    acceptedMutationRequests,
    rejectedMutationRequests,
    isolatedBackend,
    duplicateRecordObserved,
    persistedEntityGrew,
    harmlessNotificationOnly,
    missingBackendEvidence,
  };
}

export function compareRun(
  baselineRef: RunResult,
  perturbed: RunResult,
  mask: NoiseMask,
): ComparisonResult {
  const diffs: FindingDiff[] = [];

  const maskedBaselineText = maskVisibleText(baselineRef.visibleText, mask);
  const maskedPerturbedText = maskVisibleText(perturbed.visibleText, mask);
  const visibleTextChanged = maskedBaselineText !== maskedPerturbedText;
  if (visibleTextChanged) {
    diffs.push({
      field: 'visibleText',
      baseline: maskedBaselineText,
      perturbed: maskedPerturbedText,
      rawBaseline: baselineRef.visibleText,
      rawPerturbed: perturbed.visibleText,
    });
  }

  const maskedBaselineDom = maskDomHtml(baselineRef.domHtml, mask);
  const maskedPerturbedDom = maskDomHtml(perturbed.domHtml, mask);
  const domChanged = maskedBaselineDom !== maskedPerturbedDom;
  if (domChanged) {
    diffs.push({
      field: 'dom',
      baseline: maskedBaselineDom,
      perturbed: maskedPerturbedDom,
      rawBaseline: baselineRef.domHtml,
      rawPerturbed: perturbed.domHtml,
    });
  }

  const urlChanged = baselineRef.finalUrl !== perturbed.finalUrl;
  if (urlChanged) {
    diffs.push({
      field: 'url',
      baseline: normalizeRequestUrl(baselineRef.finalUrl),
      perturbed: normalizeRequestUrl(perturbed.finalUrl),
      rawBaseline: baselineRef.finalUrl,
      rawPerturbed: perturbed.finalUrl,
    });
  }

  const maskedBaseApiObj = maskJsonValue(baselineRef.apiState, mask);
  const maskedPertApiObj = maskJsonValue(perturbed.apiState, mask);
  const maskedBaselineApi = JSON.stringify(maskedBaseApiObj);
  const maskedPerturbedApi = JSON.stringify(maskedPertApiObj);
  const apiChanged = maskedBaselineApi !== maskedPerturbedApi;
  if (apiChanged) {
    diffs.push({
      field: 'api',
      baseline: maskedBaselineApi,
      perturbed: maskedPerturbedApi,
      rawBaseline: JSON.stringify(baselineRef.apiState),
      rawPerturbed: JSON.stringify(perturbed.apiState),
    });
  }

  const { duplicateRecordObserved, persistedEntityGrew, dataLost } = detectApiMutation(
    maskedBaseApiObj,
    maskedPertApiObj,
  );

  const consoleAnalysis = analyzeConsoleErrors(
    perturbed.consoleErrors,
    mask,
    perturbed.browserErrors,
  );
  if (consoleAnalysis.allNewErrors.length > 0) {
    diffs.push({
      field: 'console',
      baseline: '',
      perturbed: consoleAnalysis.allNewErrors.join(' | '),
      rawBaseline: '',
      rawPerturbed: perturbed.consoleErrors.join(' | '),
    });
  }

  const appCrashed =
    Boolean(perturbed.crashed) || perturbed.execution?.status === 'application-crash';
  const uiStuck = detectUiStuck(
    perturbed.domHtml,
    perturbed.visibleText,
    baselineRef.domHtml,
    baselineRef.visibleText,
    appCrashed,
  );

  let hungUnresponsive = false;
  let hangMissingProbe = false;
  if (perturbed.perturbation.kind === 'hang') {
    const threshold = perturbed.perturbation.probeTimeoutMs ?? 5000;
    const probe = perturbed.hangProbe;
    if (!probe) {
      hangMissingProbe = true;
    } else if (probe.elapsedMs >= threshold) {
      const attempted = probe.attemptedControls ?? ['cancel', 'back', 'link'];
      const anyAttemptedBlocked = attempted.some((ctrl) => {
        if (ctrl === 'cancel') return !probe.cancelResponded;
        if (ctrl === 'back') return !probe.backResponded;
        return !probe.linkResponded;
      });
      const allBlocked =
        !probe.cancelResponded && !probe.backResponded && !probe.linkResponded;
      hungUnresponsive = allBlocked || anyAttemptedBlocked;
    }
  }

  let missingDestinationReference = false;
  let wrongPageEffect = urlChanged;
  if (perturbed.perturbation.kind === 'navigate-away') {
    if (baselineRef.finalUrl !== perturbed.perturbation.navigateToUrl) {
      missingDestinationReference = true;
      wrongPageEffect = false;
    } else {
      wrongPageEffect =
        perturbed.finalUrl !== perturbed.perturbation.navigateToUrl ||
        visibleTextChanged ||
        domChanged ||
        apiChanged;
    }
  }

  const duplicateEvidence = evaluateDuplicateEvidence(
    baselineRef,
    perturbed,
    duplicateRecordObserved,
    persistedEntityGrew,
    apiChanged,
    urlChanged,
  );

  return {
    diffs,
    visibleTextChanged,
    domChanged,
    urlChanged,
    apiChanged,
    dataDuplicated: duplicateRecordObserved,
    dataLost,
    uiStuck,
    crashed: appCrashed,
    hungUnresponsive,
    hangMissingProbe,
    wrongPageEffect,
    missingDestinationReference,
    newConsoleErrors: consoleAnalysis.allNewErrors,
    consoleAnalysis,
    duplicateEvidence,
    maskedBaselineText,
    maskedPerturbedText,
    maskedBaselineApi,
    maskedPerturbedApi,
  };
}

/**
 * Evaluates explicitly configured invariants (`ApplicationInvariant.checkSingleRun` and
 * `InputOutputBinding`) against a single RunResult without requiring a correct baseline.
 *
 * Generic DOM/API leaf heuristics are NEVER promoted here — only explicit contracts.
 */
export function evaluateSingleRunInvariants(
  run: RunResult,
  journey: Journey,
  inputOutputBindings: readonly InputOutputBinding[] = [],
  invariants: readonly ApplicationInvariant<ComparisonResult>[] = [],
): SingleRunInvariantEvaluation {
  let evaluated = false;
  for (const inv of invariants) {
    if (!inv.checkSingleRun) continue;
    if (inv.appliesTo && !inv.appliesTo(journey, run.perturbation)) {
      continue;
    }
    evaluated = true;
    const violation = inv.checkSingleRun({ journey, run });
    if (violation) {
      return {
        evaluated: true,
        violated: true,
        violatedInvariants: [violation.invariantId],
        ...(violation.findingType !== undefined ? { findingType: violation.findingType } : {}),
        ...(violation.severity !== undefined ? { severity: violation.severity } : {}),
        summary: violation.description,
      };
    }
  }

  if (inputOutputBindings.length === 0) {
    return { evaluated, violated: false, violatedInvariants: [] };
  }

  const stepValues = journey.steps
    .filter(
      (s) =>
        (s.action === 'input' || s.action === 'click') &&
        typeof s.value === 'string' &&
        s.value.length > 0,
    )
    .map((s) => s.value as string);

  if (stepValues.length < 2) {
    return { evaluated, violated: false, violatedInvariants: [] };
  }

  const latest = stepValues[stepValues.length - 1] ?? '';
  const earlierSet = new Set(stepValues.slice(0, -1).filter((v) => v !== latest));
  if (earlierSet.size === 0) {
    return { evaluated, violated: false, violatedInvariants: [] };
  }

  for (const binding of inputOutputBindings) {
    if (binding.appliesTo && !binding.appliesTo(journey)) {
      continue;
    }
    const rendered = binding.extractRenderedValue(run);
    evaluated ||= rendered === latest;
    if (rendered !== undefined && earlierSet.has(rendered)) {
      const invariantId = `input-output-binding:${binding.id}`;
      return {
        evaluated: true,
        violated: true,
        violatedInvariants: [invariantId],
        findingType: 'race-reorder',
        matchedBindingId: binding.id,
        renderedValue: rendered,
        expectedLatestValue: latest,
        summary: `Settled output rendered stale value "${rendered}" instead of latest input "${latest}" (${invariantId})`,
      };
    }
  }

  return { evaluated, violated: false, violatedInvariants: [] };
}

export function classify(
  comparison: ComparisonResult,
  perturbation: Perturbation,
  options: ClassifyOptions = {},
): ClassificationResult | null {
  const { journey, baselineRef, perturbed, invariants = [], inputOutputBindings = [] } = options;

  // 0. Check caller-supplied application invariants first
  if (journey && baselineRef && perturbed && invariants.length > 0) {
    for (const inv of invariants) {
      if (inv.appliesTo && !inv.appliesTo(journey, perturbation)) {
        continue;
      }
      const violation = inv.check({
        journey,
        perturbation,
        baselineRef,
        perturbed,
        comparison,
      });
      if (violation) {
        const baselineAlsoViolated =
          inv.checkSingleRun?.({ journey, run: baselineRef }) !== null &&
          inv.checkSingleRun?.({ journey, run: baselineRef }) !== undefined;
        return {
          verdict: 'CONFIRMED',
          violationOrigin: baselineAlsoViolated ? 'reproduced' : 'perturbation-induced',
          type:
            violation.findingType ??
            (perturbation.kind === 'duplicate'
              ? 'double-submit'
              : perturbation.kind === 'fail'
                ? 'unhandled-failure'
                : 'race-reorder'),
          ...(violation.severity !== undefined ? { severity: violation.severity } : {}),
          evidence: {
            dataDuplicated: comparison.dataDuplicated,
            dataLost: comparison.dataLost,
            uiStuck: comparison.uiStuck.stuck,
            wrongPageEffect: comparison.wrongPageEffect,
            consoleOnly: false,
            ...violation.evidenceFlags,
            diff: comparison.diffs,
          },
          violatedInvariants: [violation.invariantId],
          reason: violation.description,
        };
      }
    }
  }

  const hasNonConsoleDiff = comparison.diffs.some((d) => d.field !== 'console');
  const hasUnhandledAppException =
    comparison.consoleAnalysis.unhandledAppExceptions.length > 0;

  // 1. Failure injection recovery semantics
  if (perturbation.kind === 'fail') {
    if (comparison.uiStuck.stuck || comparison.crashed) {
      return {
        verdict: 'CONFIRMED',
        type: 'unhandled-failure',
        evidence: {
          uiStuck: true,
          dataDuplicated: false,
          dataLost: false,
          wrongPageEffect: comparison.urlChanged,
          consoleOnly: false,
          diff: comparison.diffs,
        },
        violatedInvariants: ['ui-recovery-on-http-failure'],
        reason: `UI failed to recover after ${perturbation.mode} failure (${comparison.uiStuck.reasons.join(', ')})`,
      };
    }
    // Ordinary browser network logs & ordinary console.error() logs are NOT unhandled exceptions
    if (hasUnhandledAppException) {
      return {
        verdict: 'CONFIRMED',
        type: 'console-error',
        evidence: {
          uiStuck: false,
          dataDuplicated: false,
          dataLost: false,
          wrongPageEffect: false,
          consoleOnly: true,
          diff: comparison.diffs.filter((d) => d.field === 'console'),
        },
        violatedInvariants: ['no-unhandled-exception-on-http-failure'],
        reason: 'Unhandled application exception thrown during HTTP failure injection',
      };
    }
    return null;
  }

  // 2. Stretch: hung-request
  if (perturbation.kind === 'hang') {
    if (comparison.hangMissingProbe) {
      return {
        verdict: 'INCONCLUSIVE',
        type: 'hung-request',
        evidence: { diff: comparison.diffs },
        violatedInvariants: [],
        reason: 'Missing hangProbe interaction evidence for hung-request experiment',
      };
    }
    if (comparison.hungUnresponsive) {
      return {
        verdict: 'CONFIRMED',
        type: 'hung-request',
        severity: 'High',
        evidence: {
          uiStuck: true,
          dataDuplicated: false,
          dataLost: false,
          wrongPageEffect: false,
          consoleOnly: false,
          diff: comparison.diffs,
        },
        violatedInvariants: ['ui-remains-interactive-during-hung-request'],
        reason: 'UI interaction/recovery controls did not respond during hung request',
      };
    }
    if (comparison.crashed) {
      return {
        verdict: 'CONFIRMED',
        type: 'unhandled-failure',
        evidence: { uiStuck: true, diff: comparison.diffs },
        violatedInvariants: ['no-crash-on-hung-request'],
        reason: 'Application crashed during hung request',
      };
    }
    return null;
  }

  // 3. Stretch: navigate-away-while-pending
  if (perturbation.kind === 'navigate-away') {
    if (comparison.missingDestinationReference) {
      return {
        verdict: 'INCONCLUSIVE',
        type: 'navigate-away',
        evidence: { diff: comparison.diffs },
        violatedInvariants: [],
        reason:
          'Baseline reference URL does not match navigate-away destination URL; cannot judge stale leak',
      };
    }
    if (comparison.wrongPageEffect) {
      return {
        verdict: 'CONFIRMED',
        type: 'navigate-away',
        severity: 'Medium',
        evidence: {
          wrongPageEffect: true,
          uiStuck: comparison.uiStuck.stuck,
          dataDuplicated: comparison.dataDuplicated,
          dataLost: comparison.dataLost,
          consoleOnly: false,
          diff: comparison.diffs,
        },
        violatedInvariants: ['no-stale-effect-after-navigate-away'],
        reason: 'Delayed response leaked stale state or redirected after navigating away',
      };
    }
    if (hasUnhandledAppException) {
      return {
        verdict: 'CONFIRMED',
        type: 'console-error',
        evidence: {
          consoleOnly: true,
          diff: comparison.diffs.filter((d) => d.field === 'console'),
        },
        violatedInvariants: ['no-unhandled-exception-after-navigate-away'],
        reason: 'Unhandled application exception after navigating away',
      };
    }
    return null;
  }

  // 4. Evidence-based duplicate-submission detection
  if (perturbation.kind === 'duplicate') {
    const dup = comparison.duplicateEvidence;
    const targetStep = journey?.steps[perturbation.stepIndex];

    if (comparison.uiStuck.stuck || comparison.crashed) {
      return {
        verdict: 'CONFIRMED',
        type: 'unhandled-failure',
        evidence: {
          uiStuck: true,
          multipleRequestsObserved: dup.multipleRequestsObserved,
          diff: comparison.diffs,
        },
        violatedInvariants: ['ui-remains-responsive-on-duplicate-submit'],
        reason: 'Application became stuck or crashed on duplicate submission',
      };
    }

    // Resolve explicit mutation semantics conservatively:
    // absence of `repeatable: true` means 'unknown', NEVER assumed 'idempotent'!
    const resolvedSemantics =
      targetStep?.mutationSemantics ??
      (targetStep?.repeatable === true ? 'repeatable' : 'unknown');

    if (resolvedSemantics === 'repeatable') {
      if (hasUnhandledAppException) {
        return {
          verdict: 'CONFIRMED',
          type: 'console-error',
          evidence: {
            consoleOnly: true,
            multipleRequestsObserved: dup.multipleRequestsObserved,
            diff: comparison.diffs.filter((d) => d.field === 'console'),
          },
          violatedInvariants: ['no-unhandled-exception-on-repeatable-action'],
          reason: 'Unhandled application exception during repeatable action',
        };
      }
      return null;
    }

    // Confirmed duplicate persisted side effects require:
    // explicit idempotent mutation semantics + multiple same-endpoint mutation requests
    // + isolated backend + duplicate persisted record payload
    if (
      resolvedSemantics === 'idempotent' &&
      dup.multipleRequestsObserved &&
      dup.duplicateRecordObserved &&
      dup.isolatedBackend
    ) {
      return {
        verdict: 'CONFIRMED',
        type: 'double-submit',
        evidence: {
          dataDuplicated: true,
          dataLost: comparison.dataLost,
          uiStuck: false,
          wrongPageEffect: comparison.wrongPageEffect,
          consoleOnly: false,
          multipleRequestsObserved: true,
          duplicateSuspected: true,
          duplicateSideEffectsConfirmed: true,
          diff: comparison.diffs,
        },
        violatedInvariants: ['mutation-idempotency-isolated-backend'],
        reason:
          'Multiple same-endpoint mutation requests created duplicate persisted records in isolated backend',
      };
    }

    if (
      dup.harmlessNotificationOnly &&
      !dup.duplicateRecordObserved &&
      !dup.persistedEntityGrew &&
      (!dup.missingBackendEvidence || dup.rejectedMutationRequests > 0)
    ) {
      return null;
    }

    if (
      dup.multipleRequestsObserved &&
      !dup.duplicateRecordObserved &&
      !dup.persistedEntityGrew &&
      (dup.rejectedMutationRequests > 0 || (!dup.missingBackendEvidence && !comparison.apiChanged))
    ) {
      return null;
    }

    // Ambiguous observations (non-isolated backend, distinct array growth without duplicate payload,
    // or 2x 2xx mutation requests with missing backend state) -> SUSPECTED (never CONFIRMED)
    if (
      (dup.multipleRequestsObserved &&
        (dup.duplicateRecordObserved || dup.persistedEntityGrew)) ||
      (dup.acceptedMutationRequests >= 2 && (dup.missingBackendEvidence || comparison.apiChanged))
    ) {
      return {
        verdict: 'SUSPECTED',
        type: 'double-submit',
        evidence: {
          dataDuplicated: dup.duplicateRecordObserved,
          dataLost: comparison.dataLost,
          uiStuck: false,
          wrongPageEffect: comparison.wrongPageEffect,
          consoleOnly: false,
          multipleRequestsObserved: dup.multipleRequestsObserved,
          duplicateSuspected: true,
          duplicateSideEffectsConfirmed: false,
          diff: comparison.diffs,
        },
        violatedInvariants: [],
        reason: dup.missingBackendEvidence
          ? 'Multiple 2xx mutation requests observed without backend state evidence'
          : !dup.isolatedBackend
            ? 'Duplicate mutation suspected without isolated backend confirmation'
            : 'State growth observed on duplicate submission without proven duplicate entity payload',
      };
    }

    if (hasUnhandledAppException) {
      return {
        verdict: 'CONFIRMED',
        type: 'console-error',
        evidence: {
          consoleOnly: true,
          multipleRequestsObserved: dup.multipleRequestsObserved,
          diff: comparison.diffs.filter((d) => d.field === 'console'),
        },
        violatedInvariants: ['no-unhandled-exception-on-duplicate-submit'],
        reason: 'Unhandled application exception during duplicate submission',
      };
    }

    return null;
  }

  // 5. Reorder (race-reorder)
  if (comparison.uiStuck.stuck || comparison.crashed) {
    return {
      verdict: 'CONFIRMED',
      type: 'race-reorder',
      evidence: {
        dataDuplicated: comparison.dataDuplicated,
        dataLost: comparison.dataLost,
        uiStuck: true,
        wrongPageEffect: comparison.wrongPageEffect,
        consoleOnly: false,
        diff: comparison.diffs,
      },
      violatedInvariants: ['ui-remains-responsive-under-reordering'],
      reason: 'Response reordering left the UI stuck or crashed',
    };
  }

  // Baseline-independent evaluation of explicit InputOutputBindings & single-run invariants
  // for reorder (or baseline) runs: never requires a passing baseline and never flags a
  // schedule that *fixes* a broken baseline as a suspected race.
  if (journey && perturbed && (inputOutputBindings.length > 0 || invariants.some((i) => i.checkSingleRun))) {
    const perturbedEval = evaluateSingleRunInvariants(
      perturbed,
      journey,
      inputOutputBindings,
      invariants,
    );
    const baselineEval = baselineRef
      ? evaluateSingleRunInvariants(baselineRef, journey, inputOutputBindings, invariants)
      : { violated: false, violatedInvariants: [] };

    if (perturbedEval.violated) {
      const origin: ViolationOrigin =
        perturbation.kind === 'none'
          ? 'baseline-existing'
          : baselineEval.violated
            ? 'reproduced'
            : 'perturbation-induced';
      return {
        verdict: 'CONFIRMED',
        violationOrigin: origin,
        type: perturbedEval.findingType ?? 'race-reorder',
        ...(perturbedEval.severity !== undefined ? { severity: perturbedEval.severity } : {}),
        evidence: {
          dataDuplicated: comparison.dataDuplicated,
          dataLost: comparison.dataLost,
          uiStuck: false,
          wrongPageEffect: comparison.wrongPageEffect,
          consoleOnly: false,
          diff: comparison.diffs,
        },
        violatedInvariants: perturbedEval.violatedInvariants,
        reason:
          origin === 'reproduced'
            ? `Baseline-existing invariant violation reproduced under perturbation (${perturbedEval.violatedInvariants.join(', ')})`
            : origin === 'baseline-existing'
              ? `Naturally occurring baseline invariant violation (${perturbedEval.violatedInvariants.join(', ')})`
              : (perturbedEval.summary ??
                `Earlier input/selection response overwrote latest user selection (${perturbedEval.violatedInvariants.join(', ')})`),
      };
    }

    if (baselineEval.violated) {
      // The perturbed schedule satisfied the invariant that the baseline violated;
      // do not invert the finding by flagging the passing schedule as SUSPECTED.
      return null;
    }
  }

  if (hasNonConsoleDiff) {
    return {
      verdict: 'SUSPECTED',
      violationOrigin: 'perturbation-induced',
      type: 'race-reorder',
      evidence: {
        dataDuplicated: comparison.dataDuplicated,
        dataLost: comparison.dataLost,
        uiStuck: false,
        wrongPageEffect: comparison.wrongPageEffect,
        consoleOnly: false,
        diff: comparison.diffs,
      },
      violatedInvariants: [],
      reason:
        'Behavioral divergence observed under response reordering without an established correctness invariant violation',
    };
  }

  if (hasUnhandledAppException) {
    return {
      verdict: 'CONFIRMED',
      type: 'console-error',
      evidence: {
        consoleOnly: true,
        diff: comparison.diffs.filter((d) => d.field === 'console'),
      },
      violatedInvariants: ['no-unhandled-exception-under-reordering'],
      reason: 'Unhandled application exception triggered under response reordering',
    };
  }

  return null;
}
