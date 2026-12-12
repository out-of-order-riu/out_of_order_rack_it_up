import type {
  ApplicationInvariant,
  ExploredAction,
  ExploreResult,
  InputOutputBinding,
  Journey,
  JourneyExecutor,
  Perturbation,
  RequestEvent,
  RunResult,
} from '../../src/contracts.js';
import type { ComparisonResult } from '../../src/detect/compare.js';
import { computeReferenceDeliveryOrder } from '../../src/detect/dependencyGraph.js';
import type { RaceBenchScenario } from './types.js';

function exploreOf(actions: ExploredAction[]): ExploreResult {
  return {
    baseUrl: 'http://bench.local',
    exploredAt: '2026-12-07T00:00:00.000Z',
    actions,
  };
}

function apiFieldBinding(id: string, apiKey: string): InputOutputBinding {
  return {
    id,
    description: `Binds user input sequence to apiState.${apiKey}`,
    extractRenderedValue: (run) =>
      typeof run.apiState[apiKey] === 'string' ? run.apiState[apiKey] : undefined,
  };
}

function validExec(
  perturbation: Perturbation,
  timeline: readonly RequestEvent[],
  isolationStatus: 'isolated' | 'shared' | 'unknown' = 'isolated',
): NonNullable<RunResult['execution']> {
  return {
    status: 'ok',
    replayCompleted: true,
    perturbationApplied: perturbation.kind !== 'none',
    ...(perturbation.kind === 'reorder' ? { requestedOrder: [...perturbation.deliveryOrder] } : {}),
    observedOrder: computeReferenceDeliveryOrder(timeline),
    isolationStatus,
  };
}

function makeReorderedTimeline(
  baseTimeline: readonly RequestEvent[],
  perturbation: Perturbation,
): { timeline: RequestEvent[]; deliveryOrder: number[] } {
  const natural = computeReferenceDeliveryOrder(baseTimeline);
  const deliveryOrder =
    perturbation.kind === 'reorder' && perturbation.deliveryOrder.length === baseTimeline.length
      ? perturbation.deliveryOrder
      : natural;
  const timeline = baseTimeline.map((ev) => {
    const pos = deliveryOrder.indexOf(ev.index);
    return {
      ...ev,
      deliveredAt: 200 + (pos >= 0 ? pos : ev.index) * 80,
    };
  });
  return { timeline, deliveryOrder };
}

function createSelectionStateMachineExecutor(config: {
  pageUrl: string;
  endpoint: string;
  values: [string, string];
  domAttr: string;
  apiKey: string;
  renderLabel: (v: string) => string;
  lastResponseWins: boolean;
  extraPayload?: (v: string) => Record<string, unknown>;
  naturallyOutOfOrderBaseline?: boolean;
}): JourneyExecutor {
  return (journey: Journey, perturbation: Perturbation): Promise<RunResult> => {
    const [v0, v1] = config.values;
    const baseTimeline: RequestEvent[] = [
      {
        index: 0,
        method: 'GET',
        url: `${config.pageUrl}${config.endpoint}?v=${encodeURIComponent(v0)}`,
        sentAt: 100,
        deliveredAt: config.naturallyOutOfOrderBaseline ? 320 : 220,
        status: 200,
        stepIndex: 1,
        completed: true,
      },
      {
        index: 1,
        method: 'GET',
        url: `${config.pageUrl}${config.endpoint}?v=${encodeURIComponent(v1)}`,
        sentAt: 130,
        deliveredAt: config.naturallyOutOfOrderBaseline ? 240 : 300,
        status: 200,
        stepIndex: 2,
        completed: true,
      },
    ];

    if (perturbation.kind === 'fail') {
      const failTl = baseTimeline.map((ev) =>
        ev.index === perturbation.requestIndex
          ? { ...ev, status: perturbation.mode === '500' ? 500 : 0, failedMode: perturbation.mode }
          : ev,
      );
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: config.pageUrl,
        visibleText: 'Temporary error. Retry.',
        domHtml: '<html><body><div role="alert">Temporary error. Retry.</div></body></html>',
        apiState: { error: true },
        consoleErrors: [],
        requestTimeline: failTl,
        screenshotPath: `runs/bench/${journey.id}.png`,
        durationMs: 250,
        execution: validExec(perturbation, failTl),
      });
    }

    const { timeline, deliveryOrder } = makeReorderedTimeline(baseTimeline, perturbation);
    const lastDelivered = deliveryOrder[deliveryOrder.length - 1] ?? 1;
    const chosen = config.lastResponseWins ? (lastDelivered === 0 ? v0 : v1) : v1;
    const label = config.renderLabel(chosen);

    return Promise.resolve({
      journeyId: journey.id,
      perturbation,
      finalUrl: config.pageUrl,
      visibleText: label,
      domHtml: `<html><body><section id="view" ${config.domAttr}="${chosen}">${label}</section></body></html>`,
      apiState: {
        [config.apiKey]: chosen,
        ...(config.extraPayload ? config.extraPayload(chosen) : {}),
      },
      consoleErrors: [],
      requestTimeline: timeline,
      screenshotPath: `runs/bench/${journey.id}.png`,
      durationMs: 320,
      execution: validExec(perturbation, timeline),
    });
  };
}

/**
 * RaceBench: 34 independent behavioral scenarios covering all 23 core classes,
 * plus 11 multi-request & adversarial scenarios designed to empirically compare
 * random, pairwise, static risk-guided, and adaptive exploration strategies
 * across both Unassisted Black-Box and Invariant-Assisted tracks.
 */
