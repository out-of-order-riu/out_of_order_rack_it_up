import { describe, expect, it } from 'vitest';
import type { Journey, RequestEvent } from '../src/contracts.js';
import {
  isCompoundPlanFeasible,
  planCompoundPerturbations,
} from '../src/detect/compoundPlanner.js';
import { buildDependencyGraph, isValidSchedule } from '../src/detect/dependencyGraph.js';

const journey: Journey = {
  id: 'j-compound',
  name: 'Compound test',
  pageUrl: 'http://bench.local/app',
  template: 'parallel-actions',
  priority: 90,
  steps: [
    { action: 'goto', url: 'http://bench.local/app' },
    { action: 'click', selector: '#a', httpMethod: 'GET' },
    { action: 'click', selector: '#b', httpMethod: 'POST' },
  ],
};

describe('Optional Research Enhancement: Bounded compound perturbation planner', () => {
  it('plans bounded feasible reorder+failure combinations and excludes failing prerequisites', () => {
    // 0 -> 2 (sequential prerequisite), 1 overlaps with both 0 and 2
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: 'http://bench.local/api/auth', sentAt: 100, deliveredAt: 200, completed: true },
      { index: 1, method: 'GET', url: 'http://bench.local/api/banner', sentAt: 120, deliveredAt: 360, completed: true },
      { index: 2, method: 'POST', url: 'http://bench.local/api/save', sentAt: 220, deliveredAt: 340, completed: true },
    ];
    const graph = buildDependencyGraph(events);

    // Failing prerequisite 0 is infeasible because 2 depends on 0
    expect(isCompoundPlanFeasible([1, 0, 2], 0, graph).feasible).toBe(false);
    // Failing leaf 2 or independent 1 is feasible
    expect(isCompoundPlanFeasible([1, 0, 2], 2, graph).feasible).toBe(true);
    expect(isCompoundPlanFeasible([1, 0, 2], 1, graph).feasible).toBe(true);

    const plans = planCompoundPerturbations(journey, graph, {
      maxCompoundPlans: 4,
      failureModes: ['500', 'timeout'],
    });

    expect(plans.length).toBeGreaterThan(0);
    expect(plans.length).toBeLessThanOrEqual(4);
    for (const plan of plans) {
      expect(plan.feasible).toBe(true);
      expect(plan.failure.requestIndex).not.toBe(0);
      expect(isValidSchedule(plan.reorder.deliveryOrder, graph)).toBe(true);
    }
  });
});
