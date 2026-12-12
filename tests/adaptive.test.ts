import { describe, expect, it } from 'vitest';
import type { Journey, RequestEvent } from '../src/contracts.js';
import { AdaptiveScheduleQueue } from '../src/detect/adaptive.js';
import { buildDependencyGraph, isValidSchedule } from '../src/detect/dependencyGraph.js';

const journey: Journey = {
  id: 'j-adapt',
  name: 'Adaptive test',
  pageUrl: 'http://bench.local/app',
  template: 'parallel-actions',
  priority: 80,
  steps: [
    { action: 'goto', url: 'http://bench.local/app' },
    { action: 'click', selector: '#a', httpMethod: 'GET' },
    { action: 'click', selector: '#b', httpMethod: 'POST' },
  ],
};

const events: RequestEvent[] = [
  { index: 0, method: 'GET', url: 'http://bench.local/api/a', sentAt: 100, deliveredAt: 350, completed: true, stepIndex: 1 },
  { index: 1, method: 'POST', url: 'http://bench.local/api/b', sentAt: 110, deliveredAt: 360, completed: true, stepIndex: 2 },
  { index: 2, method: 'GET', url: 'http://bench.local/api/c', sentAt: 120, deliveredAt: 370, completed: true, stepIndex: 1 },
  { index: 3, method: 'GET', url: 'http://bench.local/api/d', sentAt: 130, deliveredAt: 380, completed: true, stepIndex: 2 },
];

describe('Phase 4: Feedback-guided adaptive exploration', () => {
  it('boosts related schedules, enqueues valid neighbors on divergence, deduplicates, and terminates at budget', () => {
    const graph = buildDependencyGraph(events);
    const queue = new AdaptiveScheduleQueue(journey, graph, {
      maxSchedules: 6,
      maxNeighborsPerDivergence: 2,
      randomSeed: 1337,
    });

    const seen = new Set<string>();
    let step = 0;

    while (queue.hasNext()) {
      const next = queue.popNext();
      expect(next).toBeDefined();
      if (!next) break;
      step += 1;

      expect(isValidSchedule(next.deliveryOrder, graph)).toBe(true);
      const key = next.deliveryOrder.join(',');
      // Strict deduplication: never emits the same schedule twice
      expect(seen.has(key)).toBe(false);
      seen.add(key);

      // Simulate a suspected divergence on step 1 -> should boost & add neighbors
      queue.recordOutcome(next, step === 1 ? 'suspected' : 'pass');
    }

    expect(step).toBe(6);
    expect(queue.hasNext()).toBe(false);
    expect(queue.remainingBudget()).toBe(0);

    const decisions = queue.getDecisions();
    expect(decisions).toHaveLength(6);
    expect(decisions[0]?.outcome).toBe('suspected');
    expect(decisions[0]?.boostedPairs.length).toBeGreaterThan(0);
  });

  it('produces identical adaptive decision traces for identical seeds and outcomes', () => {
    const graph = buildDependencyGraph(events);
    const runTrace = (): number[][] => {
      const q = new AdaptiveScheduleQueue(journey, graph, { maxSchedules: 5, randomSeed: 99 });
      const orders: number[][] = [];
      while (q.hasNext()) {
        const s = q.popNext();
        if (!s) break;
        orders.push(s.deliveryOrder);
        q.recordOutcome(s, orders.length === 1 ? 'confirmed' : 'pass');
      }
      return orders;
    };

    expect(runTrace()).toEqual(runTrace());
  });
});
