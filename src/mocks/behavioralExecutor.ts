import type {
  ExecutionContext,
  ExecutionMetadata,
  IsolationStatus,
  Journey,
  JourneyExecutor,
  Perturbation,
  RequestEvent,
  RunResult,
} from '../contracts.js';
import { computeReferenceDeliveryOrder } from '../detect/dependencyGraph.js';

export interface BehavioralMockOptions {
  mode: 'buggy' | 'fixed';
  /** Enable stretch bugs (hung-request and navigate-away) when mode === 'buggy'. */
  enableStretchBugs?: boolean;
  /** Inject realistic non-deterministic noise (timestamps, UUIDs, animation classes) on every run. */
  injectNoise?: boolean;
  /** Optional map of journeyId -> failCount (e.g., 2 means fails first 2 calls then succeeds, testing flaky drop). */
  flakyFailures?: Record<string, number>;
  /** Backend isolation status reported in execution metadata (default: 'isolated'). */
  isolationStatus?: IsolationStatus;
}

const SEARCH_CATALOG: Record<string, string[]> = {
  r: ['Red Mug', 'Retro Keyboard', 'React Handbook', 'React Router Guide', 'Running Shoes'],
  re: ['Red Mug', 'Retro Keyboard', 'React Handbook', 'React Router Guide'],
  rea: ['React Handbook', 'React Router Guide', 'Reading Lamp'],
  react: ['React Handbook', 'React Router Guide'],
};

function makeUuid(counter: number): string {
  const hex = counter.toString(16).padStart(12, '0');
  return `550e8400-e29b-41d4-a716-${hex}`;
}

function makeTimestamp(counter: number): { iso: string; clock: string } {
  const sec = (10 + ((counter * 7) % 50)).toString().padStart(2, '0');
  const min = (15 + (Math.floor(counter / 5) % 40)).toString().padStart(2, '0');
  return {
    iso: `2026-12-07T12:${min}:${sec}.123Z`,
    clock: `12:${min}:${sec} PM`,
  };
}

function getSearchResults(query: string): string[] {
  const normalized = query.toLowerCase();
  const exact = SEARCH_CATALOG[normalized];
  if (exact) {
    return exact;
  }
  return [`Result for ${query}`];
}

function buildFooterNoise(counter: number, injectNoise: boolean): {
  html: string;
  text: string;
  animClass: string;
  meta: Record<string, unknown>;
} {
  if (!injectNoise) {
    return {
      html: '<footer data-request-id="static">Synced</footer>',
      text: 'Synced',
      animClass: 'anim-idle',
      meta: { serverVersion: '1.0.0' },
    };
  }
  const uuid = makeUuid(counter);
  const { iso, clock } = makeTimestamp(counter);
  const animClass = `anim-pulse-${counter % 3}`;
  return {
    html: `<footer class="${animClass}" data-request-id="${uuid}" data-rendered-at="${iso}">Updated at ${clock} (req ${uuid})</footer>`,
    text: `Updated at ${clock} (req ${uuid})`,
    animClass,
    meta: {
      serverVersion: '1.0.0',
      requestId: uuid,
      timestamp: iso,
      renderTick: counter,
    },
  };
}

function perturbationTag(p: Perturbation): string {
  switch (p.kind) {
    case 'none':
      return 'baseline';
    case 'reorder':
      return `reorder-${p.deliveryOrder.join('-')}`;
    case 'fail':
      return `fail-${p.requestIndex}-${p.mode}`;
    case 'duplicate':
      return `duplicate-${p.stepIndex}`;
    case 'hang':
      return `hang-${p.requestIndex}`;
    case 'navigate-away':
      return `navaway-${p.requestIndex}`;
  }
}

function buildValidExecution(
  perturbation: Perturbation,
  timeline: readonly RequestEvent[],
  isolationStatus: IsolationStatus,
  includeDuplicateInteraction = true,
): ExecutionMetadata {
  const observedOrder = computeReferenceDeliveryOrder(timeline);
  return {
    status: 'ok',
    replayCompleted: true,
    perturbationApplied: perturbation.kind !== 'none',
    ...(perturbation.kind === 'reorder'
      ? { requestedOrder: [...perturbation.deliveryOrder] }
      : {}),
    ...(includeDuplicateInteraction && perturbation.kind === 'duplicate'
      ? {
          duplicateInteraction: {
            stepIndex: perturbation.stepIndex,
            attemptsExecuted: 2,
            suppressedByClientUi: false,
          },
        }
      : {}),
    observedOrder,
    isolationStatus,
  };
}

