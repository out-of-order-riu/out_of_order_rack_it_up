import { describe, expect, it } from 'vitest';
import type { RunResult } from '../src/contracts.js';
import { classify, compareRun, detectUiStuck } from '../src/detect/compare.js';
import { buildNoiseMask } from '../src/detect/noiseMask.js';

function makeRun(overrides: Partial<RunResult>): RunResult {
  return {
    journeyId: 'j-oracle',
    perturbation: { kind: 'none' },
    finalUrl: 'http://localhost:3000/orders',
    visibleText: 'Orders: #1001',
    domHtml: '<html><body><section aria-busy="false"><ul><li>#1001</li></ul></section></body></html>',
    apiState: { orders: ['#1001'], orderCount: 1 },
    consoleErrors: [],
    requestTimeline: [],
    screenshotPath: 'runs/screenshots/o.png',
    durationMs: 120,
    ...overrides,
  };
}

describe('State oracle (compareRun, detectUiStuck, classify)', () => {
  it('detects race-reorder when visibleText and DOM change on reorder perturbation', () => {
    const base = makeRun({
      visibleText: 'Showing results for "react"',
      domHtml: '<html><body><ul id="res"><li>React Handbook</li></ul></body></html>',
      apiState: { query: 'react' },
    });
    const pert = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
      visibleText: 'Showing results for "re"',
      domHtml: '<html><body><ul id="res"><li>Red Mug</li></ul></body></html>',
      apiState: { query: 're' },
    });

    const idempotentJourney = {
      id: 'j-oracle',
      name: 'Checkout',
      pageUrl: 'http://localhost:3000/orders',
      template: 'repeat-click' as const,
      priority: 95,
      steps: [
        { action: 'goto' as const, url: 'http://localhost:3000/orders' },
        { action: 'click' as const, selector: '#pay', httpMethod: 'POST' as const, mutationSemantics: 'idempotent' as const },
      ],
    };

    const mask = buildNoiseMask([base, base]);
    const comp = compareRun(base, pert, mask);
    const result = classify(comp, pert.perturbation, {
      journey: idempotentJourney,
      baselineRef: base,
      perturbed: pert,
    });

    expect(result?.type).toBe('race-reorder');
    expect(result?.evidence.diff.some((d) => d.field === 'visibleText')).toBe(true);
  });

  it('detects double-submit with dataDuplicated when isolated backend shows duplicate orders after 2 POSTs', () => {
    const base = makeRun({
      apiState: { orders: [{ id: 1, item: 'Book', amount: 49 }], orderCount: 1 },
      visibleText: 'Total orders: 1',
      requestTimeline: [
        { index: 0, method: 'POST', url: '/api/checkout', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
      ],
      execution: { status: 'ok', replayCompleted: true, perturbationApplied: false, isolationStatus: 'isolated' },
    });
    const pert = makeRun({
      perturbation: { kind: 'duplicate', stepIndex: 1, delayMs: 30 },
      apiState: {
        orders: [
          { id: 1, item: 'Book', amount: 49 },
          { id: 2, item: 'Book', amount: 49 },
        ],
        orderCount: 2,
      },
      visibleText: 'Total orders: 2',
      requestTimeline: [
        { index: 0, method: 'POST', url: '/api/checkout', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
        { index: 1, method: 'POST', url: '/api/checkout', sentAt: 130, deliveredAt: 240, status: 201, completed: true },
      ],
      execution: { status: 'ok', replayCompleted: true, perturbationApplied: true, isolationStatus: 'isolated' },
    });

    const idempotentJourney = {
      id: 'j-oracle',
      name: 'Checkout',
      pageUrl: 'http://localhost:3000/orders',
      template: 'repeat-click' as const,
      priority: 95,
      steps: [
        { action: 'goto' as const, url: 'http://localhost:3000/orders' },
        { action: 'click' as const, selector: '#pay', httpMethod: 'POST' as const, mutationSemantics: 'idempotent' as const },
      ],
    };

    const mask = buildNoiseMask([base, base]);
    const comp = compareRun(base, pert, mask);
    const result = classify(comp, pert.perturbation, {
      journey: idempotentJourney,
      baselineRef: base,
      perturbed: pert,
    });

    expect(result?.verdict).toBe('CONFIRMED');
    expect(result?.type).toBe('double-submit');
    expect(result?.evidence.dataDuplicated).toBe(true);
    expect(result?.evidence.duplicateSideEffectsConfirmed).toBe(true);
  });

  it('ignores expected error banners on fail perturbations (zero false positives)', () => {
    const base = makeRun({});
    const recovered = makeRun({
      perturbation: { kind: 'fail', requestIndex: 0, mode: '500' },
      visibleText: 'Could not load orders. Please retry.',
      domHtml:
        '<html><body><section aria-busy="false"><div role="alert">Could not load orders. Please retry.</div></section></body></html>',
      apiState: { orders: [], orderCount: 0 },
      consoleErrors: [],
    });

    const mask = buildNoiseMask([base, base]);
    const comp = compareRun(base, recovered, mask);
    const result = classify(comp, recovered.perturbation);

    expect(comp.uiStuck.stuck).toBe(false);
    expect(result).toBeNull();
  });

  it('flags unhandled-failure on fail perturbation when spinner remains visible or body is blank', () => {
    const base = makeRun({});
    const stuck = makeRun({
      perturbation: { kind: 'fail', requestIndex: 0, mode: '500' },
      visibleText: 'Loading...',
      domHtml:
        '<html><body><section aria-busy="true"><div class="spinner">Loading...</div></section></body></html>',
      consoleErrors: ['UnhandledPromiseRejection: 500'],
    });

    const mask = buildNoiseMask([base, base]);
    const comp = compareRun(base, stuck, mask);
    const result = classify(comp, stuck.perturbation);

    expect(result?.type).toBe('unhandled-failure');
    expect(result?.evidence.uiStuck).toBe(true);

    // Blank body check
    const blankCheck = detectUiStuck('<html><body></body></html>', '   ', base.domHtml, base.visibleText);
    expect(blankCheck.stuck).toBe(true);
    expect(blankCheck.reasons).toContain('blank-body');

    // Hidden spinner must NOT trigger uiStuck
    const hiddenSpinner = detectUiStuck(
      '<html><body><div class="spinner" style="display: none">Loading</div><p>Done</p></body></html>',
      'Done',
      base.domHtml,
      base.visibleText,
    );
    expect(hiddenSpinner.stuck).toBe(false);
  });

  it('recognizes a visible loading status without treating ordinary status messages as loaders', () => {
    const loadingStatus = detectUiStuck(
      '<html><body><p id="spinner" role="status">Loading order history…</p></body></html>',
      'Loading order history…',
      '<html><body><p id="spinner" role="status" hidden>Loading order history…</p></body></html>',
      'Order history',
    );
    expect(loadingStatus.stuck).toBe(true);
    expect(loadingStatus.reasons).toContain('visible-loading-indicator');

    const explicitlyBusyStatus = detectUiStuck(
      '<html><body><p role="status" aria-busy="true">Updating</p></body></html>',
      'Updating',
      '<html><body><p role="status" aria-busy="false">Ready</p></body></html>',
      'Ready',
    );
    expect(explicitlyBusyStatus.stuck).toBe(true);

    const ordinaryStatus = detectUiStuck(
      '<html><body><p role="status">Order history loaded</p></body></html>',
      'Order history loaded',
      '<html><body><p role="status">Order history loaded</p></body></html>',
      'Order history loaded',
    );
    expect(ordinaryStatus.stuck).toBe(false);
  });

  it('does not count a hidden loading status as a visible indicator', () => {
    const result = detectUiStuck(
      '<html><body><p id="spinner" role="status" hidden>Loading order history…</p></body></html>',
      'Could not load orders',
      '<html><body><p id="spinner" role="status" hidden>Loading order history…</p></body></html>',
      'Order history',
    );
    expect(result.stuck).toBe(false);
    expect(result.reasons).not.toContain('visible-loading-indicator');
  });

  it('flags console-error only for console errors absent from baselines', () => {
    const base = makeRun({ consoleErrors: ['Baseline warning'] });
    const sameErr = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
      consoleErrors: ['Baseline warning'],
    });
    const newErr = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
      consoleErrors: ['Baseline warning', 'TypeError: Cannot read properties of undefined'],
    });

    const mask = buildNoiseMask([base, base]);
    expect(classify(compareRun(base, sameErr, mask), sameErr.perturbation)).toBeNull();

    const classified = classify(compareRun(base, newErr, mask), newErr.perturbation);
    expect(classified?.type).toBe('console-error');
    expect(classified?.evidence.consoleOnly).toBe(true);
  });

  it('detects stretch findings: hung-request (High) and navigate-away (Medium)', () => {
    const base = makeRun({
      finalUrl: 'http://localhost:3000/home',
      visibleText: 'Welcome Home',
      domHtml: '<html><body><h1>Welcome Home</h1></body></html>',
      apiState: { page: 'home' },
    });

    const hung = makeRun({
      perturbation: { kind: 'hang', requestIndex: 0, probeTimeoutMs: 5000 },
      hangProbe: {
        cancelResponded: false,
        backResponded: false,
        linkResponded: false,
        elapsedMs: 5200,
      },
    });
    const mask = buildNoiseMask([base, base]);
    const hungRes = classify(compareRun(base, hung, mask), hung.perturbation);
    expect(hungRes?.type).toBe('hung-request');
    expect(hungRes?.severity).toBe('High');

    const navLeak = makeRun({
      perturbation: {
        kind: 'navigate-away',
        requestIndex: 0,
        navigateToUrl: 'http://localhost:3000/home',
      },
      finalUrl: 'http://localhost:3000/home',
      visibleText: 'Welcome Home. Toast: Loaded 2 orders',
      domHtml: '<html><body><h1>Welcome Home</h1><div class="toast">Loaded 2 orders</div></body></html>',
      apiState: { page: 'home', staleOrdersInjected: true },
    });
    const navRes = classify(compareRun(base, navLeak, mask), navLeak.perturbation);
    expect(navRes?.type).toBe('navigate-away');
    expect(navRes?.severity).toBe('Medium');
    expect(navRes?.evidence.wrongPageEffect).toBe(true);
  });
});
