import { describe, expect, it } from 'vitest';
import type { Journey, RequestEvent, RunResult } from '../src/contracts.js';
import {
  buildDependencyGraph,
  computeReferenceDeliveryOrder,
  extractInversions,
  isValidSchedule,
} from '../src/detect/dependencyGraph.js';
import { planPerturbations } from '../src/detect/fuzzer.js';
import { minimizeReorder } from '../src/detect/minimizer.js';
import {
  assignRequestIdentities,
  matchRequestTimelines,
  normalizeRequestUrl,
  resolveIdentityByIndex,
} from '../src/detect/requestIdentity.js';

describe('P0 #5: Baseline response ordering & timing validation', () => {
  it('handles naturally out-of-order baseline responses and generates initiation-order schedule [0, 1]', () => {
    // Request 0 started first (100ms) but arrived LAST (400ms); Request 1 started second (120ms) but arrived FIRST (220ms)!
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/api/slow', sentAt: 100, deliveredAt: 400, completed: true },
      { index: 1, method: 'GET', url: '/api/fast', sentAt: 120, deliveredAt: 220, completed: true },
    ];

    const graph = buildDependencyGraph(events);
    expect(graph.initiationOrder).toEqual([0, 1]);
    expect(graph.referenceDeliveryOrder).toEqual([1, 0]);
    expect(graph.timingIssues).toHaveLength(0);

    // Relative to actual baseline order [1, 0], schedule [0, 1] has 1 inversion [1, 0]!
    expect(extractInversions([1, 0], graph.referenceDeliveryOrder)).toEqual([]);
    expect(extractInversions([0, 1], graph.referenceDeliveryOrder)).toEqual([[1, 0]]);

    const journey: Journey = {
      id: 'j-ooo',
      name: 'Out-of-order baseline',
      pageUrl: 'http://localhost:3000/shop',
      template: 'parallel-actions',
      priority: 90,
      steps: [{ action: 'goto', url: 'http://localhost:3000/shop' }, { action: 'click', selector: '#go' }],
    };
    const baseline: RunResult = {
      journeyId: journey.id,
      perturbation: { kind: 'none' },
      finalUrl: journey.pageUrl,
      visibleText: 'ok',
      domHtml: '<html><body>ok</body></html>',
      apiState: {},
      consoleErrors: [],
      requestTimeline: events,
      screenshotPath: 'runs/screenshots/b.png',
      durationMs: 420,
    };

    const plan = planPerturbations(journey, baseline, {
      includeBaselines: false,
      includeFailures: false,
      includeDuplicates: false,
    });
    const reorders = plan.filter((p) => p.kind === 'reorder');
    // Must test [0, 1] and NOT redundantly test the already-observed baseline order [1, 0]
    expect(reorders.map((r) => r.deliveryOrder)).toEqual([[0, 1]]);
  });

  it('minimizes relative to out-of-order baseline delivery order without assuming [0..N-1] passes', async () => {
    // Baseline delivered in order [2, 1, 0]!
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/a', sentAt: 100, deliveredAt: 400, completed: true },
      { index: 1, method: 'GET', url: '/b', sentAt: 110, deliveredAt: 300, completed: true },
      { index: 2, method: 'GET', url: '/c', sentAt: 120, deliveredAt: 200, completed: true },
    ];
    const graph = buildDependencyGraph(events);
    expect(graph.referenceDeliveryOrder).toEqual([2, 1, 0]);

    // Suppose initiation order [0, 1, 2] FAILS because 0 arrives before 1!
    // Relative to [2, 1, 0], the minimal swap that puts 0 before 1 is [2, 0, 1] (only 1 inversion [1, 0])!
    const res = await minimizeReorder(
      [0, 1, 2],
      graph,
      (order) => Promise.resolve(order.indexOf(0) < order.indexOf(1)),
      { assumeReferencePasses: true },
    );

    expect(res.valid).toBe(true);
    expect(res.minimalOrder).toEqual([2, 0, 1]);
    expect(res.minimalSwaps).toEqual([[1, 0]]);
  });

  it('detects invalid timing metadata and prevents schedule generation from corrupted timelines', () => {
    const badEvents: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/a', sentAt: 300, deliveredAt: 100, completed: true },
      { index: 1, method: 'GET', url: '/b', sentAt: -5, deliveredAt: Number.NaN, completed: true },
    ];
    const graph = buildDependencyGraph(badEvents);
    expect(graph.timingIssues.length).toBeGreaterThanOrEqual(2);

    const journey: Journey = {
      id: 'j-bad-time',
      name: 'Bad timing',
      pageUrl: 'http://localhost:3000/',
      template: 'parallel-actions',
      priority: 50,
      steps: [{ action: 'goto', url: 'http://localhost:3000/' }, { action: 'click', selector: '#x' }],
    };
    const baseline: RunResult = {
      journeyId: journey.id,
      perturbation: { kind: 'none' },
      finalUrl: journey.pageUrl,
      visibleText: 'ok',
      domHtml: '<html><body>ok</body></html>',
      apiState: {},
      consoleErrors: [],
      requestTimeline: badEvents,
      screenshotPath: 'runs/screenshots/b.png',
      durationMs: 100,
    };

    const reorders = planPerturbations(journey, baseline, {
      includeBaselines: false,
      includeFailures: false,
      includeDuplicates: false,
    });
    expect(reorders).toHaveLength(0);
  });

  it('distinguishes observed temporal edges from explicit causal edges and rejects invalid schedules in minimizer', async () => {
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/a', sentAt: 100, deliveredAt: 300, completed: true },
      { index: 1, method: 'GET', url: '/b', sentAt: 120, deliveredAt: 320, completed: true },
    ];
    const graph = buildDependencyGraph(events, { explicitDependencies: [[0, 1]] });

    expect(graph.temporalEdges.get(0)?.has(1)).toBe(false);
    expect(graph.explicitCausalEdges.get(0)?.has(1)).toBe(true);
    expect(isValidSchedule([1, 0], graph)).toBe(false);

    const minRes = await minimizeReorder([1, 0], graph, () => Promise.resolve(true));
    expect(minRes.valid).toBe(false);
    expect(minRes.guarantee).toBe('invalid-input');
  });

  it('places incomplete requests deterministically at the end of referenceDeliveryOrder', () => {
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/hung', sentAt: 100, deliveredAt: 5000, completed: false },
      { index: 1, method: 'GET', url: '/done', sentAt: 120, deliveredAt: 250, completed: true },
    ];
    expect(computeReferenceDeliveryOrder(events)).toEqual([1, 0]);
  });
});