/**
 * Compatibility adapter wrapping a legacy 2-argument Member 1 executor that does not yet
 * populate `RunResult.execution`. Conservatively marks `isolationStatus: 'unknown'` unless
 * explicitly configured, and derives `observedOrder` from `requestTimeline`.
 */
export function adaptLegacyExecutor(
  legacyExecutor: (journey: Journey, perturbation: Perturbation) => Promise<RunResult>,
  options: { isolationStatus?: IsolationStatus } = {},
): JourneyExecutor {
  const isolationStatus = options.isolationStatus ?? 'unknown';
  return async (
    journey: Journey,
    perturbation: Perturbation,
    context?: ExecutionContext,
  ): Promise<RunResult> => {
    if (context?.signal?.aborted) {
      throw new Error('Aborted before invoking legacy executor');
    }
    const result = await legacyExecutor(journey, perturbation);
    if (result.execution) {
      return result;
    }
    return {
      ...result,
      execution: buildValidExecution(
        perturbation,
        result.requestTimeline,
        isolationStatus,
        false,
      ),
    };
  };
}

/**
 * Behavioral mock executor simulating a stateful demo shop application.
 *
 * It does NOT hardcode findings; instead it executes the journey steps,
 * simulates overlapping network timelines, applies reorder/fail/duplicate/hang/navigate-away
 * perturbations to the simulated frontend state machine, and returns realistic RunResults
 * complete with execution validity metadata and dynamic baseline noise.
 */