export function createRaceBenchScenarios(): RaceBenchScenario[] {
  const scenarios: RaceBenchScenario[] = [];

  // 1. Stale search responses (BUG)
  scenarios.push({
    id: 'stale-search-responses',
    name: 'Stale search responses overwrite latest query',
    category: 'stale-response',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    inputOutputBindings: [apiFieldBinding('search-active-term', 'activeTerm')],
    explore: exploreOf([
      {
        id: 'search-box',
        pageUrl: 'http://bench.local/search',
        selector: '#search',
        label: 'Search',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['re', 'react'],
      },
    ]),
    createExecutor: () =>
      createSelectionStateMachineExecutor({
        pageUrl: 'http://bench.local/search',
        endpoint: '/api/search',
        values: ['re', 'react'],
        domAttr: 'data-filter',
        apiKey: 'activeTerm',
        renderLabel: (v) => `Results for ${v}`,
        lastResponseWins: true,
      }),
  });

  // 2. Stale product selection (BUG)
  scenarios.push({
    id: 'stale-product-selection',
    name: 'Stale product detail overwrites newly selected SKU',
    category: 'stale-response',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    inputOutputBindings: [apiFieldBinding('product-selected-sku', 'selectedSku')],
    explore: exploreOf([
      {
        id: 'prod-picker',
        pageUrl: 'http://bench.local/catalog',
        selector: '#sku-input',
        label: 'Product selector',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['sku-100', 'sku-200'],
      },
    ]),
    createExecutor: () =>
      createSelectionStateMachineExecutor({
        pageUrl: 'http://bench.local/catalog',
        endpoint: '/api/product',
        values: ['sku-100', 'sku-200'],
        domAttr: 'data-product',
        apiKey: 'selectedSku',
        renderLabel: (v) => `Product ${v}`,
        lastResponseWins: true,
      }),
  });

  // 3. Stale pricing information (BUG)
  scenarios.push({
    id: 'stale-pricing-information',
    name: 'Stale pricing tier overwrites selected plan price',
    category: 'stale-response',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    inputOutputBindings: [apiFieldBinding('pricing-plan-tier', 'planTier')],
    explore: exploreOf([
      {
        id: 'tier-picker',
        pageUrl: 'http://bench.local/pricing',
        selector: '#tier',
        label: 'Pricing tier',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['starter', 'enterprise'],
      },
    ]),
    createExecutor: () =>
      createSelectionStateMachineExecutor({
        pageUrl: 'http://bench.local/pricing',
        endpoint: '/api/quote',
        values: ['starter', 'enterprise'],
        domAttr: 'data-selected',
        apiKey: 'planTier',
        renderLabel: (v) => (v === 'starter' ? 'Starter $19/mo' : 'Enterprise $499/mo'),
        extraPayload: (v) => ({ price: v === 'starter' ? 19 : 499 }),
        lastResponseWins: true,
      }),
  });

  // 4. Correct latest-input handling (NO BUG)
  scenarios.push({
    id: 'correct-latest-input-handling',
    name: 'AbortController / sequence guard ignores stale search response',
    category: 'stale-response',
    groundTruth: 'no-bug',
    inputOutputBindings: [apiFieldBinding('search-safe-term', 'activeTerm')],
    explore: exploreOf([
      {
        id: 'search-safe',
        pageUrl: 'http://bench.local/search-safe',
        selector: '#search',
        label: 'Safe search',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['re', 'react'],
      },
    ]),
    createExecutor: () =>
      createSelectionStateMachineExecutor({
        pageUrl: 'http://bench.local/search-safe',
        endpoint: '/api/search',
        values: ['re', 'react'],
        domAttr: 'data-filter',
        apiKey: 'activeTerm',
        renderLabel: (v) => `Results for ${v}`,
        lastResponseWins: false,
      }),
  });

  // 5. Legitimate out-of-order rendering (NO BUG)
  scenarios.push({
    id: 'legitimate-out-of-order-rendering',
    name: 'Baseline naturally arrives out-of-order and app handles both orders cleanly',
    category: 'stale-response',
    groundTruth: 'no-bug',
    explore: exploreOf([
      {
        id: 'ooo-safe',
        pageUrl: 'http://bench.local/ooo',
        selector: '#search',
        label: 'Out-of-order safe',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['a', 'ab'],
      },
    ]),
    createExecutor: () =>
      createSelectionStateMachineExecutor({
        pageUrl: 'http://bench.local/ooo',
        endpoint: '/api/search',
        values: ['a', 'ab'],
        domAttr: 'data-filter',
        apiKey: 'activeTerm',
        renderLabel: (v) => `Results for ${v}`,
        lastResponseWins: false,
        naturallyOutOfOrderBaseline: true,
      }),
  });

  // 6. Incorrect outbound payload caused by a race (BUG)
  const payloadInvariant: ApplicationInvariant<ComparisonResult> = {
    id: 'outbound-payload-matches-selected-coupon',
    description: 'Submitted checkout payload must match the final selected discount',
    check: ({ perturbed }) =>
      perturbed.apiState['submittedCoupon'] === 'EXPIRED5'
        ? {
            invariantId: 'outbound-payload-matches-selected-coupon',
            description: 'Race sent stale coupon EXPIRED5 in checkout payload',
            findingType: 'race-reorder',
          }
        : null,
  };
  scenarios.push({
    id: 'incorrect-outbound-payload-race',
    name: 'Race corrupts outbound mutation payload with stale coupon state',
    category: 'payload-race',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    invariants: [payloadInvariant],
    explore: exploreOf([
      {
        id: 'coupon-input',
        pageUrl: 'http://bench.local/cart-coupon',
        selector: '#coupon',
        label: 'Apply coupon',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'POST',
        sampleValues: ['EXPIRED5', 'SAVE20'],
      },
    ]),
    createExecutor: () =>
      createSelectionStateMachineExecutor({
        pageUrl: 'http://bench.local/cart-coupon',
        endpoint: '/api/coupon',
        values: ['EXPIRED5', 'SAVE20'],
        domAttr: 'data-value',
        apiKey: 'submittedCoupon',
        renderLabel: (v) => `Applied coupon ${v}`,
        lastResponseWins: true,
      }),
  });

  // 7. HTTP failure with endless loading (BUG)
  scenarios.push({
    id: 'http-failure-endless-loading',
    name: 'HTTP 500 leaves loading spinner stuck forever',
    category: 'http-failure',
    groundTruth: 'bug',
    expectedFindingType: 'unhandled-failure',
    explore: exploreOf([
      {
        id: 'load-feed',
        pageUrl: 'http://bench.local/feed',
        selector: '#load-feed',
        label: 'Load feed',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const timeline: RequestEvent[] = [
        {
          index: 0,
          method: 'GET',
          url: 'http://bench.local/api/feed',
          sentAt: 100,
          deliveredAt: 200,
          status: perturbation.kind === 'fail' ? (perturbation.mode === '500' ? 500 : 0) : 200,
          ...(perturbation.kind === 'fail' ? { failedMode: perturbation.mode } : {}),
          stepIndex: 1,
          completed: true,
        },
      ];
      if (perturbation.kind === 'fail') {
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Loading feed...',
          domHtml: '<html><body><div aria-busy="true" class="spinner">Loading feed...</div></body></html>',
          apiState: { loading: true },
          consoleErrors: [],
          requestTimeline: timeline,
          screenshotPath: 'runs/bench/feed.png',
          durationMs: 210,
          execution: validExec(perturbation, timeline),
        });
      }
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: 'Feed loaded: 3 posts',
        domHtml: '<html><body><section aria-busy="false">Feed loaded: 3 posts</section></body></html>',
        apiState: { loading: false, posts: ['p1', 'p2', 'p3'] },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/feed.png',
        durationMs: 210,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 8. Correct HTTP error recovery (NO BUG)
  scenarios.push({
    id: 'correct-http-error-recovery',
    name: 'HTTP 500 clears spinner and displays retry banner cleanly',
    category: 'http-failure',
    groundTruth: 'no-bug',
    explore: exploreOf([
      {
        id: 'load-feed-safe',
        pageUrl: 'http://bench.local/feed-safe',
        selector: '#load-feed',
        label: 'Load feed safe',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isFail = perturbation.kind === 'fail';
      const timeline: RequestEvent[] = [
        {
          index: 0,
          method: 'GET',
          url: 'http://bench.local/api/feed',
          sentAt: 100,
          deliveredAt: 200,
          status: isFail ? (perturbation.mode === '500' ? 500 : 0) : 200,
          ...(isFail ? { failedMode: perturbation.mode } : {}),
          stepIndex: 1,
          completed: true,
        },
      ];
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: isFail ? 'Failed to load feed. Retry' : 'Feed loaded',
        domHtml: isFail
          ? '<html><body><section aria-busy="false"><div role="alert">Failed to load feed. Retry</div></section></body></html>'
          : '<html><body><section aria-busy="false">Feed loaded</section></body></html>',
        apiState: { loading: false, error: isFail },
        consoleErrors: isFail ? ['Failed to load resource: the server responded with a status of 500'] : [],
        browserErrors: isFail
          ? [{ kind: 'network-error', message: 'Failed to load resource: 500', statusCode: 500 }]
          : [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/feed-safe.png',
        durationMs: 200,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 9. Malformed JSON with unhandled exception (BUG)
  scenarios.push({
    id: 'malformed-json-unhandled-exception',
    name: 'Malformed JSON triggers unhandled SyntaxError rejection',
    category: 'http-failure',
    groundTruth: 'bug',
    expectedFindingType: 'console-error',
    explore: exploreOf([
      {
        id: 'load-profile',
        pageUrl: 'http://bench.local/profile',
        selector: '#load-profile',
        label: 'Load profile',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isFail = perturbation.kind === 'fail';
      const isMalformed = isFail && perturbation.mode === 'malformed';
      const timeline: RequestEvent[] = [
        {
          index: 0,
          method: 'GET',
          url: 'http://bench.local/api/profile',
          sentAt: 100,
          deliveredAt: 180,
          status: isFail ? (perturbation.mode === '500' ? 500 : perturbation.mode === 'malformed' ? 200 : 0) : 200,
          ...(isFail ? { failedMode: perturbation.mode } : {}),
          stepIndex: 1,
          completed: true,
        },
      ];
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: isFail ? 'Profile unavailable' : 'Profile: Alice',
        domHtml: `<html><body><p>${isFail ? 'Profile unavailable' : 'Profile: Alice'}</p></body></html>`,
        apiState: { loaded: !isFail },
        consoleErrors: isMalformed ? ['SyntaxError: Unexpected token < in JSON at position 0'] : [],
        browserErrors: isMalformed
          ? [{ kind: 'unhandled-rejection', message: 'SyntaxError: Unexpected token < in JSON at position 0' }]
          : [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/profile.png',
        durationMs: 190,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 10. Correctly handled and logged errors (NO BUG)
  scenarios.push({
    id: 'correctly-handled-logged-errors',
    name: 'Handled error logs via console.error without unhandled exception',
    category: 'http-failure',
    groundTruth: 'no-bug',
    explore: exploreOf([
      {
        id: 'load-metrics',
        pageUrl: 'http://bench.local/metrics',
        selector: '#load-metrics',
        label: 'Load metrics',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isFail = perturbation.kind === 'fail';
      const timeline: RequestEvent[] = [
        {
          index: 0,
          method: 'GET',
          url: 'http://bench.local/api/metrics',
          sentAt: 100,
          deliveredAt: 180,
          status: isFail ? (perturbation.mode === '500' ? 500 : 0) : 200,
          ...(isFail ? { failedMode: perturbation.mode } : {}),
          stepIndex: 1,
          completed: true,
        },
      ];
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: isFail ? 'Metrics temporarily unavailable' : 'Metrics OK',
        domHtml: `<html><body><p>${isFail ? 'Metrics temporarily unavailable' : 'Metrics OK'}</p></body></html>`,
        apiState: { ok: !isFail },
        consoleErrors: isFail ? ['[MetricsClient] handled fetch failure, showing fallback'] : [],
        browserErrors: isFail
          ? [{ kind: 'console-error', message: '[MetricsClient] handled fetch failure, showing fallback' }]
          : [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/metrics.png',
        durationMs: 185,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 11. Duplicate persisted checkout operation (BUG)
  scenarios.push({
    id: 'duplicate-persisted-checkout',
    name: 'Double-clicking Pay persists two identical orders in isolated backend',
    category: 'duplicate-mutation',
    groundTruth: 'bug',
    expectedFindingType: 'double-submit',
    explore: exploreOf([
      {
        id: 'checkout-pay',
        pageUrl: 'http://bench.local/checkout',
        selector: '#pay',
        label: 'Pay',
        kind: 'submit',
        async: true,
        overlapping: true,
        httpMethod: 'POST',
        mutationSemantics: 'idempotent',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isDup = perturbation.kind === 'duplicate';
      const isFail = perturbation.kind === 'fail';
      const timeline: RequestEvent[] = isDup
        ? [
            { index: 0, method: 'POST', url: 'http://bench.local/api/checkout', sentAt: 100, deliveredAt: 220, status: 201, stepIndex: 1, completed: true },
            { index: 1, method: 'POST', url: 'http://bench.local/api/checkout', sentAt: 130, deliveredAt: 250, status: 201, stepIndex: 1, completed: true },
          ]
        : [
            {
              index: 0,
              method: 'POST',
              url: 'http://bench.local/api/checkout',
              sentAt: 100,
              deliveredAt: 220,
              status: isFail ? (perturbation.mode === '500' ? 500 : 0) : 201,
              ...(isFail ? { failedMode: perturbation.mode } : {}),
              stepIndex: 1,
              completed: true,
            },
          ];
      const orders = isDup
        ? [{ id: 'o1', sku: 'BOOK-1', amount: 49 }, { id: 'o2', sku: 'BOOK-1', amount: 49 }]
        : isFail
          ? []
          : [{ id: 'o1', sku: 'BOOK-1', amount: 49 }];
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: isFail ? 'Checkout failed. Retry.' : `Confirmed ${orders.length} order(s)`,
        domHtml: isFail
          ? '<html><body><div role="alert">Checkout failed. Retry.</div></body></html>'
          : `<html><body><p>Confirmed ${orders.length} order(s)</p></body></html>`,
        apiState: { orders },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/checkout.png',
        durationMs: 260,
        execution: validExec(perturbation, timeline, 'isolated'),
      });
    },
  });

  // 12. Correct backend idempotency (NO BUG)
  scenarios.push({
    id: 'correct-backend-idempotency',
    name: 'Idempotency key rejects duplicate POST with 409 and preserves single order',
    category: 'duplicate-mutation',
    groundTruth: 'no-bug',
    explore: exploreOf([
      {
        id: 'checkout-idempotent',
        pageUrl: 'http://bench.local/checkout-safe',
        selector: '#pay',
        label: 'Pay safe',
        kind: 'submit',
        async: true,
        overlapping: true,
        httpMethod: 'POST',
        mutationSemantics: 'idempotent',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isDup = perturbation.kind === 'duplicate';
      const isFail = perturbation.kind === 'fail';
      const timeline: RequestEvent[] = isDup
        ? [
            { index: 0, method: 'POST', url: 'http://bench.local/api/checkout', sentAt: 100, deliveredAt: 220, status: 201, stepIndex: 1, completed: true },
            { index: 1, method: 'POST', url: 'http://bench.local/api/checkout', sentAt: 130, deliveredAt: 240, status: 409, stepIndex: 1, completed: true },
          ]
        : [
            {
              index: 0,
              method: 'POST',
              url: 'http://bench.local/api/checkout',
              sentAt: 100,
              deliveredAt: 220,
              status: isFail ? (perturbation.mode === '500' ? 500 : 0) : 201,
              ...(isFail ? { failedMode: perturbation.mode } : {}),
              stepIndex: 1,
              completed: true,
            },
          ];
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: isFail ? 'Checkout failed. Retry.' : 'Confirmed 1 order(s)',
        domHtml: isFail
          ? '<html><body><div role="alert">Checkout failed. Retry.</div></body></html>'
          : '<html><body><p>Confirmed 1 order(s)</p></body></html>',
        apiState: { orders: isFail ? [] : [{ id: 'o1', sku: 'BOOK-1', amount: 49 }] },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/checkout-safe.png',
        durationMs: 250,
        execution: validExec(perturbation, timeline, 'isolated'),
      });
    },
  });

  // 13. Intentionally repeatable mutation (NO BUG)
  scenarios.push({
    id: 'intentionally-repeatable-mutation',
    name: 'Add-to-cart button marked repeatable intentionally adds multiple items',
    category: 'duplicate-mutation',
    groundTruth: 'no-bug',
    explore: exploreOf([
      {
        id: 'add-cart-item',
        pageUrl: 'http://bench.local/cart',
        selector: '#add-one',
        label: 'Add one item',
        kind: 'click',
        async: true,
        httpMethod: 'POST',
        repeatable: true,
        mutationSemantics: 'repeatable',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isDup = perturbation.kind === 'duplicate';
      const isFail = perturbation.kind === 'fail';
      const timeline: RequestEvent[] = isDup
        ? [
            { index: 0, method: 'POST', url: 'http://bench.local/api/cart/add', sentAt: 100, deliveredAt: 180, status: 201, stepIndex: 1, completed: true },
            { index: 1, method: 'POST', url: 'http://bench.local/api/cart/add', sentAt: 130, deliveredAt: 210, status: 201, stepIndex: 1, completed: true },
          ]
        : [
            {
              index: 0,
              method: 'POST',
              url: 'http://bench.local/api/cart/add',
              sentAt: 100,
              deliveredAt: 180,
              status: isFail ? (perturbation.mode === '500' ? 500 : 0) : 201,
              ...(isFail ? { failedMode: perturbation.mode } : {}),
              stepIndex: 1,
              completed: true,
            },
          ];
      const items = isDup
        ? [{ sku: 'MUG', qty: 1 }, { sku: 'MUG', qty: 1 }]
        : isFail
          ? []
          : [{ sku: 'MUG', qty: 1 }];
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: isFail ? 'Failed to add item' : `Cart items: ${items.length}`,
        domHtml: `<html><body><p>${isFail ? 'Failed to add item' : `Cart items: ${items.length}`}</p></body></html>`,
        apiState: { cartItems: items },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/cart.png',
        durationMs: 220,
        execution: validExec(perturbation, timeline, 'isolated'),
      });
    },
  });

  // 14. Hung request without recovery (BUG)
  scenarios.push({
    id: 'hung-request-without-recovery',
    name: 'Hung request blocks Cancel, Back, and navigation links past timeout',
    category: 'hung-request',
    groundTruth: 'bug',
    expectedFindingType: 'hung-request',
    includeStretch: true,
    explore: exploreOf([
      {
        id: 'slow-export',
        pageUrl: 'http://bench.local/export',
        selector: '#export-btn',
        label: 'Export report',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isHang = perturbation.kind === 'hang';
      const isFail = perturbation.kind === 'fail';
      const timeline: RequestEvent[] = [
        {
          index: 0,
          method: 'GET',
          url: 'http://bench.local/api/export',
          sentAt: 100,
          deliveredAt: isHang ? 5200 : 220,
          status: isHang ? 0 : isFail ? (perturbation.mode === '500' ? 500 : 0) : 200,
          ...(isFail ? { failedMode: perturbation.mode } : {}),
          stepIndex: 1,
          completed: !isHang,
        },
      ];
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: isHang ? 'Exporting...' : isFail ? 'Export error. Retry.' : 'Export ready',
        domHtml: isHang
          ? '<html><body><div aria-busy="true" class="spinner">Exporting...</div></body></html>'
          : `<html><body><p>${isFail ? 'Export error. Retry.' : 'Export ready'}</p></body></html>`,
        apiState: { ready: !isHang && !isFail },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/export.png',
        durationMs: isHang ? 5200 : 220,
        ...(isHang
          ? {
              hangProbe: {
                cancelResponded: false,
                backResponded: false,
                linkResponded: false,
                elapsedMs: 5200,
              },
            }
          : {}),
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 15. Hung request with cancellation (NO BUG)
  scenarios.push({
    id: 'hung-request-with-cancellation',
    name: 'Hung request allows user to Cancel cleanly within 100ms',
    category: 'hung-request',
    groundTruth: 'no-bug',
    includeStretch: true,
    explore: exploreOf([
      {
        id: 'cancellable-export',
        pageUrl: 'http://bench.local/export-safe',
        selector: '#export-btn',
        label: 'Export safe',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isHang = perturbation.kind === 'hang';
      const isFail = perturbation.kind === 'fail';
      const timeline: RequestEvent[] = [
        {
          index: 0,
          method: 'GET',
          url: 'http://bench.local/api/export',
          sentAt: 100,
          deliveredAt: 220,
          status: isHang ? 0 : isFail ? (perturbation.mode === '500' ? 500 : 0) : 200,
          ...(isFail ? { failedMode: perturbation.mode } : {}),
          stepIndex: 1,
          completed: !isHang,
        },
      ];
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: isHang ? 'Export cancelled' : isFail ? 'Export error' : 'Export ready',
        domHtml: `<html><body><p>${isHang ? 'Export cancelled' : isFail ? 'Export error' : 'Export ready'}</p></body></html>`,
        apiState: { ready: !isHang && !isFail },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/export-safe.png',
        durationMs: 220,
        ...(isHang
          ? {
              hangProbe: {
                cancelResponded: true,
                backResponded: true,
                linkResponded: true,
                elapsedMs: 90,
              },
            }
          : {}),
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 16. Navigation race with stale side effect (BUG)
  scenarios.push({
    id: 'navigation-race-stale-side-effect',
    name: 'Delayed response injects stale toast on destination page after navigate-away',
    category: 'navigation-race',
    groundTruth: 'bug',
    expectedFindingType: 'navigate-away',
    includeStretch: true,
    explore: exploreOf([
      {
        id: 'load-inbox',
        pageUrl: 'http://bench.local/inbox',
        selector: '#load-inbox',
        label: 'Load inbox',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
      {
        id: 'nav-settings',
        pageUrl: 'http://bench.local/inbox',
        selector: "a[href='/settings']",
        label: 'Settings',
        kind: 'link',
        async: false,
        targetUrl: 'http://bench.local/settings',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isFail = perturbation.kind === 'fail';
      const timeline: RequestEvent[] = [
        {
          index: 0,
          method: 'GET',
          url: 'http://bench.local/api/inbox',
          sentAt: 100,
          deliveredAt: 250,
          status: isFail ? (perturbation.mode === '500' ? 500 : 0) : 200,
          ...(isFail ? { failedMode: perturbation.mode } : {}),
          stepIndex: 1,
          completed: true,
        },
      ];
      if (perturbation.kind === 'hang') {
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Cancelled',
          domHtml: '<html><body><p>Cancelled</p></body></html>',
          apiState: {},
          consoleErrors: [],
          requestTimeline: [
            {
              index: 0,
              method: 'GET',
              url: 'http://bench.local/api/inbox',
              sentAt: 100,
              deliveredAt: 250,
              status: 0,
              stepIndex: 1,
              completed: false,
            },
          ],
          screenshotPath: 'runs/bench/inbox.png',
          durationMs: 200,
          hangProbe: { cancelResponded: true, backResponded: true, linkResponded: true, elapsedMs: 80 },
          execution: validExec(perturbation, timeline),
        });
      }
      const isNavJourney = journey.template === 'click-then-navigate';
      if (perturbation.kind === 'navigate-away') {
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: 'http://bench.local/settings',
          visibleText: 'Settings Page. Stale toast: 5 inbox messages loaded',
          domHtml: '<html><body><h1>Settings</h1><div class="toast">5 inbox messages loaded</div></body></html>',
          apiState: { page: 'settings', staleToast: true },
          consoleErrors: [],
          requestTimeline: timeline,
          screenshotPath: 'runs/bench/nav.png',
          durationMs: 350,
          execution: validExec(perturbation, timeline),
        });
      }
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: isNavJourney ? 'http://bench.local/settings' : journey.pageUrl,
        visibleText: isNavJourney ? 'Settings Page.' : isFail ? 'Inbox error' : 'Inbox loaded',
        domHtml: isNavJourney
          ? '<html><body><h1>Settings</h1></body></html>'
          : `<html><body><h1>${isFail ? 'Inbox error' : 'Inbox'}</h1></body></html>`,
        apiState: isNavJourney ? { page: 'settings', staleToast: false } : { page: 'inbox' },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/inbox.png',
        durationMs: 250,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 17. Correct navigation cleanup (NO BUG)
  scenarios.push({
    id: 'correct-navigation-cleanup',
    name: 'AbortController cancels in-flight request on unmount leaving destination clean',
    category: 'navigation-race',
    groundTruth: 'no-bug',
    includeStretch: true,
    explore: exploreOf([
      {
        id: 'load-inbox-safe',
        pageUrl: 'http://bench.local/inbox-safe',
        selector: '#load-inbox',
        label: 'Load inbox safe',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
      {
        id: 'nav-settings-safe',
        pageUrl: 'http://bench.local/inbox-safe',
        selector: "a[href='/settings']",
        label: 'Settings',
        kind: 'link',
        async: false,
        targetUrl: 'http://bench.local/settings',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isFail = perturbation.kind === 'fail';
      const timeline: RequestEvent[] = [
        {
          index: 0,
          method: 'GET',
          url: 'http://bench.local/api/inbox',
          sentAt: 100,
          deliveredAt: 250,
          status: isFail ? (perturbation.mode === '500' ? 500 : 0) : 200,
          ...(isFail ? { failedMode: perturbation.mode } : {}),
          stepIndex: 1,
          completed: true,
        },
      ];
      if (perturbation.kind === 'hang') {
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Cancelled',
          domHtml: '<html><body><p>Cancelled</p></body></html>',
          apiState: {},
          consoleErrors: [],
          requestTimeline: [
            {
              index: 0,
              method: 'GET',
              url: 'http://bench.local/api/inbox',
              sentAt: 100,
              deliveredAt: 250,
              status: 0,
              stepIndex: 1,
              completed: false,
            },
          ],
          screenshotPath: 'runs/bench/inbox-safe.png',
          durationMs: 200,
          hangProbe: { cancelResponded: true, backResponded: true, linkResponded: true, elapsedMs: 80 },
          execution: validExec(perturbation, timeline),
        });
      }
      const isDest = journey.template === 'click-then-navigate' || perturbation.kind === 'navigate-away';
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: isDest ? 'http://bench.local/settings' : journey.pageUrl,
        visibleText: isDest ? 'Settings Page.' : isFail ? 'Inbox error' : 'Inbox loaded',
        domHtml: isDest
          ? '<html><body><h1>Settings</h1></body></html>'
          : `<html><body><h1>${isFail ? 'Inbox error' : 'Inbox'}</h1></body></html>`,
        apiState: isDest ? { page: 'settings' } : { page: 'inbox' },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/inbox-safe.png',
        durationMs: 250,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 18. Benign dynamic timestamps (NO BUG)
  scenarios.push({
    id: 'benign-dynamic-timestamps',
    name: 'Varying footer timestamps and request UUIDs produce zero false positives',
    category: 'noise-and-semantic',
    groundTruth: 'no-bug',
    explore: exploreOf([
      {
        id: 'noisy-search',
        pageUrl: 'http://bench.local/noisy',
        selector: '#search',
        label: 'Noisy search',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['a', 'ab'],
      },
    ]),
    createExecutor: () => {
      let tick = 0;
      return (journey, perturbation) => {
        tick += 1;
        const sec = String(10 + (tick % 45)).padStart(2, '0');
        const uuid = `550e8400-e29b-41d4-a716-${String(tick).padStart(12, '0')}`;
        const isFail = perturbation.kind === 'fail';
        const baseTl: RequestEvent[] = [
          {
            index: 0,
            method: 'GET',
            url: 'http://bench.local/api/s?q=a',
            sentAt: 100,
            deliveredAt: 200,
            status: isFail && perturbation.requestIndex === 0 ? (perturbation.mode === '500' ? 500 : 0) : 200,
            ...(isFail && perturbation.requestIndex === 0 ? { failedMode: perturbation.mode } : {}),
            stepIndex: 1,
            completed: true,
          },
          {
            index: 1,
            method: 'GET',
            url: 'http://bench.local/api/s?q=ab',
            sentAt: 120,
            deliveredAt: 260,
            status: isFail && perturbation.requestIndex === 1 ? (perturbation.mode === '500' ? 500 : 0) : 200,
            ...(isFail && perturbation.requestIndex === 1 ? { failedMode: perturbation.mode } : {}),
            stepIndex: 2,
            completed: true,
          },
        ];
        const { timeline } = makeReorderedTimeline(baseTl, perturbation);
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: `Results for ab Updated 12:00:${sec} PM`,
          domHtml: `<html><body><main data-filter="ab">Results for ab</main><footer id="ts" data-req="${uuid}">Updated 12:00:${sec} PM</footer></body></html>`,
          apiState: { term: 'ab', meta: { ts: `2026-12-07T12:00:${sec}.000Z`, reqId: uuid } },
          consoleErrors: [],
          requestTimeline: timeline,
          screenshotPath: 'runs/bench/noisy.png',
          durationMs: 260,
          execution: validExec(perturbation, timeline),
        });
      };
    },
  });

  // 19. Incorrect customer identifier (BUG)
  scenarios.push({
    id: 'incorrect-customer-identifier',
    name: 'Race displays wrong customer UUID in profile view',
    category: 'noise-and-semantic',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    inputOutputBindings: [apiFieldBinding('customer-uuid-binding', 'customerId')],
    explore: exploreOf([
      {
        id: 'customer-switch',
        pageUrl: 'http://bench.local/customers',
        selector: '#customer',
        label: 'Switch customer',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: [
          '11111111-1111-4111-8111-111111111111',
          '22222222-2222-4222-8222-222222222222',
        ],
      },
    ]),
    createExecutor: () =>
      createSelectionStateMachineExecutor({
        pageUrl: 'http://bench.local/customers',
        endpoint: '/api/customer',
        values: [
          '11111111-1111-4111-8111-111111111111',
          '22222222-2222-4222-8222-222222222222',
        ],
        domAttr: 'data-selected',
        apiKey: 'customerId',
        renderLabel: (v) => `Customer ${v}`,
        lastResponseWins: true,
      }),
  });

  // 20. Incorrect selected appointment date (BUG)
  scenarios.push({
    id: 'incorrect-selected-appointment-date',
    name: 'Race reverts selected appointment date to earlier selection',
    category: 'noise-and-semantic',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    inputOutputBindings: [apiFieldBinding('appt-date-binding', 'appointmentDate')],
    explore: exploreOf([
      {
        id: 'appt-date',
        pageUrl: 'http://bench.local/booking',
        selector: '#appt-date',
        label: 'Appointment date',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['2026-12-10', '2026-12-18'],
      },
    ]),
    createExecutor: () =>
      createSelectionStateMachineExecutor({
        pageUrl: 'http://bench.local/booking',
        endpoint: '/api/slots',
        values: ['2026-12-10', '2026-12-18'],
        domAttr: 'data-date',
        apiKey: 'appointmentDate',
        renderLabel: (v) => `Appointment on ${v}`,
        lastResponseWins: true,
      }),
  });

  // 21. Unapplied perturbation (INCONCLUSIVE)
  scenarios.push({
    id: 'unapplied-perturbation',
    name: 'Executor reports perturbationApplied=false -> INCONCLUSIVE',
    category: 'execution-validity',
    groundTruth: 'inconclusive',
    explore: exploreOf([
      {
        id: 'unapplied-search',
        pageUrl: 'http://bench.local/unapplied',
        selector: '#search',
        label: 'Unapplied',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['re', 'react'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const timeline: RequestEvent[] = [
        { index: 0, method: 'GET', url: 'http://bench.local/api/s?q=re', sentAt: 100, deliveredAt: 200, status: 200, stepIndex: 1, completed: true },
        { index: 1, method: 'GET', url: 'http://bench.local/api/s?q=react', sentAt: 120, deliveredAt: 260, status: 200, stepIndex: 2, completed: true },
      ];
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: 'Results for react',
        domHtml: '<html><body><p>Results for react</p></body></html>',
        apiState: { q: 'react' },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/unapplied.png',
        durationMs: 260,
        execution: {
          status: 'ok',
          replayCompleted: true,
          perturbationApplied: false,
          observedOrder: [0, 1],
          failureReason: 'Network route interceptor missed target request',
          isolationStatus: 'isolated',
        },
      });
    },
  });

  // 22. Ambiguous request matching (INCONCLUSIVE)
  scenarios.push({
    id: 'ambiguous-request-matching',
    name: 'Undifferentiated repeated endpoints trigger INCONCLUSIVE',
    category: 'execution-validity',
    groundTruth: 'inconclusive',
    explore: exploreOf([
      {
        id: 'ambig-search',
        pageUrl: 'http://bench.local/ambig',
        selector: '#search',
        label: 'Ambiguous',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['x', 'xy'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const baseTl: RequestEvent[] = [
        { index: 0, method: 'GET', url: 'http://bench.local/api/poll', sentAt: 100, deliveredAt: 250, status: 200, completed: true },
        { index: 1, method: 'GET', url: 'http://bench.local/api/poll', sentAt: 120, deliveredAt: 270, status: 200, completed: true },
      ];
      const { timeline } = makeReorderedTimeline(baseTl, perturbation);
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: 'Polled',
        domHtml: '<html><body><p>Polled</p></body></html>',
        apiState: { polled: true },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/ambig.png',
        durationMs: 270,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 23. Infrastructure crash (INCONCLUSIVE)
  scenarios.push({
    id: 'infrastructure-crash',
    name: 'Browser process crash classified INCONCLUSIVE (never CONFIRMED)',
    category: 'execution-validity',
    groundTruth: 'inconclusive',
    explore: exploreOf([
      {
        id: 'infra-click',
        pageUrl: 'http://bench.local/infra',
        selector: '#go',
        label: 'Go',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const timeline: RequestEvent[] = [
        { index: 0, method: 'GET', url: 'http://bench.local/api/go', sentAt: 100, deliveredAt: 200, status: 200, stepIndex: 1, completed: true },
      ];
      if (perturbation.kind === 'none') {
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'OK',
          domHtml: '<html><body><p>OK</p></body></html>',
          apiState: { ok: true },
          consoleErrors: [],
          requestTimeline: timeline,
          screenshotPath: 'runs/bench/infra.png',
          durationMs: 200,
          execution: validExec(perturbation, timeline),
        });
      }
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: '',
        domHtml: '<html><body></body></html>',
        apiState: {},
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/infra.png',
        durationMs: 50,
        execution: {
          status: 'infrastructure-crash',
          replayCompleted: false,
          perturbationApplied: false,
          failureReason: 'Target closed: Chromium process OOM killed',
        },
      });
    },
  });

  // --- P2 Challenging Multi-Request & Adversarial Scenarios (24..34) ---

  // 24. 10 overlapping requests with 1 conflicting late pair (8, 9) where background finishes EARLIER!
  scenarios.push({
    id: 'ten-overlapping-one-conflict',
    name: '10 overlapping requests with 8 early background widgets and 1 late conflicting search pair (8,9)',
    category: 'multi-request-exploration',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    inputOutputBindings: [apiFieldBinding('ten-req-filter', 'activeFilter')],
    explore: exploreOf([
      {
        id: 'ten-search',
        pageUrl: 'http://bench.local/ten',
        selector: '#search',
        label: 'Ten-req search',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['al', 'alpha'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const baseTl: RequestEvent[] = [
        ...Array.from({ length: 8 }, (_, idx) => ({
          index: idx,
          method: 'GET',
          url: `http://bench.local/api/widget-${idx}`,
          sentAt: 50 + idx * 5,
          deliveredAt: 200 + idx * 10,
          status: 200,
          stepIndex: 0,
          completed: true,
        })),
        { index: 8, method: 'GET', url: 'http://bench.local/api/search?q=al', sentAt: 95, deliveredAt: 340, status: 200, stepIndex: 1, completed: true },
        { index: 9, method: 'GET', url: 'http://bench.local/api/search?q=alpha', sentAt: 110, deliveredAt: 380, status: 200, stepIndex: 2, completed: true },
      ];
      if (perturbation.kind === 'fail') {
        const failTl = baseTl.map((ev) =>
          ev.index === perturbation.requestIndex ? { ...ev, status: perturbation.mode === '500' ? 500 : 0, failedMode: perturbation.mode } : ev,
        );
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Error banner',
          domHtml: '<html><body><div role="alert">Error banner</div></body></html>',
          apiState: { error: true },
          consoleErrors: [],
          requestTimeline: failTl,
          screenshotPath: 'runs/bench/ten.png',
          durationMs: 380,
          execution: validExec(perturbation, failTl),
        });
      }
      const { timeline, deliveryOrder } = makeReorderedTimeline(baseTl, perturbation);
      const stale = deliveryOrder.indexOf(8) > deliveryOrder.indexOf(9);
      const activeFilter = stale ? 'al' : 'alpha';
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: `Results for ${activeFilter}`,
        domHtml: `<html><body><section data-filter="${activeFilter}">Results for ${activeFilter}</section></body></html>`,
        apiState: { activeFilter },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/ten.png',
        durationMs: 400,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 25. 20 overlapping requests with background traffic (scalability & bounded pair scoring test)
  scenarios.push({
    id: 'twenty-requests-background-traffic',
    name: '20 overlapping requests with 18 background widgets and 1 conflicting pair (18,19)',
    category: 'multi-request-exploration',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    inputOutputBindings: [apiFieldBinding('twenty-req-filter', 'activeFilter')],
    explore: exploreOf([
      {
        id: 'twenty-search',
        pageUrl: 'http://bench.local/twenty',
        selector: '#search',
        label: 'Twenty-req search',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['be', 'beta'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const baseTl: RequestEvent[] = [
        ...Array.from({ length: 18 }, (_, idx) => ({
          index: idx,
          method: 'GET',
          url: `http://bench.local/api/bg-${idx}`,
          sentAt: 10 + idx * 4,
          deliveredAt: 180 + idx * 6,
          status: 200,
          stepIndex: 0,
          completed: true,
        })),
        { index: 18, method: 'GET', url: 'http://bench.local/api/search?q=be', sentAt: 90, deliveredAt: 340, status: 200, stepIndex: 1, completed: true },
        { index: 19, method: 'GET', url: 'http://bench.local/api/search?q=beta', sentAt: 105, deliveredAt: 380, status: 200, stepIndex: 2, completed: true },
      ];
      if (perturbation.kind === 'fail') {
        const failTl = baseTl.map((ev) =>
          ev.index === perturbation.requestIndex ? { ...ev, status: perturbation.mode === '500' ? 500 : 0, failedMode: perturbation.mode } : ev,
        );
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Error banner',
          domHtml: '<html><body><div role="alert">Error banner</div></body></html>',
          apiState: { error: true },
          consoleErrors: [],
          requestTimeline: failTl,
          screenshotPath: 'runs/bench/twenty.png',
          durationMs: 380,
          execution: validExec(perturbation, failTl),
        });
      }
      const { timeline, deliveryOrder } = makeReorderedTimeline(baseTl, perturbation);
      const stale = deliveryOrder.indexOf(18) > deliveryOrder.indexOf(19);
      const activeFilter = stale ? 'be' : 'beta';
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: `Results for ${activeFilter}`,
        domHtml: `<html><body><section data-filter="${activeFilter}">Results for ${activeFilter}</section></body></html>`,
        apiState: { activeFilter },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/twenty.png',
        durationMs: 400,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 26. Multiple independent races on the same journey
  const multiRaceInvariant: ApplicationInvariant<ComparisonResult> = {
    id: 'multi-race-consistency',
    description: 'Both search and price panels must reflect latest state',
    check: ({ perturbed }) => {
      if (perturbed.apiState['search'] === 'stale') {
        return { invariantId: 'multi-race-search', description: 'Stale search panel', findingType: 'race-reorder' };
      }
      if (perturbed.apiState['price'] === 'stale') {
        return { invariantId: 'multi-race-price', description: 'Stale price panel', findingType: 'race-reorder' };
      }
      return null;
    },
  };
  scenarios.push({
    id: 'multiple-independent-races',
    name: 'Two independent races on the same page (search pair 0,1 and price pair 2,3)',
    category: 'multi-request-exploration',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    expectedBugCount: 2,
    invariants: [multiRaceInvariant],
    explore: exploreOf([
      {
        id: 'multi-race-in',
        pageUrl: 'http://bench.local/multi-race',
        selector: '#q',
        label: 'Multi race',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['a', 'ab'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const baseTl: RequestEvent[] = [
        { index: 0, method: 'GET', url: 'http://bench.local/api/search?q=a', sentAt: 100, deliveredAt: 250, status: 200, stepIndex: 1, completed: true },
        { index: 1, method: 'GET', url: 'http://bench.local/api/search?q=ab', sentAt: 120, deliveredAt: 280, status: 200, stepIndex: 2, completed: true },
        { index: 2, method: 'GET', url: 'http://bench.local/api/price?q=a', sentAt: 105, deliveredAt: 260, status: 200, stepIndex: 1, completed: true },
        { index: 3, method: 'GET', url: 'http://bench.local/api/price?q=ab', sentAt: 125, deliveredAt: 290, status: 200, stepIndex: 2, completed: true },
      ];
      if (perturbation.kind === 'fail') {
        const failTl = baseTl.map((ev) =>
          ev.index === perturbation.requestIndex ? { ...ev, status: perturbation.mode === '500' ? 500 : 0, failedMode: perturbation.mode } : ev,
        );
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Error',
          domHtml: '<html><body><div role="alert">Error</div></body></html>',
          apiState: { error: true },
          consoleErrors: [],
          requestTimeline: failTl,
          screenshotPath: 'runs/bench/mr.png',
          durationMs: 280,
          execution: validExec(perturbation, failTl),
        });
      }
      const { timeline, deliveryOrder } = makeReorderedTimeline(baseTl, perturbation);
      const searchStale = deliveryOrder.indexOf(0) > deliveryOrder.indexOf(1);
      const priceStale = deliveryOrder.indexOf(2) > deliveryOrder.indexOf(3);
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: `Search=${searchStale ? 'stale' : 'fresh'} Price=${priceStale ? 'stale' : 'fresh'}`,
        domHtml: `<html><body><p>Search=${searchStale ? 'stale' : 'fresh'} Price=${priceStale ? 'stale' : 'fresh'}</p></body></html>`,
        apiState: { search: searchStale ? 'stale' : 'fresh', price: priceStale ? 'stale' : 'fresh' },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/mr.png',
        durationMs: 300,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 27. Failure requiring MULTIPLE simultaneous response inversions (pos(1)<pos(0) AND pos(3)<pos(2))
  const multiInvInvariant: ApplicationInvariant<ComparisonResult> = {
    id: 'dual-inversion-corruption',
    description: 'State must never enter dual-stale corrupted state',
    check: ({ perturbed }) =>
      perturbed.apiState['corrupted'] === true
        ? { invariantId: 'dual-inversion-corruption', description: 'Dual inversion corrupted state', findingType: 'race-reorder' }
        : null,
  };
  scenarios.push({
    id: 'multi-inversion-race',
    name: 'Bug triggers only when BOTH (0,1) AND (2,3) are simultaneously inverted',
    category: 'multi-request-exploration',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    invariants: [multiInvInvariant],
    explore: exploreOf([
      {
        id: 'dual-inv-in',
        pageUrl: 'http://bench.local/dual-inv',
        selector: '#q',
        label: 'Dual inversion',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['a', 'ab'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const baseTl: RequestEvent[] = [
        { index: 0, method: 'GET', url: 'http://bench.local/api/k?v=1', sentAt: 100, deliveredAt: 250, status: 200, stepIndex: 1, completed: true },
        { index: 1, method: 'GET', url: 'http://bench.local/api/k?v=2', sentAt: 110, deliveredAt: 270, status: 200, stepIndex: 2, completed: true },
        { index: 2, method: 'GET', url: 'http://bench.local/api/m?v=1', sentAt: 115, deliveredAt: 290, status: 200, stepIndex: 1, completed: true },
        { index: 3, method: 'GET', url: 'http://bench.local/api/m?v=2', sentAt: 120, deliveredAt: 310, status: 200, stepIndex: 2, completed: true },
      ];
      if (perturbation.kind === 'fail') {
        const failTl = baseTl.map((ev) =>
          ev.index === perturbation.requestIndex ? { ...ev, status: perturbation.mode === '500' ? 500 : 0, failedMode: perturbation.mode } : ev,
        );
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Error',
          domHtml: '<html><body><div role="alert">Error</div></body></html>',
          apiState: { error: true },
          consoleErrors: [],
          requestTimeline: failTl,
          screenshotPath: 'runs/bench/dual.png',
          durationMs: 300,
          execution: validExec(perturbation, failTl),
        });
      }
      const { timeline, deliveryOrder } = makeReorderedTimeline(baseTl, perturbation);
      const inv1 = deliveryOrder.indexOf(1) < deliveryOrder.indexOf(0);
      const inv2 = deliveryOrder.indexOf(3) < deliveryOrder.indexOf(2);
      const corrupted = inv1 && inv2;
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: corrupted ? 'Corrupted state' : inv1 ? 'Minor notice' : 'Clean state',
        domHtml: `<html><body><p>${corrupted ? 'Corrupted state' : inv1 ? 'Minor notice' : 'Clean state'}</p></body></html>`,
        apiState: { corrupted, minorNotice: inv1 && !corrupted },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/dual.png',
        durationMs: 310,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 28. Harmless divergence preceding a meaningful divergence (tests adaptive feedback!)
  scenarios.push({
    id: 'harmless-then-meaningful-divergence',
    name: 'Inverting (0,1) causes harmless divergence; (0,1)+(2,3) triggers real invariant bug',
    category: 'multi-request-exploration',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    invariants: [multiInvInvariant],
    explore: exploreOf([
      {
        id: 'harmless-then-real',
        pageUrl: 'http://bench.local/harmless-real',
        selector: '#q',
        label: 'Harmless then real',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['x', 'xy'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const baseTl: RequestEvent[] = [
        { index: 0, method: 'GET', url: 'http://bench.local/api/s?q=x', sentAt: 100, deliveredAt: 260, status: 200, stepIndex: 1, completed: true },
        { index: 1, method: 'GET', url: 'http://bench.local/api/s?q=xy', sentAt: 110, deliveredAt: 280, status: 200, stepIndex: 2, completed: true },
        { index: 2, method: 'GET', url: 'http://bench.local/api/aux1', sentAt: 115, deliveredAt: 300, status: 200, stepIndex: 0, completed: true },
        { index: 3, method: 'GET', url: 'http://bench.local/api/aux2', sentAt: 120, deliveredAt: 320, status: 200, stepIndex: 0, completed: true },
      ];
      if (perturbation.kind === 'fail') {
        const failTl = baseTl.map((ev) =>
          ev.index === perturbation.requestIndex ? { ...ev, status: perturbation.mode === '500' ? 500 : 0, failedMode: perturbation.mode } : ev,
        );
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Error',
          domHtml: '<html><body><div role="alert">Error</div></body></html>',
          apiState: { error: true },
          consoleErrors: [],
          requestTimeline: failTl,
          screenshotPath: 'runs/bench/hr.png',
          durationMs: 300,
          execution: validExec(perturbation, failTl),
        });
      }
      const { timeline, deliveryOrder } = makeReorderedTimeline(baseTl, perturbation);
      const inv01 = deliveryOrder.indexOf(1) < deliveryOrder.indexOf(0);
      const inv23 = deliveryOrder.indexOf(3) < deliveryOrder.indexOf(2);
      const corrupted = inv01 && inv23;
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: corrupted ? 'Corrupted!' : inv01 ? 'Reordered badge' : 'Normal',
        domHtml: `<html><body><p>${corrupted ? 'Corrupted!' : inv01 ? 'Reordered badge' : 'Normal'}</p></body></html>`,
        apiState: { corrupted, badge: inv01 },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/hr.png',
        durationMs: 320,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 29. Misleading risk signals (honest adversarial case where high-risk pair is safe and low-risk pair races!)
  const misleadingInvariant: ApplicationInvariant<ComparisonResult> = {
    id: 'layout-theme-order-invariant',
    description: 'Layout must not be corrupted by theme arriving late',
    check: ({ perturbed }) =>
      perturbed.apiState['layoutBroken'] === true
        ? { invariantId: 'layout-theme-order-invariant', description: 'Theme/layout race broke layout', findingType: 'race-reorder' }
        : null,
  };
  scenarios.push({
    id: 'misleading-risk-signals',
    name: 'High-risk same-endpoint pair (4,5) is safe; low-risk unrelated pair (0,1) actually races',
    category: 'multi-request-exploration',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    invariants: [misleadingInvariant],
    explore: exploreOf([
      {
        id: 'misleading-in',
        pageUrl: 'http://bench.local/misleading',
        selector: '#q',
        label: 'Misleading signals',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['a', 'ab'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const baseTl: RequestEvent[] = [
        { index: 0, method: 'GET', url: 'http://bench.local/api/theme', sentAt: 50, deliveredAt: 220, status: 200, stepIndex: 0, completed: true },
        { index: 1, method: 'GET', url: 'http://bench.local/api/layout', sentAt: 60, deliveredAt: 240, status: 200, stepIndex: 0, completed: true },
        { index: 2, method: 'GET', url: 'http://bench.local/api/safe-search?q=a', sentAt: 100, deliveredAt: 300, status: 200, stepIndex: 1, completed: true },
        { index: 3, method: 'GET', url: 'http://bench.local/api/safe-search?q=ab', sentAt: 110, deliveredAt: 320, status: 200, stepIndex: 2, completed: true },
        { index: 4, method: 'POST', url: 'http://bench.local/api/safe-save', sentAt: 115, deliveredAt: 340, status: 200, stepIndex: 1, completed: true },
        { index: 5, method: 'POST', url: 'http://bench.local/api/safe-save', sentAt: 120, deliveredAt: 360, status: 200, stepIndex: 2, completed: true },
      ];
      if (perturbation.kind === 'fail') {
        const failTl = baseTl.map((ev) =>
          ev.index === perturbation.requestIndex ? { ...ev, status: perturbation.mode === '500' ? 500 : 0, failedMode: perturbation.mode } : ev,
        );
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Error',
          domHtml: '<html><body><div role="alert">Error</div></body></html>',
          apiState: { error: true },
          consoleErrors: [],
          requestTimeline: failTl,
          screenshotPath: 'runs/bench/mislead.png',
          durationMs: 360,
          execution: validExec(perturbation, failTl),
        });
      }
      const { timeline, deliveryOrder } = makeReorderedTimeline(baseTl, perturbation);
      // ONLY pair (0, 1) races — the high-risk pairs (2,3) and (4,5) are completely safe!
      const layoutBroken = deliveryOrder.indexOf(1) < deliveryOrder.indexOf(0);
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: layoutBroken ? 'Broken layout' : 'Clean layout',
        domHtml: `<html><body><p>${layoutBroken ? 'Broken layout' : 'Clean layout'}</p></body></html>`,
        apiState: { layoutBroken },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/mislead.png',
        durationMs: 360,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 30. Legitimate retry causing additional requests on HTTP failure (NO BUG)
  scenarios.push({
    id: 'legitimate-retry-additional-requests',
    name: 'HTTP 500 triggers legitimate retry request and recovers cleanly',
    category: 'http-failure',
    groundTruth: 'no-bug',
    explore: exploreOf([
      {
        id: 'retry-load',
        pageUrl: 'http://bench.local/retry',
        selector: '#load',
        label: 'Load with retry',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const isFail = perturbation.kind === 'fail';
      const timeline: RequestEvent[] = isFail
        ? [
            {
              index: 0,
              method: 'GET',
              url: 'http://bench.local/api/items',
              sentAt: 100,
              deliveredAt: 180,
              status: perturbation.mode === '500' ? 500 : 0,
              failedMode: perturbation.mode,
              stepIndex: 1,
              completed: true,
            },
            // Legitimate automatic retry succeeds!
            {
              index: 1,
              method: 'GET',
              url: 'http://bench.local/api/items',
              sentAt: 200,
              deliveredAt: 310,
              status: 200,
              stepIndex: 1,
              completed: true,
            },
          ]
        : [
            {
              index: 0,
              method: 'GET',
              url: 'http://bench.local/api/items',
              sentAt: 100,
              deliveredAt: 180,
              status: 200,
              stepIndex: 1,
              completed: true,
            },
          ];
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: 'Items loaded: 3',
        domHtml: '<html><body><section aria-busy="false">Items loaded: 3</section></body></html>',
        apiState: { items: [1, 2, 3] },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/retry.png',
        durationMs: 320,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 31. Multiple correct response orderings (NO BUG)
  scenarios.push({
    id: 'multiple-correct-orderings',
    name: '3 overlapping independent requests where every delivery order is valid',
    category: 'multi-request-exploration',
    groundTruth: 'no-bug',
    explore: exploreOf([
      {
        id: 'commutative-in',
        pageUrl: 'http://bench.local/commutative',
        selector: '#q',
        label: 'Commutative load',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['a', 'ab'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const baseTl: RequestEvent[] = [
        { index: 0, method: 'GET', url: 'http://bench.local/api/p1', sentAt: 100, deliveredAt: 250, status: 200, stepIndex: 1, completed: true },
        { index: 1, method: 'GET', url: 'http://bench.local/api/p2', sentAt: 110, deliveredAt: 270, status: 200, stepIndex: 2, completed: true },
        { index: 2, method: 'GET', url: 'http://bench.local/api/p3', sentAt: 120, deliveredAt: 290, status: 200, stepIndex: 0, completed: true },
      ];
      if (perturbation.kind === 'fail') {
        const failTl = baseTl.map((ev) =>
          ev.index === perturbation.requestIndex ? { ...ev, status: perturbation.mode === '500' ? 500 : 0, failedMode: perturbation.mode } : ev,
        );
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Error',
          domHtml: '<html><body><div role="alert">Error</div></body></html>',
          apiState: { error: true },
          consoleErrors: [],
          requestTimeline: failTl,
          screenshotPath: 'runs/bench/comm.png',
          durationMs: 290,
          execution: validExec(perturbation, failTl),
        });
      }
      const { timeline } = makeReorderedTimeline(baseTl, perturbation);
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: 'All panels consistent',
        domHtml: '<html><body><p>All panels consistent</p></body></html>',
        apiState: { p1: true, p2: true, p3: true },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/comm.png',
        durationMs: 290,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 32. Dependency-constrained multi-request race (0 -> 2, 1 -> 3, race on overlapping pair 2,3)
  scenarios.push({
    id: 'dependency-constrained-multi-race',
    name: 'DAG chains 0->2 and 1->3 with overlapping race between dependent leaves (2,3)',
    category: 'multi-request-exploration',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    inputOutputBindings: [apiFieldBinding('dag-leaf-binding', 'activeLeaf')],
    explore: exploreOf([
      {
        id: 'dag-in',
        pageUrl: 'http://bench.local/dag-race',
        selector: '#q',
        label: 'DAG race',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['first', 'second'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      // 0: [100,150] -> 2: [160,320]; 1: [110,170] -> 3: [180,350]. Leaves 2 & 3 overlap!
      const baseTl: RequestEvent[] = [
        { index: 0, method: 'GET', url: 'http://bench.local/api/tok?v=1', sentAt: 100, deliveredAt: 150, status: 200, stepIndex: 1, completed: true },
        { index: 1, method: 'GET', url: 'http://bench.local/api/tok?v=2', sentAt: 110, deliveredAt: 170, status: 200, stepIndex: 2, completed: true },
        { index: 2, method: 'GET', url: 'http://bench.local/api/data?v=first', sentAt: 160, deliveredAt: 320, status: 200, stepIndex: 1, completed: true },
        { index: 3, method: 'GET', url: 'http://bench.local/api/data?v=second', sentAt: 180, deliveredAt: 350, status: 200, stepIndex: 2, completed: true },
      ];
      if (perturbation.kind === 'fail') {
        const failTl = baseTl.map((ev) =>
          ev.index === perturbation.requestIndex ? { ...ev, status: perturbation.mode === '500' ? 500 : 0, failedMode: perturbation.mode } : ev,
        );
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Error',
          domHtml: '<html><body><div role="alert">Error</div></body></html>',
          apiState: { error: true },
          consoleErrors: [],
          requestTimeline: failTl,
          screenshotPath: 'runs/bench/dag.png',
          durationMs: 350,
          execution: validExec(perturbation, failTl),
        });
      }
      const { timeline, deliveryOrder } = makeReorderedTimeline(baseTl, perturbation);
      const stale = deliveryOrder.indexOf(2) > deliveryOrder.indexOf(3);
      const activeLeaf = stale ? 'first' : 'second';
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: `Leaf ${activeLeaf}`,
        domHtml: `<html><body><p>${activeLeaf}</p></body></html>`,
        apiState: { activeLeaf },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/dag.png',
        durationMs: 350,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  // 33. Intermittent failure (flaky 2/3 -> must be dropped as flaky, 0 confirmed FP)
  scenarios.push({
    id: 'intermittent-failure',
    name: 'Intermittent flaky failure (2/3) is dropped and never reported as CONFIRMED',
    category: 'http-failure',
    groundTruth: 'no-bug',
    explore: exploreOf([
      {
        id: 'intermittent-btn',
        pageUrl: 'http://bench.local/intermittent',
        selector: '#run',
        label: 'Intermittent',
        kind: 'click',
        async: true,
        httpMethod: 'GET',
      },
    ]),
    createExecutor: () => {
      let failCalls = 0;
      return (journey, perturbation) => {
        const isFail = perturbation.kind === 'fail';
        const timeline: RequestEvent[] = [
          {
            index: 0,
            method: 'GET',
            url: 'http://bench.local/api/intermittent',
            sentAt: 100,
            deliveredAt: 200,
            status: isFail ? (perturbation.mode === '500' ? 500 : 0) : 200,
            ...(isFail ? { failedMode: perturbation.mode } : {}),
            stepIndex: 1,
            completed: true,
          },
        ];
        if (isFail && perturbation.mode === '500') {
          failCalls += 1;
          // Fails on discovery (1) and confirmation 1-2 (2, 3), passes on confirmation 3 (4) -> 2/3 flaky!
          if (failCalls <= 3) {
            return Promise.resolve({
              journeyId: journey.id,
              perturbation,
              finalUrl: journey.pageUrl,
              visibleText: 'Loading...',
              domHtml: '<html><body><div class="spinner" aria-busy="true">Loading...</div></body></html>',
              apiState: { loading: true },
              consoleErrors: [],
              requestTimeline: timeline,
              screenshotPath: 'runs/bench/interm.png',
              durationMs: 200,
              execution: validExec(perturbation, timeline),
            });
          }
        }
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: isFail ? 'Recovered cleanly' : 'Loaded',
          domHtml: `<html><body><p>${isFail ? 'Recovered cleanly' : 'Loaded'}</p></body></html>`,
          apiState: { loading: false },
          consoleErrors: [],
          requestTimeline: timeline,
          screenshotPath: 'runs/bench/interm.png',
          durationMs: 200,
          execution: validExec(perturbation, timeline),
        });
      };
    },
  });

  // 34. Multi-request background noise race (6 overlapping requests)
  scenarios.push({
    id: 'multi-request-background-noise-race',
    name: '6 overlapping requests where only pair (4,5) on same endpoint races',
    category: 'multi-request-exploration',
    groundTruth: 'bug',
    expectedFindingType: 'race-reorder',
    inputOutputBindings: [apiFieldBinding('six-req-filter', 'activeFilter')],
    explore: exploreOf([
      {
        id: 'multi-search',
        pageUrl: 'http://bench.local/dashboard',
        selector: '#dash-search',
        label: 'Dashboard search',
        kind: 'input',
        async: true,
        overlapping: true,
        httpMethod: 'GET',
        sampleValues: ['al', 'alpha'],
      },
    ]),
    createExecutor: () => (journey, perturbation) => {
      const baseTl: RequestEvent[] = [
        { index: 0, method: 'GET', url: 'http://bench.local/api/ads', sentAt: 50, deliveredAt: 210, status: 200, stepIndex: 0, completed: true },
        { index: 1, method: 'GET', url: 'http://bench.local/api/weather', sentAt: 60, deliveredAt: 220, status: 200, stepIndex: 0, completed: true },
        { index: 2, method: 'GET', url: 'http://bench.local/api/announcements', sentAt: 70, deliveredAt: 230, status: 200, stepIndex: 0, completed: true },
        { index: 3, method: 'GET', url: 'http://bench.local/api/feature-flags', sentAt: 80, deliveredAt: 240, status: 200, stepIndex: 0, completed: true },
        { index: 4, method: 'GET', url: 'http://bench.local/api/dash-search?q=al', sentAt: 100, deliveredAt: 320, status: 200, stepIndex: 1, completed: true },
        { index: 5, method: 'GET', url: 'http://bench.local/api/dash-search?q=alpha', sentAt: 120, deliveredAt: 360, status: 200, stepIndex: 2, completed: true },
      ];
      if (perturbation.kind === 'fail') {
        const failTl = baseTl.map((ev) =>
          ev.index === perturbation.requestIndex ? { ...ev, status: perturbation.mode === '500' ? 500 : 0, failedMode: perturbation.mode } : ev,
        );
        return Promise.resolve({
          journeyId: journey.id,
          perturbation,
          finalUrl: journey.pageUrl,
          visibleText: 'Dashboard error. Retry.',
          domHtml: '<html><body><div role="alert">Dashboard error. Retry.</div></body></html>',
          apiState: { error: true },
          consoleErrors: [],
          requestTimeline: failTl,
          screenshotPath: 'runs/bench/dash.png',
          durationMs: 360,
          execution: validExec(perturbation, failTl),
        });
      }
      const { timeline, deliveryOrder } = makeReorderedTimeline(baseTl, perturbation);
      const stale = deliveryOrder.indexOf(4) > deliveryOrder.indexOf(5);
      const activeFilter = stale ? 'al' : 'alpha';
      return Promise.resolve({
        journeyId: journey.id,
        perturbation,
        finalUrl: journey.pageUrl,
        visibleText: `Dashboard results for ${activeFilter}`,
        domHtml: `<html><body><section id="dash" data-filter="${activeFilter}">Dashboard results for ${activeFilter}</section></body></html>`,
        apiState: { activeFilter },
        consoleErrors: [],
        requestTimeline: timeline,
        screenshotPath: 'runs/bench/dash.png',
        durationMs: 460,
        execution: validExec(perturbation, timeline),
      });
    },
  });

  return scenarios;
}
