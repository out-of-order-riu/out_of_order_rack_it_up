import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExploreResult, InputOutputBinding, Journey } from '../src/contracts.js';
import { close, launch } from '../src/engine/browser.js';
import { createRunner } from '../src/engine/runner.js';
import { registerExecutorConformanceSuite } from '../src/testing/executorConformance.js';
import { startDemoServer, type DemoServer } from './fixtures/demoServer.js';

let browser: Browser;
let buggyServer: DemoServer;
let fixedServer: DemoServer;
let outDir: string;

const searchResultBinding: InputOutputBinding = {
  id: 'demo-shop-results-binding',
  description: 'Latest search query must match settled #results text',
  appliesTo: (j) => j.template === 'rapid-reinput',
  extractRenderedValue: (run) => {
    const match = /result-for-([a-zA-Z0-9_-]+)/.exec(run.visibleText);
    return match?.[1];
  },
};

beforeAll(async () => {
  browser = await launch();
  buggyServer = await startDemoServer({ fixed: false });
  fixedServer = await startDemoServer({ fixed: true });
  outDir = await mkdtemp(join(tmpdir(), 'ooo-conformance-real-'));
}, 60_000);

afterAll(async () => {
  await close(browser);
  await buggyServer.close();
  await fixedServer.close();
}, 30_000);

const makeExplore = (origin: string): ExploreResult => ({
  baseUrl: origin,
  exploredAt: '2026-12-08T00:00:00.000Z',
  actions: [
    {
      id: 'act-search',
      pageUrl: `${origin}/shop`,
      selector: '#search',
      label: 'Search products',
      kind: 'input',
      async: true,
      overlapping: true,
      httpMethod: 'GET',
      requestUrlPattern: '/api/search',
      sampleValues: ['re', 'react'],
    },
    {
      id: 'act-pay',
      pageUrl: `${origin}/checkout`,
      selector: '#pay-btn',
      label: 'Pay now',
      kind: 'click',
      async: true,
      httpMethod: 'POST',
      requestUrlPattern: '/api/orders',
      mutationSemantics: 'idempotent',
    },
  ],
});

const makeSearchJourney = (origin: string): Journey => ({
  id: 'conf-real-search',
  name: 'Rapid re-input on Search products',
  pageUrl: `${origin}/shop`,
  template: 'rapid-reinput',
  priority: 1,
  steps: [
    { action: 'goto', url: `${origin}/shop` },
    { action: 'input', selector: '#search', value: 're', actionId: 'act-search', httpMethod: 'GET' },
    {
      action: 'input',
      selector: '#search',
      value: 'react',
      delayMs: 40,
      actionId: 'act-search',
      httpMethod: 'GET',
    },
  ],
});

const makeOrdersJourney = (origin: string): Journey => ({
  id: 'conf-real-orders',
  name: 'Load orders history',
  pageUrl: `${origin}/orders`,
  template: 'failure',
  priority: 1,
  steps: [
    { action: 'goto', url: `${origin}/orders` },
    { action: 'click', selector: '#load-orders', actionId: 'act-orders', httpMethod: 'GET' },
  ],
});

const makePayJourney = (origin: string): Journey => ({
  id: 'conf-real-pay',
  name: 'Repeat click on Pay now',
  pageUrl: `${origin}/checkout`,
  template: 'repeat-click',
  priority: 1,
  steps: [
    { action: 'goto', url: `${origin}/checkout` },
    {
      action: 'click',
      selector: '#pay-btn',
      actionId: 'act-pay',
      httpMethod: 'POST',
      mutationSemantics: 'idempotent',
    },
  ],
});

