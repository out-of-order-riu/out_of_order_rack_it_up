import { findingGuidance, severities, type CoverageSummary, type Finding, type Report } from './report.ts';

/**
 * The dashboard already uses this rough estimate for AI insight context. Keep the
 * same method for agent exports so the two numbers are directly comparable.
 */
export const TOKEN_ESTIMATE_METHOD = 'ceil(characters / 4)';
export function estimateTokens(text: string) {
  return Math.ceil(text.length / 4);
}

const limits = {
  summary: 600,
  rule: 140,
  text: 400,
  error: 300,
  diffs: 8,
  requestsPerSide: 20,
  errors: 8,
  steps: 20,
  findings: 120,
};

const omitted = [
  'Screenshot image bytes and absolute filesystem paths are not included; only references in the form runs/<run>/screenshots/<file>.png are kept.',
  'Screenshot references outside runs/<run>/screenshots/<file>.png are omitted.',
  'Journey selectors, input values, request headers, cookies and authentication data are omitted.',
  'Request query strings, fragments and credentials are omitted; only the method and sanitized URL are kept.',
  'Request identity keys and delivery identity keys are omitted.',
  'Console and page error text is redacted and truncated; counts are retained.',
  'Unrecognized report and finding fields are omitted by the allowlist.',
  'Absolute local paths, file URLs, email addresses and common secret patterns are redacted from retained text.',
  'Values are capped for compactness (for example 600 characters per summary and 20 request events per side).',
  'No source code, logs, environment variables, API keys or new scan artifacts are added.',
  'The export is built locally from the imported report. No API key, LLM, filesystem read or external request is used.',
];

type ScreenshotRefs = { baseline?: string; failing?: string; omitted: number };
type RequestSummary = {
  total: number;
  omitted: number;
  events: {
    reference: string;
    method: string;
    url: string;
    status?: number;
    completed?: boolean;
    failedMode?: string;
    stepIndex?: number;
    sentAt?: number;
    deliveredAt?: number;
  }[];
};
type DiffSummary = {
  total: number;
  omitted: number;
  entries: { field: string; baseline: string; failing: string }[];
};

const artifactPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const screenshotPattern = /^runs\/[A-Za-z0-9._-]+\/screenshots\/[A-Za-z0-9._-]+\.png$/;

