import { describe, expect, it } from 'vitest';
import type { Journey, JourneyExecutor, RequestEvent, RunResult } from '../src/contracts.js';
import { classify, compareRun } from '../src/detect/compare.js';
import { buildDependencyGraph, isValidSchedule } from '../src/detect/dependencyGraph.js';
import { computeFailureFingerprint } from '../src/detect/fingerprint.js';
import { confirmReproducibility, minimizeReorder } from '../src/detect/minimizer.js';
import { buildNoiseMask } from '../src/detect/noiseMask.js';

describe('minimizeReorder (DAG-aware delta-debugging)', () => {
  it('shrinks a 5-request full reverse down to the single root-cause swap with minimal calls', async () => {
    const events: RequestEvent[] = Array.from({ length: 5 }, (_, idx) => ({
      index: idx,
      method: 'GET',
      url: `/api/req/${idx}`,
      sentAt: 100 + idx * 10,
      deliveredAt: 400 + idx * 10,
      completed: true,
    }));
    const graph = buildDependencyGraph(events);

    // Bug only triggers when request 3 is delivered before request 1 (i.e. inversion (1, 3))
    const failingFullReverse = [4, 3, 2, 1, 0]; // 10 inversions!
    let calls = 0;

    const result = await minimizeReorder(failingFullReverse, graph, (order) => {
      calls += 1;
      expect(isValidSchedule(order, graph)).toBe(true);
      return Promise.resolve(order.indexOf(3) < order.indexOf(1));
    });

    expect(isValidSchedule(result.minimalOrder, graph)).toBe(true);
    expect(result.minimalOrder.indexOf(3)).toBeLessThan(result.minimalOrder.indexOf(1));
    // Mathematically, placing 3 before 1 when 1 < 2 < 3 requires at least 2 inversions
    // (either [1,2]+[1,3] in [0,2,3,1,4] or [1,3]+[2,3] in [0,3,1,2,4]).
    expect(result.minimalSwaps).toEqual([
      [1, 2],
      [1, 3],
    ]);
    expect(result.originalSwaps.length).toBe(10);
    // ddmin should take far fewer calls than brute-force (5! = 120)
    expect(result.evaluations).toBe(calls);
    expect(calls).toBeLessThan(15);
  });

  it('shrinks a 5-request full reverse to a single adjacent swap [[2, 3]] when root cause is adjacent', async () => {
    const events: RequestEvent[] = Array.from({ length: 5 }, (_, idx) => ({
      index: idx,
      method: 'GET',
      url: `/api/req/${idx}`,
      sentAt: 100 + idx * 10,
      deliveredAt: 400 + idx * 10,
      completed: true,
    }));
    const graph = buildDependencyGraph(events);

    const result = await minimizeReorder([4, 3, 2, 1, 0], graph, (order) =>
      Promise.resolve(order.indexOf(3) < order.indexOf(2)),
    );

    expect(isValidSchedule(result.minimalOrder, graph)).toBe(true);
    expect(result.minimalOrder).toEqual([0, 1, 3, 2, 4]);
    expect(result.minimalSwaps).toEqual([[2, 3]]);
  });

  it('shrinks a 2-inversion root cause and preserves DAG causal constraints', async () => {
    // 0 -> 2 (causal edge), 1 and 3 overlap with everything
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/0', sentAt: 100, deliveredAt: 200, completed: true },
      { index: 1, method: 'GET', url: '/1', sentAt: 110, deliveredAt: 500, completed: true },
      { index: 2, method: 'GET', url: '/2', sentAt: 220, deliveredAt: 320, completed: true },
      { index: 3, method: 'GET', url: '/3', sentAt: 120, deliveredAt: 500, completed: true },
    ];
    const graph = buildDependencyGraph(events);

    // Valid failing order: [3, 1, 0, 2] (inversions: (0,1), (0,3), (1,3))
    // Bug triggers iff BOTH 3 before 0 AND 1 before 0 (i.e. 0 comes after both 1 and 3, regardless of 1 vs 3)
    const result = await minimizeReorder([3, 1, 0, 2], graph, (order) => {
      expect(isValidSchedule(order, graph)).toBe(true);
      const triggers =
        order.indexOf(1) < order.indexOf(0) && order.indexOf(3) < order.indexOf(0);
      return Promise.resolve(triggers);
    });

    expect(isValidSchedule(result.minimalOrder, graph)).toBe(true);
    expect(result.minimalOrder).toEqual([1, 3, 0, 2]);
    // Baseline referenceDeliveryOrder is [0, 2, 1, 3] (2 arrived at 320ms before 1 & 3 at 500ms).
    // Relative to [0, 2, 1, 3], [1, 3, 0, 2] has inversions [0,1], [0,3], [2,1], [2,3].
    expect(result.minimalSwaps).toEqual([
      [0, 1],
      [0, 3],
      [2, 1],
      [2, 3],
    ]);
  });

  it('returns immediately with 0 evaluations when already 1 swap', async () => {
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/a', sentAt: 100, deliveredAt: 300, completed: true },
      { index: 1, method: 'GET', url: '/b', sentAt: 120, deliveredAt: 320, completed: true },
    ];
    const graph = buildDependencyGraph(events);

    const result = await minimizeReorder([1, 0], graph, () => Promise.resolve(true));
    expect(result.minimalOrder).toEqual([1, 0]);
    expect(result.minimalSwaps).toEqual([[0, 1]]);
    expect(result.evaluations).toBe(0);
  });
});