describe('P1 #8: Composite request identity, redaction, and ambiguity detection', () => {
  it('redacts sensitive query parameters and body fields from request identities', () => {
    const normalized = normalizeRequestUrl(
      'http://localhost:3000/api/login?token=supersecret123&page=1&api_key=sk_live_999',
    );
    expect(normalized).not.toContain('supersecret123');
    expect(normalized).not.toContain('sk_live_999');
    expect(normalized).toContain('page=1');
    expect(normalized).toContain('%3CREDACTED%3E');

    const events: RequestEvent[] = [
      {
        index: 0,
        method: 'POST',
        url: 'http://localhost:3000/api/pay?auth=bearer_xyz',
        sentAt: 100,
        deliveredAt: 200,
        requestBody: { item: 'book', password: 'my-secret-password', cvv: '999' },
        stepIndex: 1,
      },
    ];
    const ids = assignRequestIdentities(events);
    expect(ids[0]?.key).not.toContain('my-secret-password');
    expect(ids[0]?.key).not.toContain('bearer_xyz');
    expect(ids[0]?.bodyFingerprint).toBeDefined();
    expect(resolveIdentityByIndex(events, 0)?.key).toBe(ids[0]?.key);
  });

  it('detects ambiguous repeated endpoints and missing requests between timelines', () => {
    const base: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/api/items', sentAt: 100, deliveredAt: 200 },
      { index: 1, method: 'GET', url: '/api/items', sentAt: 120, deliveredAt: 220 },
    ];
    const pertMissingOne: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/api/items', sentAt: 100, deliveredAt: 200 },
    ];

    const report = matchRequestTimelines(base, pertMissingOne, false);
    expect(report.matched).toBe(false);
    expect(report.ambiguous).toBe(true);
    expect(report.missingFromPerturbed.length).toBe(1);
  });
});

describe('volatile query values', () => {
  it('preserves distinct values regardless of their format', async () => {
    const { normalizeRequestUrl } = await import('../src/detect/requestIdentity.js');
    expect(normalizeRequestUrl('/api/album?seed=0.4031298&q=neon')).not.toBe(normalizeRequestUrl('/api/album?q=neon&seed=0.9912345'));
    expect(normalizeRequestUrl('/api/album?name=Neon&seed=0.8296580668318783-0')).not.toBe(normalizeRequestUrl('/api/album?name=Neon&seed=0.1234567890123-0'));
    expect(normalizeRequestUrl('/a?_=1797128074659')).not.toBe(normalizeRequestUrl('/a?_=1797128099751'));
    expect(normalizeRequestUrl('/api/album?q=neon')).not.toBe(normalizeRequestUrl('/api/album?q=sky'));
    expect(normalizeRequestUrl('/a?id=1234567890')).not.toBe(normalizeRequestUrl('/a?id=1234567891'));
    expect(normalizeRequestUrl('/a?id=00000000-0000-4000-8000-000000000001'))
      .not.toBe(normalizeRequestUrl('/a?id=00000000-0000-4000-8000-000000000002'));
    expect(normalizeRequestUrl('/a?page=2')).not.toBe(normalizeRequestUrl('/a?page=3'));
  });
});
