import { describe, expect, it } from 'vitest';
import type { ApplicationInvariant, Journey, RunResult } from '../src/contracts.js';
import { classify, compareRun, detectUiStuck, type ComparisonResult } from '../src/detect/compare.js';
import { runDetectionEngine } from '../src/detect/engine.js';
import { buildNoiseMask, maskDomHtml, maskJsonValue, maskVisibleText } from '../src/detect/noiseMask.js';

function makeRun(overrides: Partial<RunResult>): RunResult {
  return {
    journeyId: 'j-hard',
    perturbation: { kind: 'none' },
    finalUrl: 'http://localhost:3000/app',
    visibleText: 'Customer 550e8400-e29b-41d4-a716-446655440000 Appointment 2026-12-15 Price $49.00',
    domHtml:
      '<html><body><main><span id="customer-id">550e8400-e29b-41d4-a716-446655440000</span><span id="appointment-date">2026-12-15</span><span id="price">$49.00</span></main><footer id="meta">Updated 12:00:01 PM</footer></body></html>',
    apiState: {
      customerId: '550e8400-e29b-41d4-a716-446655440000',
      appointmentDate: '2026-12-15',
      price: 49,
      meta: { timestamp: '2026-12-07T12:00:01.000Z', requestId: '11111111-1111-4111-8111-111111111111' },
    },
    consoleErrors: [],
    requestTimeline: [
      { index: 0, method: 'GET', url: 'http://localhost:3000/api/data', sentAt: 100, deliveredAt: 200, status: 200, completed: true },
    ],
    screenshotPath: 'runs/screenshots/s.png',
    durationMs: 120,
    execution: {
      status: 'ok',
      replayCompleted: true,
      perturbationApplied: false,
      isolationStatus: 'isolated',
    },
    ...overrides,
  };
}