describe('confirmReproducibility (3-of-3 rule & flaky logging)', () => {
  const journey: Journey = {
    id: 'j-confirm',
    name: 'Confirm test',
    pageUrl: 'http://localhost:3000/shop',
    template: 'rapid-reinput',
    priority: 100,
    steps: [
      { action: 'goto', url: 'http://localhost:3000/shop' },
      { action: 'input', selector: '#search', value: 're' },
      { action: 'input', selector: '#search', value: 'react' },
    ],
  };

  const baselineRef: RunResult = {
    journeyId: journey.id,
    perturbation: { kind: 'none' },
    finalUrl: journey.pageUrl,
    visibleText: 'Showing "react"',
    domHtml: '<html><body><p>Showing "react"</p></body></html>',
    apiState: { query: 'react' },
    consoleErrors: [],
    requestTimeline: [],
    screenshotPath: 'runs/screenshots/base.png',
    durationMs: 100,
  };

  const failingRun: RunResult = {
    ...baselineRef,
    perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
    visibleText: 'Showing "re"',
    domHtml: '<html><body><p>Showing "re"</p></body></html>',
    apiState: { query: 're' },
    screenshotPath: 'runs/screenshots/fail.png',
  };

  it('confirms when 3/3 runs match the exact failure fingerprint', async () => {
    const mask = buildNoiseMask([baselineRef, baselineRef]);
    const comp = compareRun(baselineRef, failingRun, mask);
    const cls = classify(comp, failingRun.perturbation, {
      journey,
      baselineRef,
      perturbed: failingRun,
    });
    expect(cls).not.toBeNull();
    if (!cls) return;
    const fp = computeFailureFingerprint(cls, comp);

    const alwaysFails: JourneyExecutor = () => Promise.resolve(failingRun);
    const res = await confirmReproducibility(
      journey,
      failingRun.perturbation,
      fp,
      'race-reorder',
      baselineRef,
      mask,
      alwaysFails,
      3,
    );

    expect(res.confirmed).toBe(true);
    expect(res.passed).toBe(3);
    expect(res.total).toBe(3);
    expect(res.flakyLog).toBeUndefined();
  });

  it('drops flaky 2/3 failures and returns a structured flakyLog', async () => {
    const mask = buildNoiseMask([baselineRef, baselineRef]);
    const comp = compareRun(baselineRef, failingRun, mask);
    const cls = classify(comp, failingRun.perturbation, {
      journey,
      baselineRef,
      perturbed: failingRun,
    });
    expect(cls).not.toBeNull();
    if (!cls) return;
    const fp = computeFailureFingerprint(cls, comp);

    let attempt = 0;
    const flakyExecutor: JourneyExecutor = () => {
      attempt += 1;
      return Promise.resolve(attempt <= 2 ? failingRun : { ...baselineRef, perturbation: failingRun.perturbation });
    };

    const res = await confirmReproducibility(
      journey,
      failingRun.perturbation,
      fp,
      'race-reorder',
      baselineRef,
      mask,
      flakyExecutor,
      3,
    );

    expect(res.confirmed).toBe(false);
    expect(res.passed).toBe(2);
    expect(res.total).toBe(3);
    expect(res.flakyLog).toBeDefined();
    expect(res.flakyLog?.passed).toBe(2);
    expect(res.flakyLog?.total).toBe(3);
  });
});