function redactSecrets(value: string) {
  return value
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>]+/g, '[redacted-local-path]')
    .replace(/\bfile:\/\/[^\s"'<>]+/gi, '[redacted-local-url]')
    .replace(/(^|[\s"'(])(\/(?:Users|home|tmp|var|etc)\/[^\s"'<>]+)/g, '$1[redacted-local-path]')
    .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[redacted-credential]')
    .replace(/\b(api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd|authorization|cookie|set-cookie|session(?:id)?|idempotency[_-]?key)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi, '$1$2[redacted]')
    .replace(/\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9_-]+/gi, '[redacted-key]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[redacted-key]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted-key]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted-key]')
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, '[redacted-token]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]');
}

function sanitizedUrl(value: string | undefined) {
  if (!value) return undefined;
  if (value.startsWith('/')) return redactSecrets(value.split(/[?#]/, 1)[0] || '/');
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return undefined;
    return redactSecrets(`${url.origin}${url.pathname}`);
  } catch {
    return undefined;
  }
}

/** Redacts common secret shapes before any retained string is serialized. */
export function redactAgentText(value: string) {
  return redactSecrets(value).replace(/\bhttps?:\/\/[^\s"'<>]+/gi, match => sanitizedUrl(match) ?? '[redacted-url]');
}

function text(value: string | undefined, limit: number) {
  if (!value) return undefined;
  return cap(oneLine(redactAgentText(value)), limit);
}

function oneLine(value: string) {
  return value.replace(/\s+/g, ' ').trim();
}

function cap(value: string, limit: number) {
  return value.length <= limit ? value : `${value.slice(0, Math.max(0, limit - 14))}... [truncated]`;
}

function artifactReference(name: string) {
  const base = name.replace(/\\/g, '/').split('/').filter(Boolean).at(-1) ?? 'artifact';
  const safe = redactSecrets(base).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, limits.findings);
  return `artifact:${artifactPattern.test(safe) ? safe : 'artifact'}`;
}

function findingReference(id: string) {
  const safe = redactSecrets(id).replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, limits.findings);
  return `finding:${safe || 'unknown'}`;
}

function screenshots(finding: Finding): ScreenshotRefs | undefined {
  if (!finding.screenshots) return undefined;
  const baseline = finding.screenshots.baseline && screenshotPattern.test(finding.screenshots.baseline) &&
    !finding.screenshots.baseline.includes('..') ? finding.screenshots.baseline : undefined;
  const failing = finding.screenshots.failing && screenshotPattern.test(finding.screenshots.failing) &&
    !finding.screenshots.failing.includes('..') ? finding.screenshots.failing : undefined;
  const omittedCount = [finding.screenshots.baseline, finding.screenshots.failing]
    .filter(value => !!value && value !== baseline && value !== failing).length;
  if (!baseline && !failing && !omittedCount) return undefined;
  return {
    ...(baseline ? { baseline } : {}),
    ...(failing ? { failing } : {}),
    omitted: omittedCount,
  };
}

function requests(finding: Finding, side: 'baseline' | 'failing'): RequestSummary | undefined {
  const source = side === 'baseline' ? finding.baselineRequests : finding.failingRequests;
  if (source === undefined) return undefined;
  const reference = findingReference(finding.id);
  const events = source.slice(0, limits.requestsPerSide).map(event => ({
    reference: `${reference}#request/${side}/${event.index}`,
    method: cap(redactAgentText(event.method), 20),
    url: sanitizedUrl(event.url) ?? '[omitted-non-http-url]',
    ...(event.status !== undefined ? { status: event.status } : {}),
    ...(event.completed !== undefined ? { completed: event.completed } : {}),
    ...(event.failedMode !== undefined ? { failedMode: event.failedMode } : {}),
    ...(event.stepIndex !== undefined ? { stepIndex: event.stepIndex } : {}),
    ...(event.sentAt !== undefined ? { sentAt: event.sentAt } : {}),
    ...(event.deliveredAt !== undefined ? { deliveredAt: event.deliveredAt } : {}),
  }));
  return { total: source.length, omitted: Math.max(0, source.length - events.length), events };
}

function diffs(finding: Finding): DiffSummary | undefined {
  if (finding.diffs === undefined) return undefined;
  const entries = finding.diffs.slice(0, limits.diffs).map(diff => ({
    field: text(diff.field, 160) ?? 'unknown',
    baseline: text(diff.baseline, limits.text) ?? '',
    failing: text(diff.failing, limits.text) ?? '',
  }));
  return { total: finding.diffs.length, omitted: Math.max(0, finding.diffs.length - entries.length), entries };
}

function errorList(values: string[] | undefined) {
  if (values === undefined) return undefined;
  return {
    total: values.length,
    omitted: Math.max(0, values.length - limits.errors),
    entries: values.slice(0, limits.errors).map(value => text(value, limits.error) ?? ''),
  };
}

function journey(finding: Finding) {
  const value = finding.journey;
  if (!value) return undefined;
  const steps = value.steps ?? [];
  return {
    ...(value.name ? { name: text(value.name, 200) } : {}),
    ...(value.pageUrl ? { pageUrl: sanitizedUrl(value.pageUrl) ?? '[omitted-non-http-url]' } : {}),
    ...(value.template ? { template: text(value.template, 200) } : {}),
    stepCount: steps.length,
    omittedSteps: Math.max(0, steps.length - limits.steps),
    steps: steps.slice(0, limits.steps).map(step => ({
      action: step.action,
      ...(step.label ? { label: text(step.label, 160) } : {}),
      ...(step.url ? { url: sanitizedUrl(step.url) ?? '[omitted-non-http-url]' } : {}),
      ...(step.delayMs !== undefined ? { delayMs: step.delayMs } : {}),
      ...(step.httpMethod ? { httpMethod: text(step.httpMethod, 40) } : {}),
      ...(step.mutationSemantics ? { mutationSemantics: text(step.mutationSemantics, 80) } : {}),
    })),
  };
}

function perturbation(finding: Finding) {
  const value = finding.perturbation;
  if (!value) return undefined;
  switch (value.kind) {
    case 'reorder':
      return { kind: value.kind, deliveryOrder: value.deliveryOrder };
    case 'fail':
      return { kind: value.kind, requestIndex: value.requestIndex, mode: value.mode };
    case 'duplicate':
      return { kind: value.kind, stepIndex: value.stepIndex, ...(value.delayMs !== undefined ? { delayMs: value.delayMs } : {}) };
    case 'hang':
      return { kind: value.kind, requestIndex: value.requestIndex, ...(value.probeTimeoutMs !== undefined ? { probeTimeoutMs: value.probeTimeoutMs } : {}) };
    case 'navigate-away':
      return {
        kind: value.kind,
        requestIndex: value.requestIndex,
        navigateToUrl: sanitizedUrl(value.navigateToUrl) ?? '[omitted-non-http-url]',
        ...(value.releaseAfterMs !== undefined ? { releaseAfterMs: value.releaseAfterMs } : {}),
      };
    case 'none':
      return { kind: value.kind };
  }
}

function coverage(report: Report) {
  const summary: CoverageSummary | undefined = report.detection?.coverage;
  const inconclusive = report.detection?.diagnostics.inconclusive;
  const flaky = report.detection?.diagnostics.flaky;
  const unsafe = report.detection?.diagnostics.unsafe;
  const reason = report.detection?.diagnostics.reason;
  const limitations: string[] = [];
  if (!summary || !summary.known) {
    limitations.push('Coverage was not recorded (legacy report). Evaluation completeness is unknown.');
    if (!report.detection) limitations.push('No detection report was imported, so engine classifications and coverage evidence are unavailable.');
  } else {
    limitations.push(`Only the ${summary.journeys} recorded journey${summary.journeys === 1 ? '' : 's'} were checked; this does not show the application is defect-free.`);
    if (summary.incomplete) limitations.push(`${summary.incomplete} journey${summary.incomplete === 1 ? ' was' : 's were'} only partially evaluated.`);
    if (summary.unevaluated) limitations.push(`${summary.unevaluated} journey${summary.unevaluated === 1 ? ' was' : 's were'} not evaluated.`);
    if (summary.skipped) limitations.push(`${summary.skipped} experiment${summary.skipped === 1 ? ' was' : 's were'} skipped or could not be applied.`);
    if (summary.excludedActions) limitations.push(`${summary.excludedActions} action${summary.excludedActions === 1 ? ' was' : 's were'} excluded from evaluation.`);
  }
  if (inconclusive) limitations.push(`${inconclusive} experiment${inconclusive === 1 ? ' was' : 's were'} inconclusive.`);
  if (flaky) limitations.push(`${flaky} finding${flaky === 1 ? ' was' : 's were'} flaky.`);
  if (unsafe) limitations.push(`${unsafe} experiment${unsafe === 1 ? ' was' : 's were'} skipped as unsafe.`);
  if (reason) limitations.push(`Run limit: ${text(reason, 240) ?? 'recorded'}.`);
  return {
    summary: summary ?? null,
    ...(summary && summary.known ? {
      known: true,
      evaluated: summary.evaluated,
      incomplete: summary.incomplete,
      unevaluated: summary.unevaluated,
      journeys: summary.journeys,
      skipped: summary.skipped,
      excludedActions: summary.excludedActions,
    } : { known: false }),
    limitations,
  };
}

function workflow(report: Report) {
  const value = report.detection?.workflow;
  if (!value) return undefined;
  return {
    source: value.source,
    message: text(value.message, 900) ?? '',
    ...(value.source === 'developer-supplied' && value.assertion ? {
      assertion: {kind:value.assertion.kind, reviewed:value.assertion.reviewed ?? null, verified:value.verified, requiredTexts:value.assertion.also ? 2 : 1},
    } : {}),
    ...(value.reliability ? {
      reliability: {
        status: value.reliability.status,
        comparisons: value.reliability.comparisons,
        ineligible: value.reliability.ineligible,
        summary: text(value.reliability.summary, 900) ?? '',
        trials: value.reliability.trials.map((trial, index) => ({
          reference: `workflow:trial/${index + 1}`,
          applied: trial.applied,
          ...(screenshotPattern.test(trial.screenshot) && !trial.screenshot.includes('..') ? { screenshot: trial.screenshot } : {}),
        })),
        deliveries: value.reliability.deliveries.map(delivery => ({
          order: text(delivery.name, 40) ?? '',
          earlierMs: delivery.earlier,
          latestMs: delivery.latest,
          settledResult: text(delivery.result, 200) ?? '',
        })),
      },
    } : {}),
  };
}

function compactFinding(finding: Finding, sources: string[]) {
  const reference = findingReference(finding.id);
  return {
    reference,
    id: text(finding.id, limits.findings) ?? 'unknown',
    classification: finding.classification,
    ...findingGuidance(finding),
    severity: finding.severity ?? 'unscored',
    type: text(finding.type, 100) ?? 'unknown',
    summary: text(finding.summary, limits.summary) ?? 'Untitled finding',
    rules: finding.rules.slice(0, 12).map(rule => text(rule, limits.rule) ?? ''),
    reproductions: finding.reproductions ? {
      passed: finding.reproductions.passed,
      total: finding.reproductions.total,
    } : null,
    journey: journey(finding) ?? null,
    perturbation: perturbation(finding) ?? null,
    observed: {
      diffs: diffs(finding) ?? null,
      baselineRequests: requests(finding, 'baseline') ?? null,
      failingRequests: requests(finding, 'failing') ?? null,
      consoleErrors: errorList(finding.consoleErrors) ?? null,
      pageErrors: errorList(finding.pageErrors) ?? null,
    },
    screenshots: screenshots(finding) ?? null,
    sources: sources.map(artifactReference),
  };
}

function agentDocument(report: Report, original: { characters: number; tokens: number }) {
  const audit = report.detection?.accessibility;
  const findings = [...report.confirmed, ...report.suspected, ...report.unclassified];
  const scope = report.scope;
  return {
    format: 'outoforder.agent-evidence.v1',
    compact: true,
    modules: report.detection?.modules ?? null,
    accessibility: audit && {
      source:audit.source, version:audit.version, status:audit.status, rules:audit.rules,
      incomplete:audit.incomplete, scope:(audit.scope === 'page-load' ? 'independent page load' : 'separate guided replay')+', main document',
      passed:audit.passed ?? null, incompleteRules:audit.incompleteRules ?? null, inapplicable:audit.inapplicable ?? null,
      violations:audit.violations.map(({id,impact,count}) => ({
        id,impact,count,reference:'accessibility:'+id,
      })),
    },
    target: sanitizedUrl(report.target) ?? null,
    sources: report.sources.map(artifactReference),
    testing: {
      assistance: report.assistance,
      detectionRecorded: !!report.detection,
      status: report.detection ? text(report.detection.status, 200) ?? null : null,
      workflow: workflow(report) ?? null,
      coverage: coverage(report),
      diagnostics: {
        executions: report.detection?.runs ?? null,
        durationMs: report.detection?.durationMs ?? null,
        flaky: report.detection?.diagnostics.flaky ?? null,
        inconclusive: report.detection?.diagnostics.inconclusive ?? null,
        skippedUnsafe: report.detection?.diagnostics.unsafe ?? null,
        reason: text(report.detection?.diagnostics.reason, 240) ?? null,
      },
      counts: {
        confirmed: report.confirmed.length,
        suspected: report.suspected.length,
        unclassified: report.unclassified.length,
        severity: severities.map((severity, index) => ({ severity, confirmed: report.counts[index] })),
        unscoredConfirmed: report.unscored,
      },
    },
    scope: scope ? {
      target: sanitizedUrl(scope.target) ?? null,
      origin: sanitizedUrl(scope.origin) ?? null,
      method: scope.method,
      verifiedAt: scope.verifiedAt,
      ...(scope.reason ? { reason: text(scope.reason, 240) } : {}),
      ...(scope.limits ? { limits: { ...scope.limits } } : {}),
    } : null,
    exploration: report.exploration ? {
      baseUrl: sanitizedUrl(report.exploration.baseUrl) ?? null,
      exploredAt: report.exploration.exploredAt,
      actions: report.exploration.actions,
      asyncActions: report.exploration.asyncActions,
      discovery: report.exploration.discovery,
      functionalCandidates: report.exploration.review.candidates ?? null,
      singleGetCandidates: report.exploration.review.getCandidates ?? null,
    } : null,
    findings: findings.map(finding => compactFinding(finding, report.sources)),
    evidenceReferences: [
      ...report.sources.map(artifactReference),
      ...findings.map(finding => findingReference(finding.id)),
      ...(report.detection?.workflow?.shots ?? [])
        .filter(shot => screenshotPattern.test(shot) && !shot.includes('..'))
        .map(shot => `screenshot:${shot}`),
    ].filter((value, index, all) => all.indexOf(value) === index),
    omitted,
    context: {
      method: TOKEN_ESTIMATE_METHOD,
      originalCharacters: original.characters,
      originalTokens: original.tokens,
      note: 'Reduction shown in the dashboard is estimated context size only. It is not a measured coding-agent token, cost or time saving.',
    },
  };
}

type AgentDocument = ReturnType<typeof agentDocument>;

function inline(value: string | number) {
  return `\`${String(value).replace(/`/g, "'")}\``;
}

function renderMarkdown(document: AgentDocument) {
  const lines: string[] = [];
  const add = (...values: string[]) => lines.push(...values);
  const bullets = (values: string[]) => values.forEach(value => add(`- ${value}`));
  add('# OutOfOrder agent evidence', '');
  add('Compact, deterministic export of an imported OutOfOrder report. Built locally without an API key, LLM or external request.', '');
  add('## Report');
  add(`- Target: ${document.target ? inline(document.target) : 'not recorded'}`);
  add(`- Assistance: ${document.testing.assistance}`);
  add(`- Run status: ${document.testing.status ?? 'No detection report'}`);
  add(`- Original evidence: ${document.sources.length ? document.sources.map(inline).join(', ') : 'none recorded'}`);
  if (document.scope) {
    add(`- Scope: ${document.scope.method}, verified ${document.scope.verifiedAt}`);
    if (document.scope.limits) {
      add(`- Limits: ${document.scope.limits.maxExtraPerSecond} extra requests/s, ${document.scope.limits.maxDuplicatesPerAction} duplicates/action, destructive controls ${document.scope.limits.allowDestructive ? 'allowed' : 'excluded'}`);
    }
  } else {
    add('- Scope verification unavailable.');
  }
  add('');

  add('## Coverage and limitations');
  bullets(document.testing.coverage.limitations);
  if (document.exploration) add(`- Functional candidates: ${document.exploration.functionalCandidates ?? 'unknown'} · single GET candidates: ${document.exploration.singleGetCandidates ?? 'unknown'}`);
  if (document.testing.workflow?.assertion) add(`- Functional check (${document.testing.workflow.assertion.kind}): ${document.testing.workflow.assertion.verified ? 'verified' : 'unverified'}`);
  if (document.testing.workflow) add(`- Workflow: ${inline(document.testing.workflow.message)}`);
  if (document.testing.diagnostics.reason) add(`- Diagnostic run limit: ${inline(document.testing.diagnostics.reason)}`);
  add('');

  if (document.modules) {
    add('## Module outcomes', ...(['workflow','reliability','accessibility'] as const).map(name =>
      '- '+name+': '+document.modules![name].status+(document.modules![name].reason ? ' ('+document.modules![name].reason+')' : '')), '');
  }
  const audit = document.accessibility;
  if (audit) {
    add('## Accessibility (separate from asynchronous findings)',
      audit.source+' '+(audit.version ?? '')+' · '+audit.status+' · '+audit.scope,
      'Selected rules '+audit.rules.join(', ')+' · incomplete '+audit.incomplete,
      ...(audit.passed ? ['Passed '+(audit.passed.join(', ') || 'none')+' · could not decide '+(audit.incompleteRules?.join(', ') || 'none')+' · not applicable '+(audit.inapplicable ?? 'unknown')] : []));
    for (const violation of audit.violations) {
      add('- '+violation.reference+' · '+(violation.impact ?? 'impact unknown')+' · '+violation.count+' affected');
    }
    add('Element selectors remain in the local report.', '');
  }
  const groups = [
    { label: 'Confirmed findings', classification: 'confirmed' },
    { label: 'Suspected divergences', classification: 'suspected' },
    { label: 'Unclassified findings', classification: 'unclassified' },
  ] as const;
  for (const group of groups) {
    const findings = document.findings.filter(finding => finding.classification === group.classification);
    add(`## ${group.label} (${findings.length})`);
    for (const finding of findings) {
      add(`### ${finding.summary}`);
      add(`- Reference: ${inline(finding.reference)}`);
      add(`- Classification: ${finding.classification}; severity: ${finding.severity}; type: ${finding.type}`);
      add(`- Reproduction: ${finding.reproductions ? `${finding.reproductions.passed}/${finding.reproductions.total}` : 'unavailable'}`);
      add('- Rule expectation: ' + (finding.expectation ?? 'No reviewed description available. Confirm intended behavior with the application owner.'));
      add('- Investigation: ' + finding.nextStep);
      if (finding.rules.length) add(`- Rules: ${finding.rules.map(inline).join(', ')}`);
      if (finding.journey) {
        add(`- Journey: ${finding.journey.name ? inline(finding.journey.name) : 'unnamed'}${finding.journey.pageUrl ? ` at ${inline(finding.journey.pageUrl)}` : ''}`);
      }
      if (finding.perturbation) add(`- Perturbation: ${inline(JSON.stringify(finding.perturbation))}`);
      if (finding.observed.diffs?.entries.length) {
        add('- Observed behavior:');
        for (const diff of finding.observed.diffs.entries) {
          add(`  - Diff ${inline(diff.field)}: baseline ${inline(diff.baseline)}; failing ${inline(diff.failing)}`);
        }
        if (finding.observed.diffs.omitted) add(`  - ${finding.observed.diffs.omitted} further diff entries omitted.`);
      }
      for (const [side, requests] of [['Baseline requests', finding.observed.baselineRequests], ['Failing requests', finding.observed.failingRequests]] as const) {
        if (!requests) continue;
        add(`- ${side}: ${requests.total} recorded${requests.omitted ? `, ${requests.omitted} omitted` : ''}`);
        for (const event of requests.events) {
          add(`  - ${inline(event.reference)} ${event.method} ${inline(event.url)}${event.status !== undefined ? ` status ${event.status}` : ''}${event.failedMode ? ` failed ${event.failedMode}` : ''}`);
        }
      }
      const consoleErrors = finding.observed.consoleErrors;
      const pageErrors = finding.observed.pageErrors;
      if (consoleErrors) add(`- Console errors: ${consoleErrors.total} recorded${consoleErrors.omitted ? `, ${consoleErrors.omitted} omitted` : ''}${consoleErrors.entries.length ? `; ${consoleErrors.entries.map(inline).join('; ')}` : ''}`);
      if (pageErrors) add(`- Page errors: ${pageErrors.total} recorded${pageErrors.omitted ? `, ${pageErrors.omitted} omitted` : ''}${pageErrors.entries.length ? `; ${pageErrors.entries.map(inline).join('; ')}` : ''}`);
      if (finding.screenshots && (finding.screenshots.baseline || finding.screenshots.failing)) {
        const refs = [finding.screenshots.baseline, finding.screenshots.failing].filter((value): value is string => !!value);
        add(`- Screenshots: ${refs.map(value => inline(`screenshot:${value}`)).join(', ')}${finding.screenshots.omitted ? `; ${finding.screenshots.omitted} omitted` : ''}`);
      }
      add(`- Original evidence: ${finding.sources.map(inline).join(', ')}`);
      add('');
    }
    if (!findings.length) {
      add('No entries in this export.');
      add('');
    }
  }

  add('## Omitted or redacted');
  bullets(document.omitted);
  add('');
  add('## Context estimate');
  add(`- Original imported JSON: about ${document.context.originalTokens} tokens (${document.context.originalCharacters} characters; method: ${document.context.method}).`);
  add(`- ${document.context.note}`);
  add('');
  return lines.join('\n');
}

export type AgentEvidence = {
  markdown: string;
  json: string;
  filenames: { markdown: string; json: string };
  omitted: string[];
  stats: {
    method: string;
    originalCharacters: number;
    originalTokens: number;
    markdownTokens: number;
    jsonTokens: number;
    markdownReductionPercent: number;
    jsonReductionPercent: number;
    disclaimer: string;
  };
};

export function buildAgentEvidence(report: Report): AgentEvidence {
  const fallbackCharacters = JSON.stringify(report, (key, value) => key === 'images' ? undefined : value).length;
  const originalCharacters = typeof report.sourceCharacters === 'number' && Number.isFinite(report.sourceCharacters)
    ? report.sourceCharacters : fallbackCharacters;
  const originalTokens = Math.ceil(originalCharacters / 4);
  const document = agentDocument(report, { characters: originalCharacters, tokens: originalTokens });
  const json = `${JSON.stringify(document)}\n`;
  const markdown = renderMarkdown(document);
  const markdownTokens = estimateTokens(markdown);
  const jsonTokens = estimateTokens(json);
  const reduction = (compact: number) => originalTokens ? Math.round((1 - compact / originalTokens) * 100) : 0;
  const disclaimer = 'Token counts use the rough ceil(characters / 4) method, not a tokenizer. Context reduction is estimated context size only, not a measured coding-agent token, cost or time saving.';
  return {
    markdown,
    json,
    filenames: { markdown: 'outoforder-agent-evidence.md', json: 'outoforder-agent-evidence.json' },
    omitted: document.omitted,
    stats: {
      method: TOKEN_ESTIMATE_METHOD,
      originalCharacters,
      originalTokens,
      markdownTokens,
      jsonTokens,
      markdownReductionPercent: reduction(markdownTokens),
      jsonReductionPercent: reduction(jsonTokens),
      disclaimer,
    },
  };
}
