import type { ExploredAction, Journey, JourneyStep } from '../contracts.js';

export interface JourneyGeneratorOptions {
  /** Maximum number of journeys emitted per page URL (default: 10). */
  maxPerPage?: number;
  /** Default delay (ms) between rapid inputs (default: 40). */
  rapidInputDelayMs?: number;
  /** Default delay (ms) between parallel actions (default: 20). */
  parallelActionDelayMs?: number;
}

const DEFAULT_MAX_PER_PAGE = 10;
const DEFAULT_RAPID_INPUT_DELAY_MS = 40;
const DEFAULT_PARALLEL_DELAY_MS = 20;

export function discoveryExclusion(action: ExploredAction): 'failed-probe' | 'invalid-action' | undefined {
  if (action.probeStatus === 'failed') return 'failed-probe';
  if (
    ![action.id, action.pageUrl, action.selector].every((value) => typeof value === 'string' && value.trim()) ||
    typeof action.label !== 'string' ||
    typeof action.async !== 'boolean' ||
    !['input', 'click', 'submit', 'link'].includes(action.kind)
  ) return 'invalid-action';
  return undefined;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function actionToStep(action: ExploredAction, delayMs?: number): JourneyStep {
  if (action.kind === 'input') {
    const value = action.sampleValues?.[1] ?? 'test';
    const step: JourneyStep = {
      action: 'input',
      ...(action.activateInput ? { activateInput: true } : {}),
      selector: action.selector,
      value,
      actionId: action.id,
      label: action.label,
    };
    if (action.httpMethod !== undefined) {
      step.httpMethod = action.httpMethod;
    }
    if (delayMs !== undefined) {
      step.delayMs = delayMs;
    }
    return step;
  }

  const step: JourneyStep = {
    action: 'click',
    selector: action.selector,
    actionId: action.id,
    label: action.label,
  };
  if (action.httpMethod !== undefined) {
    step.httpMethod = action.httpMethod;
  }
  if (action.targetUrl !== undefined) {
    step.url = action.targetUrl;
  }
  if (action.repeatable !== undefined) {
    step.repeatable = action.repeatable;
  }
  if (action.mutationSemantics !== undefined) {
    step.mutationSemantics = action.mutationSemantics;
  }
  if (delayMs !== undefined) {
    step.delayMs = delayMs;
  }
  return step;
}

function groupActionsByPage(actions: ExploredAction[]): Map<string, ExploredAction[]> {
  const byPage = new Map<string, ExploredAction[]>();
  for (const action of actions) {
    const existing = byPage.get(action.pageUrl);
    if (existing) {
      existing.push(action);
    } else {
      byPage.set(action.pageUrl, [action]);
    }
  }
  return byPage;
}

/**
 * Generates race-prone short user journeys (2 to 4 steps) from Member 1's explored actions.
 *
 * Rules from specification:
 * - Only use actions marked `async: true` as race/fault triggers (links used for navigation in
 *   `click-then-navigate` may be non-async).
 * - Prioritize actions marked `overlapping: true`.
 * - Cap journeys per page (default 10) to bound scan time.
 * - Emit all 5 core templates: rapid-reinput, repeat-click, parallel-actions,
 *   click-then-navigate, and failure.
 */
export function generateJourneys(
  actions: ExploredAction[],
  options: JourneyGeneratorOptions = {},
): Journey[] {
  const maxPerPage = options.maxPerPage ?? DEFAULT_MAX_PER_PAGE;
  const rapidInputDelayMs = options.rapidInputDelayMs ?? DEFAULT_RAPID_INPUT_DELAY_MS;
  const parallelActionDelayMs = options.parallelActionDelayMs ?? DEFAULT_PARALLEL_DELAY_MS;

  if (maxPerPage <= 0 || actions.length === 0) {
    return [];
  }

  const byPage = groupActionsByPage(actions.filter((action) => !discoveryExclusion(action)));
  const allJourneys: Journey[] = [];

  for (const [pageUrl, pageActions] of byPage.entries()) {
    const asyncActions = pageActions.filter((a) => a.async && !a.prefix?.length);
    const pageJourneys: Journey[] = [];
    for (const action of pageActions.filter(a=>a.prefix?.length && a.async && a.httpMethod==='GET')) {
      if (!/^http:\/\/127\.0\.0\.1:/.test(pageUrl) || !Array.isArray(action.prefix) ||
          action.prefix.length > 3 || action.prefix.some(s=>!['input','click'].includes(s.action) ||
            s.httpMethod !== 'GET' || !s.selector || s.url !== undefined)) continue;
      pageJourneys.push({id:'dependent-'+slugify(action.id), name:'Dependent interaction '+action.label,
        pageUrl, template:'failure', priority:55, steps:[{action:'goto',url:pageUrl}, ...(action.prefix ?? []),actionToStep(action)]});
    }


    // Sort async actions so overlapping actions are prioritized deterministically.
    const sortedAsync = [...asyncActions].sort((a, b) => {
      const overlapDiff = Number(Boolean(b.overlapping)) - Number(Boolean(a.overlapping));
      if (overlapDiff !== 0) {
        return overlapDiff;
      }
      return a.id.localeCompare(b.id);
    });

    const pageLinks = pageActions.filter((a) => a.kind === 'link');
    // 1. Template: rapid-reinput (async inputs -> type short then longer value)
    for (const action of sortedAsync) {
      if (action.kind !== 'input') {
        continue;
      }
      const [firstVal, secondVal] = action.sampleValues ?? ['re', 'react'];
      const overlapBonus = action.overlapping ? 25 : 0;
      const step1: JourneyStep = {
        action: 'input',
        ...(action.activateInput ? { activateInput: true } : {}),
        selector: action.selector,
        value: firstVal,
        actionId: action.id,
        label: action.label,
      };
      const step2: JourneyStep = {
        action: 'input',
        ...(action.activateInput ? { activateInput: true } : {}),
        selector: action.selector,
        value: secondVal,
        delayMs: rapidInputDelayMs,
        actionId: action.id,
        label: action.label,
      };
      if (action.httpMethod !== undefined) {
        step1.httpMethod = action.httpMethod;
        step2.httpMethod = action.httpMethod;
      }
      pageJourneys.push({
        id: `journey-rapid-reinput-${slugify(action.id)}`,
        name: `Rapid re-input on ${action.label}`,
        pageUrl,
        template: 'rapid-reinput',
        priority: 80 + overlapBonus,
        steps: [{ action: 'goto', url: pageUrl }, step1, step2],
      });
    }

    // 2. Template: repeat-click (async button/submit firing POST)
    // Baseline executes 1 POST; schedule fuzzer attaches a `duplicate` perturbation (30ms)
    // so baseline vs duplicated state can be cleanly compared without self-contaminating baseline.
    for (const action of sortedAsync) {
      if (
        action.httpMethod !== 'POST' ||
        (action.kind !== 'click' && action.kind !== 'submit')
      ) {
        continue;
      }
      const overlapBonus = action.overlapping ? 20 : 0;
      pageJourneys.push({
        id: `journey-repeat-click-${slugify(action.id)}`,
        name: `Repeat click on ${action.label}`,
        pageUrl,
        template: 'repeat-click',
        priority: 78 + overlapBonus,
        steps: [{ action: 'goto', url: pageUrl }, actionToStep(action)],
      });
    }

    // 3. Template: parallel-actions (two distinct async actions on the same page)
    for (let i = 0; i < sortedAsync.length; i += 1) {
      const first = sortedAsync[i];
      if (!first) {
        continue;
      }
      for (let j = i + 1; j < sortedAsync.length; j += 1) {
        const second = sortedAsync[j];
        if (!second) {
          continue;
        }
        const overlapCount =
          Number(Boolean(first.overlapping)) + Number(Boolean(second.overlapping));
        pageJourneys.push({
          id: `journey-parallel-${slugify(first.id)}-${slugify(second.id)}`,
          name: `Parallel actions: ${first.label} + ${second.label}`,
          pageUrl,
          template: 'parallel-actions',
          priority: 65 + overlapCount * 15,
          steps: [
            { action: 'goto', url: pageUrl },
            actionToStep(first),
            actionToStep(second, parallelActionDelayMs),
          ],
        });
      }
    }

    // 4. Template: click-then-navigate (async click/submit + a link on the same page)
    if (pageLinks.length > 0) {
      const primaryLink = pageLinks[0];
      if (primaryLink) {
        for (const action of sortedAsync) {
          if (action.kind !== 'click' && action.kind !== 'submit') {
            continue;
          }
          const overlapBonus = action.overlapping ? 15 : 0;
          pageJourneys.push({
            id: `journey-click-nav-${slugify(action.id)}-${slugify(primaryLink.id)}`,
            name: `Click ${action.label} then navigate to ${primaryLink.label}`,
            pageUrl,
            template: 'click-then-navigate',
            priority: 60 + overlapBonus,
            steps: [
              { action: 'goto', url: pageUrl },
              actionToStep(action),
              actionToStep(primaryLink, 30),
            ],
          });
        }
      }
    }

    // 5. Template: failure (any async action performed once for fault injection)
    for (const action of sortedAsync) {
      const overlapBonus = action.overlapping ? 10 : 0;
      pageJourneys.push({
        id: `journey-failure-${slugify(action.id)}`,
        name: `Failure injection on ${action.label}`,
        pageUrl,
        template: 'failure',
        priority: 50 + overlapBonus,
        steps: [{ action: 'goto', url: pageUrl }, actionToStep(action)],
      });
    }

    // Sort by priority desc, then deterministic id asc, and cap per page.
    pageJourneys.sort((a, b) => {
      if (b.priority !== a.priority) {
        return b.priority - a.priority;
      }
      return a.id.localeCompare(b.id);
    });

    allJourneys.push(...pageJourneys.slice(0, maxPerPage));
  }

  return allJourneys;
}
