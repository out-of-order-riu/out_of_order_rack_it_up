import { describe, expect, it } from 'vitest';
import type { Journey, RunResult } from '../src/contracts.js';
import { buildDependencyGraph, isValidSchedule } from '../src/detect/dependencyGraph.js';
import { ALL_FAILURE_MODES, planPerturbations } from '../src/detect/fuzzer.js';

function makeBaseline(timeline: RunResult['requestTimeline']): RunResult {
  return {
    journeyId: 'j-test',
    perturbation: { kind: 'none' },
    finalUrl: 'http://localhost:3000/shop',
    visibleText: 'ok',
    domHtml: '<html><body>ok</body></html>',
    apiState: {},
    consoleErrors: [],
    requestTimeline: timeline,
    screenshotPath: 'runs/screenshots/base.png',
    durationMs: 300,
  };
}

describe('planPerturbations', () => {
  it('plans 3 baselines, pairwise swaps, valid reverse, random perms, 4 fail modes, and POST duplicate', () => {
    const journey: Journey = {
      id: 'j-test',
      name: 'Test journey',
      pageUrl: 'http://localhost:3000/shop',
      template: 'parallel-actions',
      priority: 90,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/shop' },
        { action: 'click', selector: '#a', httpMethod: 'GET' },
        { action: 'click', selector: '#b', httpMethod: 'POST' },
      ],
    };

    // 3 overlapping independent requests -> 3 pairwise candidates
    const baseline = makeBaseline([
      { index: 0, method: 'GET', url: '/api/a', sentAt: 100, deliveredAt: 300, completed: true },
      { index: 1, method: 'GET', url: '/api/b', sentAt: 120, deliveredAt: 320, completed: true },
      { index: 2, method: 'POST', url: '/api/c', sentAt: 140, deliveredAt: 340, completed: true },
    ]);

    const graph = buildDependencyGraph(baseline.requestTimeline);
    const plan = planPerturbations(journey, baseline);

    const baselines = plan.filter((p) => p.kind === 'none');
    const reorders = plan.filter((p) => p.kind === 'reorder');
    const fails = plan.filter((p) => p.kind === 'fail');
    const duplicates = plan.filter((p) => p.kind === 'duplicate');

    expect(baselines).toHaveLength(3);
    // 3! - 1 = 5 non-natural permutations max for 3 unconstrained nodes
    expect(reorders.length).toBeGreaterThanOrEqual(4);
    expect(reorders.length).toBeLessThanOrEqual(5);

    // Every single reorder schedule must be DAG-valid and unique
    const keys = new Set<string>();
    for (const r of reorders) {
      expect(isValidSchedule(r.deliveryOrder, graph)).toBe(true);
      const key = r.deliveryOrder.join(',');
      expect(keys.has(key)).toBe(false);
      keys.add(key);
    }

    // 3 requests * 4 failure modes = 12 fail perturbations
    expect(fails).toHaveLength(12);
    for (const mode of ALL_FAILURE_MODES) {
      expect(fails.filter((f) => f.mode === mode)).toHaveLength(3);
    }

    // 1 POST step -> 1 duplicate perturbation
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]?.stepIndex).toBe(2);
  });

  it('never generates reorder schedules that violate causal dependencies', () => {
    const journey: Journey = {
      id: 'j-dag',
      name: 'DAG constrained',
      pageUrl: 'http://localhost:3000/shop',
      template: 'parallel-actions',
      priority: 80,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/shop' },
        { action: 'click', selector: '#a', httpMethod: 'GET' },
      ],
    };

    // 0 -> 2 (sequential), 1 overlaps with both 0 and 2
    const baseline = makeBaseline([
      { index: 0, method: 'GET', url: '/api/auth', sentAt: 100, deliveredAt: 200, completed: true },
      { index: 1, method: 'GET', url: '/api/banner', sentAt: 110, deliveredAt: 350, completed: true },
      { index: 2, method: 'GET', url: '/api/profile', sentAt: 220, deliveredAt: 330, completed: true },
    ]);

    const graph = buildDependencyGraph(baseline.requestTimeline);
    const plan = planPerturbations(journey, baseline, { includeFailures: false });
    const reorders = plan.filter((p) => p.kind === 'reorder');

    expect(reorders.length).toBe(2); // Only [1,0,2] and [0,2,1] are valid non-natural orders
    for (const r of reorders) {
      expect(isValidSchedule(r.deliveryOrder, graph)).toBe(true);
      expect(r.deliveryOrder.indexOf(0)).toBeLessThan(r.deliveryOrder.indexOf(2));
    }
  });

  it('enforces the hard cap of 20 reorder perturbations when many candidates exist', () => {
    const journey: Journey = {
      id: 'j-many',
      name: 'Many overlapping requests',
      pageUrl: 'http://localhost:3000/shop',
      template: 'parallel-actions',
      priority: 80,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/shop' },
        { action: 'click', selector: '#burst', httpMethod: 'GET' },
      ],
    };

    // 8 mutually overlapping requests -> C(8,2) = 28 pairwise candidates (> 20 cap)
    const baseline = makeBaseline(
      Array.from({ length: 8 }, (_, idx) => ({
        index: idx,
        method: 'GET',
        url: `/api/item/${idx}`,
        sentAt: 100 + idx * 5,
        deliveredAt: 500 + idx * 5,
        completed: true,
      })),
    );

    const plan = planPerturbations(journey, baseline, {
      includeBaselines: false,
      includeFailures: false,
      includeDuplicates: false,
    });
    expect(plan).toHaveLength(20);
  });

  it('includes stretch hang and navigate-away perturbations when enabled', () => {
    const journey: Journey = {
      id: 'j-nav',
      name: 'Click then nav',
      pageUrl: 'http://localhost:3000/orders',
      template: 'click-then-navigate',
      priority: 75,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/orders' },
        { action: 'click', selector: '#load-orders', httpMethod: 'GET' },
        { action: 'click', selector: "a[href='/home']", url: 'http://localhost:3000/home' },
      ],
    };

    const baseline = makeBaseline([
      { index: 0, method: 'GET', url: '/api/orders', sentAt: 100, deliveredAt: 260, completed: true },
    ]);

    const plan = planPerturbations(journey, baseline, {
      includeBaselines: false,
      includeFailures: false,
      includeDuplicates: false,
      includeStretch: true,
    });

    expect(plan.some((p) => p.kind === 'hang')).toBe(true);
    expect(
      plan.some(
        (p) => p.kind === 'navigate-away' && p.navigateToUrl === 'http://localhost:3000/home',
      ),
    ).toBe(true);
  });
});