describe('Real-browser executor conformance (Phase 5)', () => {
  // Lazy proxies so the suite registers synchronously while using runtime server ports.
  const lazyBuggyExplore: ExploreResult = {
    get baseUrl() {
      return buggyServer.url;
    },
    exploredAt: '2026-12-08T00:00:00.000Z',
    get actions() {
      return makeExplore(buggyServer.url).actions;
    },
  };

  const lazyFixedExplore: ExploreResult = {
    get baseUrl() {
      return fixedServer.url;
    },
    exploredAt: '2026-12-08T00:00:00.000Z',
    get actions() {
      return makeExplore(fixedServer.url).actions;
    },
  };

  const lazyReorderJourney: Journey = {
    id: 'conf-real-search',
    name: 'Rapid re-input on Search products',
    get pageUrl() {
      return `${buggyServer.url}/shop`;
    },
    template: 'rapid-reinput',
    priority: 1,
    get steps() {
      return makeSearchJourney(buggyServer.url).steps;
    },
  };

  const lazySingleJourney: Journey = {
    id: 'conf-real-orders',
    name: 'Load orders history',
    get pageUrl() {
      return `${buggyServer.url}/orders`;
    },
    template: 'failure',
    priority: 1,
    get steps() {
      return makeOrdersJourney(buggyServer.url).steps;
    },
  };

  const lazyMutationJourney: Journey = {
    id: 'conf-real-pay',
    name: 'Repeat click on Pay now',
    get pageUrl() {
      return `${buggyServer.url}/checkout`;
    },
    template: 'repeat-click',
    priority: 1,
    get steps() {
      return makePayJourney(buggyServer.url).steps;
    },
  };

  registerExecutorConformanceSuite('PlaywrightRunner', {
    executorKind: 'real-browser',
    createExecutor: () =>
      createRunner({
        browser,
        origin: buggyServer.url,
        outDir,
        stallMs: 800,
        timeoutObserveMs: 500,
        allowMutations: true,
        resetUrl: `${buggyServer.url}/__reset`,
        apiProbes: ['/api/orders'],
      }),
    createNegativeControlExecutor: () =>
      createRunner({
        browser,
        origin: fixedServer.url,
        outDir,
        stallMs: 800,
        timeoutObserveMs: 500,
        allowMutations: true,
        resetUrl: `${fixedServer.url}/__reset`,
        apiProbes: ['/api/orders'],
      }),
    explore: lazyBuggyExplore,
    negativeControlExplore: lazyFixedExplore,
    reorderJourney: lazyReorderJourney,
    singleRequestJourney: lazySingleJourney,
    mutationJourney: lazyMutationJourney,
    expectedPositiveFindingType: 'double-submit',
    inputOutputBindings: [searchResultBinding],
    supportsCancellation: true,
    verifyScreenshotFiles: true,
  });

  it('independently observes fixture-side resets, duplicate telemetry (buggy vs fixed), identity mismatches, and screenshots', async () => {
    const resetsBefore = buggyServer.resetCount;
    const buggyRunner = createRunner({
      browser,
      origin: buggyServer.url,
      outDir,
      stallMs: 800,
      allowMutations: true,
      resetUrl: `${buggyServer.url}/__reset`,
      apiProbes: ['/api/orders'],
    });
    const fixedRunner = createRunner({
      browser,
      origin: fixedServer.url,
      outDir,
      stallMs: 800,
      allowMutations: true,
      resetUrl: `${fixedServer.url}/__reset`,
      apiProbes: ['/api/orders'],
    });

    // 1. Buggy duplicate: 2 clicks attempted, not suppressed, 2 orders created, screenshot exists
    const dupBuggy = await buggyRunner(makePayJourney(buggyServer.url), {
      kind: 'duplicate',
      stepIndex: 1,
      delayMs: 30,
    });
    expect(dupBuggy.execution?.resetVerified).toBe(true);
    expect(buggyServer.resetCount).toBeGreaterThan(resetsBefore);
    expect(dupBuggy.execution?.duplicateInteraction).toEqual({
      stepIndex: 1,
      attemptsExecuted: 2,
      suppressedByClientUi: false,
    });
    expect(existsSync(dupBuggy.screenshotPath)).toBe(true);

    // 2. Fixed duplicate: client UI prevents duplicate POST (either disabling button before 2nd click
    // or ignoring 2nd click in handler), resulting in exactly 1 POST and 1 order.
    const dupFixed = await fixedRunner(makePayJourney(fixedServer.url), {
      kind: 'duplicate',
      stepIndex: 1,
      delayMs: 30,
    });
    expect(dupFixed.execution?.duplicateInteraction?.stepIndex).toBe(1);
    expect([1, 2]).toContain(dupFixed.execution?.duplicateInteraction?.attemptsExecuted);
    if (dupFixed.execution?.duplicateInteraction?.attemptsExecuted === 1) {
      expect(dupFixed.execution.duplicateInteraction.suppressedByClientUi).toBe(true);
    }
    expect(dupFixed.requestTimeline.filter((e) => e.method === 'POST')).toHaveLength(1);
    expect(dupFixed.apiState['/api/orders']).toEqual({
      orders: [{ id: 1, item: 'Blue Widget', total: 19 }],
    });

    // 3. Composite requestIdentityKey mismatch is honestly reported as not applied
    const mismatchedFault = await buggyRunner(makeOrdersJourney(buggyServer.url), {
      kind: 'fail',
      requestIndex: 0,
      mode: '500',
      requestIdentityKey: 'GET|/api/does-not-exist|step:1#0',
    });
    expect(mismatchedFault.execution?.perturbationApplied).toBe(false);
    expect(mismatchedFault.execution?.missingRequests).toContain(
      'GET|/api/does-not-exist|step:1#0',
    );
  }, 60_000);
});