describe('P0 #2: Context-sensitive noise masking negative-control tests', () => {
  const b1 = makeRun({
    visibleText:
      'Customer 550e8400-e29b-41d4-a716-446655440000 Appointment 2026-12-15 Price $49.00 Updated 12:00:01 PM',
    domHtml:
      '<html><body><main><span id="customer-id">550e8400-e29b-41d4-a716-446655440000</span><span id="appointment-date">2026-12-15</span><span id="price">$49.00</span></main><footer id="meta">Updated 12:00:01 PM</footer></body></html>',
    apiState: {
      customerId: '550e8400-e29b-41d4-a716-446655440000',
      appointmentDate: '2026-12-15',
      price: 49,
      meta: { timestamp: '2026-12-07T12:00:01.000Z', requestId: '11111111-1111-4111-8111-111111111111' },
    },
  });

  const b2 = makeRun({
    visibleText:
      'Customer 550e8400-e29b-41d4-a716-446655440000 Appointment 2026-12-15 Price $49.00 Updated 12:00:09 PM',
    domHtml:
      '<html><body><main><span id="customer-id">550e8400-e29b-41d4-a716-446655440000</span><span id="appointment-date">2026-12-15</span><span id="price">$49.00</span></main><footer id="meta">Updated 12:00:09 PM</footer></body></html>',
    apiState: {
      customerId: '550e8400-e29b-41d4-a716-446655440000',
      appointmentDate: '2026-12-15',
      price: 49,
      meta: { timestamp: '2026-12-07T12:00:09.000Z', requestId: '22222222-2222-4222-8222-222222222222' },
    },
  });

  it('ignores naturally varying timestamps at established volatile locations', () => {
    const mask = buildNoiseMask([b1, b2]);
    expect(maskVisibleText(b1.visibleText, mask)).toBe(maskVisibleText(b2.visibleText, mask));
    expect(maskDomHtml(b1.domHtml, mask)).toBe(maskDomHtml(b2.domHtml, mask));
    expect(maskJsonValue(b1.apiState, mask)).toEqual(maskJsonValue(b2.apiState, mask));
    expect(mask.unstableProtectedFields).toHaveLength(0);
  });

  it('detects wrong customer UUID (never masks stable semantic UUID)', () => {
    const mask = buildNoiseMask([b1, b2]);
    const wrongUuid = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
      visibleText:
        'Customer 99999999-9999-4999-8999-999999999999 Appointment 2026-12-15 Price $49.00 Updated 12:00:15 PM',
      domHtml:
        '<html><body><main><span id="customer-id">99999999-9999-4999-8999-999999999999</span><span id="appointment-date">2026-12-15</span><span id="price">$49.00</span></main><footer id="meta">Updated 12:00:15 PM</footer></body></html>',
      apiState: {
        customerId: '99999999-9999-4999-8999-999999999999',
        appointmentDate: '2026-12-15',
        price: 49,
        meta: { timestamp: '2026-12-07T12:00:15.000Z', requestId: '33333333-3333-4333-8333-333333333333' },
      },
    });

    const comp = compareRun(b1, wrongUuid, mask);
    expect(comp.visibleTextChanged).toBe(true);
    expect(comp.domChanged).toBe(true);
    expect(comp.apiChanged).toBe(true);
    expect(comp.maskedPerturbedText).toContain('99999999-9999-4999-8999-999999999999');
  });

  it('detects incorrect appointment date (never masks stable semantic date)', () => {
    const mask = buildNoiseMask([b1, b2]);
    const wrongDate = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
      visibleText:
        'Customer 550e8400-e29b-41d4-a716-446655440000 Appointment 2026-12-22 Price $49.00 Updated 12:00:15 PM',
      domHtml:
        '<html><body><main><span id="customer-id">550e8400-e29b-41d4-a716-446655440000</span><span id="appointment-date">2026-12-22</span><span id="price">$49.00</span></main><footer id="meta">Updated 12:00:15 PM</footer></body></html>',
      apiState: {
        customerId: '550e8400-e29b-41d4-a716-446655440000',
        appointmentDate: '2026-12-22',
        price: 49,
        meta: { timestamp: '2026-12-07T12:00:15.000Z', requestId: '33333333-3333-4333-8333-333333333333' },
      },
    });

    const comp = compareRun(b1, wrongDate, mask);
    expect(comp.visibleTextChanged).toBe(true);
    expect(comp.domChanged).toBe(true);
    expect(comp.apiChanged).toBe(true);
    expect(comp.maskedPerturbedText).toContain('2026-12-22');
  });

  it('detects incorrect displayed price and preserves raw vs normalized evidence', () => {
    const mask = buildNoiseMask([b1, b2]);
    const wrongPrice = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
      visibleText:
        'Customer 550e8400-e29b-41d4-a716-446655440000 Appointment 2026-12-15 Price $99.00 Updated 12:00:15 PM',
      domHtml:
        '<html><body><main><span id="customer-id">550e8400-e29b-41d4-a716-446655440000</span><span id="appointment-date">2026-12-15</span><span id="price">$99.00</span></main><footer id="meta">Updated 12:00:15 PM</footer></body></html>',
      apiState: {
        customerId: '550e8400-e29b-41d4-a716-446655440000',
        appointmentDate: '2026-12-15',
        price: 99,
        meta: { timestamp: '2026-12-07T12:00:15.000Z', requestId: '33333333-3333-4333-8333-333333333333' },
      },
    });

    const comp = compareRun(b1, wrongPrice, mask);
    expect(comp.visibleTextChanged).toBe(true);
    expect(comp.apiChanged).toBe(true);
    const textDiff = comp.diffs.find((d) => d.field === 'visibleText');
    expect(textDiff?.rawBaseline).toContain('12:00:01 PM');
    expect(textDiff?.rawPerturbed).toContain('$99.00');
    expect(textDiff?.perturbed).toContain('$99.00');
  });

  it('prevents structural DOM insertions from masking unrelated anchored fields', () => {
    const mask = buildNoiseMask([b1, b2]);
    // Insert an extra banner before #price AND corrupt #price
    const shiftedDom = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
      domHtml:
        '<html><body><div class="banner">Promo</div><main><span id="customer-id">550e8400-e29b-41d4-a716-446655440000</span><span id="appointment-date">2026-12-15</span><span id="price">$77.00</span></main><footer id="meta">Updated 12:00:22 PM</footer></body></html>',
    });

    const masked = maskDomHtml(shiftedDom.domHtml, mask);
    expect(masked).toContain('$77.00');
    expect(masked).toContain('<footer id="meta"><MASKED></footer>');
  });

  it('flags unstable protected baseline fields as INCONCLUSIVE instead of silently masking them', async () => {
    let call = 0;
    const unstableExecutor = (journey: Journey): Promise<RunResult> => {
      call += 1;
      return Promise.resolve(
        makeRun({
          journeyId: journey.id,
          apiState: { price: 40 + call, customerId: `cust-${call}` },
          domHtml: `<html><body><span id="price">$${40 + call}.00</span></body></html>`,
          visibleText: `Price $${40 + call}.00`,
        }),
      );
    };

    const report = await runDetectionEngine(
      {
        baseUrl: 'http://localhost:3000',
        exploredAt: '2026-12-07T00:00:00.000Z',
        actions: [
          {
            id: 'act-1',
            pageUrl: 'http://localhost:3000/app',
            selector: '#btn',
            label: 'Load',
            kind: 'click',
            async: true,
            httpMethod: 'GET',
          },
        ],
      },
      unstableExecutor,
    );

    expect(report.confirmedFindings).toHaveLength(0);
    expect(report.inconclusiveExperiments.length).toBeGreaterThanOrEqual(1);
    expect(report.inconclusiveExperiments[0]?.reason).toContain('Unstable baseline');
  });
});