export function createBehavioralExecutor(
  options: BehavioralMockOptions,
): JourneyExecutor {
  const {
    mode,
    enableStretchBugs = false,
    injectNoise = true,
    flakyFailures = {},
    isolationStatus = 'isolated',
  } = options;

  let callCounter = 0;
  const flakyCallCounts = new Map<string, number>();

  return (
    journey: Journey,
    perturbation: Perturbation,
    context?: ExecutionContext,
  ): Promise<RunResult> => {
    if (context?.signal?.aborted) {
      const err = new Error('Behavioral mock execution cancelled') as Error & {
        cleanupAcknowledged: boolean;
      };
      err.cleanupAcknowledged = true;
      return Promise.reject(err);
    }

    callCounter += 1;
    const runId = callCounter;
    const noise = buildFooterNoise(runId, injectNoise);
    const screenshotPath = `runs/screenshots/${journey.id}-${perturbationTag(perturbation)}.png`;

    const inputSteps = journey.steps
      .map((step, idx) => ({ step, idx }))
      .filter(({ step }) => step.action === 'input' && step.selector === '#search');

    const payStep = journey.steps
      .map((step, idx) => ({ step, idx }))
      .find(({ step }) => step.selector === '#pay-btn');

    const ordersStep = journey.steps
      .map((step, idx) => ({ step, idx }))
      .find(({ step }) => step.selector === '#load-orders');

    const navStep = journey.steps
      .map((step, idx) => ({ step, idx }))
      .find(({ step }) => step.selector?.includes('/home') || step.url?.endsWith('/home'));

    // Optional flaky simulation for testing 3/3 confirmation & flaky logging.
    const flakyLimit = flakyFailures[journey.id];
    if (flakyLimit !== undefined && perturbation.kind !== 'none') {
      const seen = (flakyCallCounts.get(journey.id) ?? 0) + 1;
      flakyCallCounts.set(journey.id, seen);
      if (seen <= flakyLimit) {
        const isFailPerturbation =
          perturbation.kind === 'fail' && perturbation.requestIndex === 0;
        const timeline: RequestEvent[] = [
          {
            index: 0,
            method: 'GET',
            url: `${journey.pageUrl}/api/data`,
            sentAt: 100,
            deliveredAt: 220,
            status: isFailPerturbation
              ? perturbation.mode === '500'
                ? 500
                : 0
              : 200,
            completed: !isFailPerturbation || perturbation.mode === '500',
            ...(isFailPerturbation ? { failedMode: perturbation.mode } : {}),
          },
        ];
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: `Transient glitch on ${journey.name}. ${noise.text}`,
          domHtml: `<html><body><main class="${noise.animClass}"><div id="error">Transient glitch</div></main>${noise.html}</body></html>`,
          apiState: { status: 'transient-error', meta: noise.meta },
          consoleErrors: ['Uncaught Error: Transient flake'],
          requestTimeline: timeline,
          screenshotPath,
          durationMs: 250,
          execution: buildValidExecution(perturbation, timeline, isolationStatus),
        });
      }
    }

    // --- Scenario 1: Racy Search (#search rapid-reinput or failure) ---
    if (inputSteps.length > 0) {
      const queries = inputSteps.map(({ step }) => step.value ?? 're');
      const baseTimeline: RequestEvent[] = inputSteps.map(({ idx }, reqIdx) => ({
        index: reqIdx,
        method: 'GET',
        url: `http://localhost:3000/api/search?q=${encodeURIComponent(queries[reqIdx] ?? '')}`,
        sentAt: 100 + reqIdx * 40,
        deliveredAt: 250 + reqIdx * 60,
        status: 200,
        stepIndex: idx,
        completed: true,
      }));

      if (perturbation.kind === 'fail') {
        const failedTimeline = baseTimeline.map((ev) =>
          ev.index === perturbation.requestIndex
            ? {
                ...ev,
                status: perturbation.mode === '500' ? 500 : 0,
                failedMode: perturbation.mode,
              }
            : ev,
        );
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: `Search unavailable. Please try again. ${noise.text}`,
          domHtml: `<html><body><main class="${noise.animClass}"><div id="search-error" role="alert">Search unavailable. Please try again.</div></main>${noise.html}</body></html>`,
          apiState: { query: queries[queries.length - 1], error: true, meta: noise.meta },
          consoleErrors: [],
          requestTimeline: failedTimeline,
          screenshotPath,
          durationMs: 310,
          execution: buildValidExecution(perturbation, failedTimeline, isolationStatus),
        });
      }

      const naturalOrder = baseTimeline.map((ev) => ev.index);
      const deliveryOrder =
        perturbation.kind === 'reorder' && perturbation.deliveryOrder.length === baseTimeline.length
          ? perturbation.deliveryOrder
          : naturalOrder;

      const timeline: RequestEvent[] = baseTimeline.map((ev) => {
        const posInDelivery = deliveryOrder.indexOf(ev.index);
        const deliveredAt = 240 + (posInDelivery >= 0 ? posInDelivery : ev.index) * 90;
        return { ...ev, deliveredAt };
      });

      const lastDeliveredIdx = deliveryOrder[deliveryOrder.length - 1] ?? baseTimeline.length - 1;
      const latestInputIdx = baseTimeline.length - 1;
      const renderedIdx = mode === 'buggy' ? lastDeliveredIdx : latestInputIdx;
      const renderedQuery = queries[renderedIdx] ?? '';
      const items = getSearchResults(renderedQuery);
      const listHtml = items.map((item) => `<li>${item}</li>`).join('');

      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: `Showing ${items.length} results for "${renderedQuery}": ${items.join(', ')} ${noise.text}`,
        domHtml: `<html><body><main class="${noise.animClass}"><ul id="search-results" data-query="${renderedQuery}">${listHtml}</ul></main>${noise.html}</body></html>`,
        apiState: {
          query: renderedQuery,
          results: items,
          meta: noise.meta,
        },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath,
        durationMs: 360,
        execution: buildValidExecution(perturbation, timeline, isolationStatus),
      });
    }

    // --- Scenario 2: Checkout Double-Submit (#pay-btn) ---
    if (payStep) {
      if (perturbation.kind === 'fail') {
        const failTimeline: RequestEvent[] = [
          {
            index: 0,
            method: 'POST',
            url: 'http://localhost:3000/api/checkout',
            sentAt: 110,
            deliveredAt: 260,
            status: perturbation.mode === '500' ? 500 : 0,
            failedMode: perturbation.mode,
            stepIndex: payStep.idx,
            completed: true,
          },
        ];
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: `Payment failed. Please retry. ${noise.text}`,
          domHtml: `<html><body><main class="${noise.animClass}"><div id="checkout-error" role="alert">Payment failed. Please retry.</div></main>${noise.html}</body></html>`,
          apiState: { orders: [], orderCount: 0, meta: noise.meta },
          consoleErrors: [],
          requestTimeline: failTimeline,
          screenshotPath,
          durationMs: 290,
          execution: buildValidExecution(perturbation, failTimeline, isolationStatus),
        });
      }

      const isDuplicate = perturbation.kind === 'duplicate';
      const timeline: RequestEvent[] = isDuplicate
        ? [
            {
              index: 0,
              method: 'POST',
              url: 'http://localhost:3000/api/checkout',
              sentAt: 110,
              deliveredAt: 340,
              status: 201,
              stepIndex: payStep.idx,
              completed: true,
            },
            {
              index: 1,
              method: 'POST',
              url: 'http://localhost:3000/api/checkout',
              sentAt: 110 + (perturbation.delayMs ?? 30),
              deliveredAt: 380,
              status: mode === 'buggy' ? 201 : 409,
              stepIndex: payStep.idx,
              completed: true,
            },
          ]
        : [
            {
              index: 0,
              method: 'POST',
              url: 'http://localhost:3000/api/checkout',
              sentAt: 110,
              deliveredAt: 330,
              status: 201,
              stepIndex: payStep.idx,
              completed: true,
            },
          ];

      const orderCount = isDuplicate && mode === 'buggy' ? 2 : 1;
      const orders = Array.from({ length: orderCount }, () => ({
        item: 'React Handbook',
        amount: 49,
      }));
      const total = orderCount * 49;

      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: `Order confirmed! Total orders: ${orderCount} ($${total}.00) ${noise.text}`,
        domHtml: `<html><body><main class="${noise.animClass}"><section id="checkout-summary" data-orders="${orderCount}">Order confirmed! Total orders: ${orderCount} ($${total}.00)</section></main>${noise.html}</body></html>`,
        apiState: {
          orders,
          orderCount,
          meta: noise.meta,
        },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath,
        durationMs: 400,
        execution: buildValidExecution(perturbation, timeline, isolationStatus),
      });
    }

    // --- Scenario 3: Orders Page (#load-orders: endless spinner, hung-request, navigate-away) ---
    if (ordersStep) {
      const baseEvent: RequestEvent = {
        index: 0,
        method: 'GET',
        url: 'http://localhost:3000/api/orders',
        sentAt: 100,
        deliveredAt: 260,
        status: 200,
        stepIndex: ordersStep.idx,
        completed: true,
      };

      if (perturbation.kind === 'hang') {
        const isBuggyHang = mode === 'buggy' && enableStretchBugs;
        const hungTimeline: RequestEvent[] = [
          {
            ...baseEvent,
            deliveredAt: 5200,
            status: 0,
            completed: false,
          },
        ];
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: isBuggyHang
            ? `Loading orders... ${noise.text}`
            : `Request taking too long. Cancel or navigate away. ${noise.text}`,
          domHtml: isBuggyHang
            ? `<html><body><main class="${noise.animClass}"><section id="orders-panel" aria-busy="true"><div class="spinner" role="progressbar">Loading orders...</div></section></main>${noise.html}</body></html>`
            : `<html><body><main class="${noise.animClass}"><section id="orders-panel" aria-busy="false"><button id="cancel-btn">Cancel</button></section></main>${noise.html}</body></html>`,
          apiState: { orders: [], meta: noise.meta },
          consoleErrors: [],
          requestTimeline: hungTimeline,
          screenshotPath,
          durationMs: isBuggyHang ? 5200 : 180,
          hangProbe: isBuggyHang
            ? {
                cancelResponded: false,
                backResponded: false,
                linkResponded: false,
                elapsedMs: 5200,
              }
            : {
                cancelResponded: true,
                backResponded: true,
                linkResponded: true,
                elapsedMs: 90,
              },
          execution: buildValidExecution(perturbation, hungTimeline, isolationStatus),
        });
      }

      if (perturbation.kind === 'navigate-away') {
        const isBuggyNavAway = mode === 'buggy' && enableStretchBugs;
        const navTimeline: RequestEvent[] = [
          {
            ...baseEvent,
            deliveredAt: 450,
            status: 200,
            completed: true,
          },
        ];
        const targetUrl = perturbation.navigateToUrl;
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: targetUrl,
          visibleText: isBuggyNavAway
            ? `Welcome Home. Toast: Loaded 2 orders (Order #1001, Order #1002) ${noise.text}`
            : `Welcome Home. ${noise.text}`,
          domHtml: isBuggyNavAway
            ? `<html><body><main class="${noise.animClass}"><h1>Welcome Home</h1><div class="toast stale-data">Loaded 2 orders</div></main>${noise.html}</body></html>`
            : `<html><body><main class="${noise.animClass}"><h1>Welcome Home</h1></main>${noise.html}</body></html>`,
          apiState: { page: 'home', staleOrdersInjected: isBuggyNavAway, meta: noise.meta },
          consoleErrors: [],
          requestTimeline: navTimeline,
          screenshotPath,
          durationMs: 480,
          execution: buildValidExecution(perturbation, navTimeline, isolationStatus),
        });
      }

      if (perturbation.kind === 'fail') {
        const failedTimeline: RequestEvent[] = [
          {
            ...baseEvent,
            deliveredAt: 220,
            status: perturbation.mode === '500' ? 500 : 0,
            failedMode: perturbation.mode,
          },
        ];

        if (mode === 'buggy') {
          return Promise.resolve({
            journeyId: journey.id,
            perturbation,
            finalUrl: journey.pageUrl,
            visibleText: `Loading orders... ${noise.text}`,
            domHtml: `<html><body><main class="${noise.animClass}"><section id="orders-panel" aria-busy="true"><div class="spinner" role="progressbar">Loading orders...</div></section></main>${noise.html}</body></html>`,
            apiState: { orders: [], loading: true, meta: noise.meta },
            consoleErrors: [
              `UnhandledPromiseRejection: Failed to load /api/orders (${perturbation.mode})`,
            ],
            requestTimeline: failedTimeline,
            screenshotPath,
            durationMs: 260,
            execution: buildValidExecution(perturbation, failedTimeline, isolationStatus),
          });
        }

        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: `Could not load orders. Please retry. ${noise.text}`,
          domHtml: `<html><body><main class="${noise.animClass}"><section id="orders-panel" aria-busy="false"><div class="error-banner" role="alert">Could not load orders. Please retry.</div></section></main>${noise.html}</body></html>`,
          apiState: { orders: [], loading: false, meta: noise.meta },
          consoleErrors: [],
          requestTimeline: failedTimeline,
          screenshotPath,
          durationMs: 240,
          execution: buildValidExecution(perturbation, failedTimeline, isolationStatus),
        });
      }

      if (navStep) {
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: 'http://localhost:3000/home',
          visibleText: `Welcome Home. ${noise.text}`,
          domHtml: `<html><body><main class="${noise.animClass}"><h1>Welcome Home</h1></main>${noise.html}</body></html>`,
          apiState: { page: 'home', staleOrdersInjected: false, meta: noise.meta },
          consoleErrors: [],
          requestTimeline: [baseEvent],
          screenshotPath,
          durationMs: 280,
          execution: buildValidExecution(perturbation, [baseEvent], isolationStatus),
        });
      }

      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: `Your Orders: Order #1001, Order #1002 ${noise.text}`,
        domHtml: `<html><body><main class="${noise.animClass}"><section id="orders-panel" aria-busy="false"><ul><li>Order #1001</li><li>Order #1002</li></ul></section></main>${noise.html}</body></html>`,
        apiState: {
          orders: ['Order #1001', 'Order #1002'],
          loading: false,
          meta: noise.meta,
        },
        consoleErrors: [],
        requestTimeline: [baseEvent],
        screenshotPath,
        durationMs: 270,
        execution: buildValidExecution(perturbation, [baseEvent], isolationStatus),
      });
    }

    const isDefaultFail =
      perturbation.kind === 'fail' && perturbation.requestIndex === 0;
    const defaultTimeline: RequestEvent[] = [
      {
        index: 0,
        method: 'GET',
        url: `${journey.pageUrl}/api/data`,
        sentAt: 100,
        deliveredAt: 220,
        status: isDefaultFail
          ? perturbation.mode === '500'
            ? 500
            : 0
          : 200,
        completed: !isDefaultFail || perturbation.mode === '500',
        ...(isDefaultFail ? { failedMode: perturbation.mode } : {}),
      },
    ];
    return Promise.resolve({
      journeyId: journey.id,
      perturbation,
      finalUrl: journey.pageUrl,
      visibleText: `Page loaded ${noise.text}`,
      domHtml: `<html><body><main class="${noise.animClass}"><p>Page loaded</p></main>${noise.html}</body></html>`,
      apiState: { ok: true, meta: noise.meta },
      consoleErrors: [],
      requestTimeline: defaultTimeline,
      screenshotPath,
      durationMs: 240,
      execution: buildValidExecution(perturbation, defaultTimeline, isolationStatus),
    });
  };
}