describe('P0 #3: Evidence-based duplicate-submission classification', () => {
  const baseCheckout = makeRun({
    finalUrl: 'http://localhost:3000/checkout',
    visibleText: 'Order confirmed: 1 order',
    domHtml: '<html><body><section id="summary">Order confirmed: 1 order</section></body></html>',
    apiState: { orders: [{ id: 'ord-1', item: 'Book', amount: 49 }], orderCount: 1, notifications: ['init'] },
    requestTimeline: [
      { index: 0, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
    ],
  });
  const mask = buildNoiseMask([baseCheckout, baseCheckout]);

  it('returns PASS when 2 requests produce 1 correctly deduplicated order (409)', () => {
    const deduped = makeRun({
      perturbation: { kind: 'duplicate', stepIndex: 1, delayMs: 30 },
      finalUrl: 'http://localhost:3000/checkout',
      visibleText: 'Order confirmed: 1 order',
      domHtml: '<html><body><section id="summary">Order confirmed: 1 order</section></body></html>',
      apiState: { orders: [{ id: 'ord-1' }], orderCount: 1, notifications: ['init'] },
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
        { index: 1, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 130, deliveredAt: 230, status: 409, completed: true },
      ],
      execution: { status: 'ok', replayCompleted: true, perturbationApplied: true, isolationStatus: 'isolated' },
    });

    const comp = compareRun(baseCheckout, deduped, mask);
    expect(classify(comp, deduped.perturbation)).toBeNull();
  });

  it('returns CONFIRMED double-submit when 2 requests create 2 orders in isolated backend', () => {
    const dup = makeRun({
      perturbation: { kind: 'duplicate', stepIndex: 1, delayMs: 30 },
      finalUrl: 'http://localhost:3000/checkout',
      visibleText: 'Order confirmed: 2 orders',
      domHtml: '<html><body><section id="summary">Order confirmed: 2 orders</section></body></html>',
      apiState: {
        orders: [
          { id: 'ord-1', item: 'Book', amount: 49 },
          { id: 'ord-2', item: 'Book', amount: 49 },
        ],
        orderCount: 2,
        notifications: ['init'],
      },
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
        { index: 1, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 130, deliveredAt: 230, status: 201, completed: true },
      ],
      execution: { status: 'ok', replayCompleted: true, perturbationApplied: true, isolationStatus: 'isolated' },
    });

    const idempotentCheckoutJourney: Journey = {
      id: 'j-hard',
      name: 'Checkout',
      pageUrl: 'http://localhost:3000/checkout',
      template: 'repeat-click',
      priority: 95,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/checkout' },
        { action: 'click', selector: '#pay', httpMethod: 'POST', mutationSemantics: 'idempotent' },
      ],
    };
    const comp = compareRun(baseCheckout, dup, mask);
    const res = classify(comp, dup.perturbation, {
      journey: idempotentCheckoutJourney,
      baselineRef: baseCheckout,
      perturbed: dup,
    });
    expect(res?.verdict).toBe('CONFIRMED');
    expect(res?.type).toBe('double-submit');
    expect(res?.evidence.duplicateSideEffectsConfirmed).toBe(true);
  });

  it('returns PASS when only an unrelated API array (notifications) grows on deduplicated attempt', () => {
    const unrelatedGrow = makeRun({
      perturbation: { kind: 'duplicate', stepIndex: 1, delayMs: 30 },
      finalUrl: 'http://localhost:3000/checkout',
      visibleText: 'Order confirmed: 1 order',
      domHtml: '<html><body><section id="summary">Order confirmed: 1 order</section></body></html>',
      apiState: { orders: [{ id: 'ord-1' }], orderCount: 1, notifications: ['init', 'duplicate-blocked'] },
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
        { index: 1, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 130, deliveredAt: 230, status: 409, completed: true },
      ],
      execution: { status: 'ok', replayCompleted: true, perturbationApplied: true, isolationStatus: 'isolated' },
    });

    const comp = compareRun(baseCheckout, unrelatedGrow, mask);
    expect(comp.dataDuplicated).toBe(false);
    expect(classify(comp, unrelatedGrow.perturbation)).toBeNull();
  });

  it('returns PASS when duplicate attempt only displays a harmless UI notification toast', () => {
    const harmlessToast = makeRun({
      perturbation: { kind: 'duplicate', stepIndex: 1, delayMs: 30 },
      finalUrl: 'http://localhost:3000/checkout',
      visibleText: 'Order confirmed: 1 order Already submitted',
      domHtml:
        '<html><body><section id="summary">Order confirmed: 1 order</section><div role="status" class="toast">Already submitted</div></body></html>',
      apiState: { orders: [{ id: 'ord-1', item: 'Book', amount: 49 }], orderCount: 1, notifications: ['init'] },
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
        { index: 1, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 130, deliveredAt: 230, status: 409, completed: true },
      ],
      execution: { status: 'ok', replayCompleted: true, perturbationApplied: true, isolationStatus: 'isolated' },
    });

    const comp = compareRun(baseCheckout, harmlessToast, mask);
    expect(comp.duplicateEvidence.harmlessNotificationOnly).toBe(true);
    expect(classify(comp, harmlessToast.perturbation)).toBeNull();
  });

  it('returns SUSPECTED (not CONFIRMED) when backend state evidence is missing after 2x 201 POSTs', () => {
    const baseNoApi = makeRun({ apiState: {} });
    const noApiMask = buildNoiseMask([baseNoApi, baseNoApi]);
    const pertNoApi = makeRun({
      perturbation: { kind: 'duplicate', stepIndex: 1, delayMs: 30 },
      apiState: {},
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
        { index: 1, method: 'POST', url: 'http://localhost:3000/api/checkout', sentAt: 130, deliveredAt: 230, status: 201, completed: true },
      ],
      execution: { status: 'ok', replayCompleted: true, perturbationApplied: true, isolationStatus: 'unknown' },
    });

    const comp = compareRun(baseNoApi, pertNoApi, noApiMask);
    const res = classify(comp, pertNoApi.perturbation);
    expect(res?.verdict).toBe('SUSPECTED');
    expect(res?.type).toBe('double-submit');
    expect(res?.evidence.duplicateSideEffectsConfirmed).toBe(false);
  });
});

describe('P0 #1 & P1 #10: Verdicts, invariants, and perturbation-specific oracles', () => {
  it('classifies benign DOM divergence on generic reorder as SUSPECTED unless an invariant confirms it', () => {
    const base = makeRun({ visibleText: 'Banner A', domHtml: '<html><body><p>Banner A</p></body></html>' });
    const pert = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
      visibleText: 'Banner B',
      domHtml: '<html><body><p>Banner B</p></body></html>',
    });
    const mask = buildNoiseMask([base, base]);
    const comp = compareRun(base, pert, mask);

    const genericJourney: Journey = {
      id: 'j-par',
      name: 'Parallel',
      pageUrl: 'http://localhost:3000/app',
      template: 'parallel-actions',
      priority: 80,
      steps: [{ action: 'goto', url: 'http://localhost:3000/app' }, { action: 'click', selector: '#a' }],
    };

    const withoutInv = classify(comp, pert.perturbation, {
      journey: genericJourney,
      baselineRef: base,
      perturbed: pert,
    });
    expect(withoutInv?.verdict).toBe('SUSPECTED');

    const bannerInvariant: ApplicationInvariant<ComparisonResult> = {
      id: 'must-show-banner-a',
      description: 'Banner A must always win',
      check: ({ perturbed }) =>
        perturbed.visibleText.includes('Banner B')
          ? { invariantId: 'must-show-banner-a', description: 'Banner B overwrote Banner A' }
          : null,
    };

    const withInv = classify(comp, pert.perturbation, {
      journey: genericJourney,
      baselineRef: base,
      perturbed: pert,
      invariants: [bannerInvariant],
    });
    expect(withInv?.verdict).toBe('CONFIRMED');
    expect(withInv?.violatedInvariants).toEqual(['must-show-banner-a']);
  });

  it('ignores ordinary browser network error logs on fail perturbations while flagging unhandled JS exceptions', () => {
    const base = makeRun({});
    const mask = buildNoiseMask([base, base]);

    const browserNetworkOnly = makeRun({
      perturbation: { kind: 'fail', requestIndex: 0, mode: '500' },
      visibleText: 'Error banner: try again',
      domHtml: '<html><body><div role="alert">Error banner: try again</div></body></html>',
      consoleErrors: [
        'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
      ],
    });

    expect(
      classify(compareRun(base, browserNetworkOnly, mask), browserNetworkOnly.perturbation),
    ).toBeNull();

    const unhandledJs = makeRun({
      perturbation: { kind: 'fail', requestIndex: 0, mode: '500' },
      visibleText: 'Error banner: try again',
      domHtml: '<html><body><div role="alert">Error banner: try again</div></body></html>',
      consoleErrors: ['UnhandledPromiseRejection: TypeError: Cannot read properties of null'],
    });

    const jsRes = classify(compareRun(base, unhandledJs, mask), unhandledJs.perturbation);
    expect(jsRes?.verdict).toBe('CONFIRMED');
    expect(jsRes?.type).toBe('console-error');
  });

  it('treats spinners inside hidden ancestors as hidden (not uiStuck)', () => {
    const stuck = detectUiStuck(
      '<html><body><div style="display: none"><div class="spinner" aria-busy="true">Loading</div></div><p>Ready</p></body></html>',
      'Ready',
      '<html><body><p>Ready</p></body></html>',
      'Ready',
    );
    expect(stuck.stuck).toBe(false);
  });

  it('returns INCONCLUSIVE for navigate-away when baseline URL does not match destination URL, and for hang without hangProbe', () => {
    const baseOnOrders = makeRun({ finalUrl: 'http://localhost:3000/orders' });
    const mask = buildNoiseMask([baseOnOrders, baseOnOrders]);

    const navAway = makeRun({
      perturbation: {
        kind: 'navigate-away',
        requestIndex: 0,
        navigateToUrl: 'http://localhost:3000/home',
      },
      finalUrl: 'http://localhost:3000/home',
    });
    const navRes = classify(compareRun(baseOnOrders, navAway, mask), navAway.perturbation);
    expect(navRes?.verdict).toBe('INCONCLUSIVE');

    const hangNoProbe = makeRun({
      perturbation: { kind: 'hang', requestIndex: 0, probeTimeoutMs: 3000 },
    });
    const hangRes = classify(compareRun(baseOnOrders, hangNoProbe, mask), hangNoProbe.perturbation);
    expect(hangRes?.verdict).toBe('INCONCLUSIVE');
  });
});
