import { describe, expect, it } from 'vitest';
import type { RequestEvent } from '../src/contracts.js';
import {
  buildDependencyGraph,
  computeMaximalReverseSchedule,
  extractInversions,
  findReorderCandidates,
  generateRandomValidSchedule,
  hasPath,
  isValidSchedule,
  scheduleFromInversions,
} from '../src/detect/dependencyGraph.js';

describe('dependencyGraph', () => {
  it('builds direct and transitive causal edges from sentAt >= deliveredAt', () => {
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/a', sentAt: 0, deliveredAt: 100, completed: true },
      { index: 1, method: 'GET', url: '/b', sentAt: 100, deliveredAt: 200, completed: true },
      { index: 2, method: 'GET', url: '/c', sentAt: 250, deliveredAt: 350, completed: true },
    ];

    const graph = buildDependencyGraph(events);
    expect(hasPath(graph, 0, 1)).toBe(true);
    expect(hasPath(graph, 1, 2)).toBe(true);
    expect(hasPath(graph, 0, 2)).toBe(true);
    expect(hasPath(graph, 2, 0)).toBe(false);
    expect(findReorderCandidates(graph)).toEqual([]);
  });

  it('identifies overlapping independent pairs as reorder candidates', () => {
    // 0: [100, 300], 1: [140, 340] overlap with each other
    // 2: [310, 450] starts after 0 finishes (0 -> 2), but overlaps with 1!
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/a', sentAt: 100, deliveredAt: 300, completed: true },
      { index: 1, method: 'GET', url: '/b', sentAt: 140, deliveredAt: 340, completed: true },
      { index: 2, method: 'GET', url: '/c', sentAt: 310, deliveredAt: 450, completed: true },
    ];

    const graph = buildDependencyGraph(events);
    expect(hasPath(graph, 0, 2)).toBe(true);
    expect(hasPath(graph, 0, 1)).toBe(false);
    expect(hasPath(graph, 1, 2)).toBe(false);

    const candidates = findReorderCandidates(graph);
    expect(candidates).toEqual([
      [0, 1],
      [1, 2],
    ]);
  });

  it('validates topological schedules and rejects schedules violating causal edges', () => {
    // 0 -> 2, while 1 is independent of both 0 and 2
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/a', sentAt: 100, deliveredAt: 200, completed: true },
      { index: 1, method: 'GET', url: '/b', sentAt: 120, deliveredAt: 350, completed: true },
      { index: 2, method: 'GET', url: '/c', sentAt: 210, deliveredAt: 320, completed: true },
    ];
    const graph = buildDependencyGraph(events);

    expect(isValidSchedule([0, 1, 2], graph)).toBe(true);
    expect(isValidSchedule([1, 0, 2], graph)).toBe(true);
    expect(isValidSchedule([0, 2, 1], graph)).toBe(true);
    // Invalid: 2 delivered before 0 violates 0 -> 2
    expect(isValidSchedule([2, 1, 0], graph)).toBe(false);
    expect(isValidSchedule([1, 2, 0], graph)).toBe(false);
    // Invalid: wrong length or duplicates
    expect(isValidSchedule([0, 1], graph)).toBe(false);
    expect(isValidSchedule([0, 0, 2], graph)).toBe(false);
  });

  it('computes maximally reversed schedule while strictly respecting DAG edges', () => {
    // 0 -> 2, 1 independent
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/a', sentAt: 100, deliveredAt: 200, completed: true },
      { index: 1, method: 'GET', url: '/b', sentAt: 120, deliveredAt: 350, completed: true },
      { index: 2, method: 'GET', url: '/c', sentAt: 210, deliveredAt: 320, completed: true },
    ];
    const graph = buildDependencyGraph(events);
    const maxRev = computeMaximalReverseSchedule(graph);

    expect(isValidSchedule(maxRev, graph)).toBe(true);
    // 1 comes first, then 0, then 2 (cannot put 2 before 0)
    expect(maxRev).toEqual([1, 0, 2]);
  });

  it('reconstructs valid schedules from inversions and rejects infeasible inversions', () => {
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/a', sentAt: 100, deliveredAt: 200, completed: true },
      { index: 1, method: 'GET', url: '/b', sentAt: 120, deliveredAt: 350, completed: true },
      { index: 2, method: 'GET', url: '/c', sentAt: 210, deliveredAt: 320, completed: true },
    ];
    const graph = buildDependencyGraph(events);

    // 0: [100, 200], 1: [120, 350], 2: [210, 320] -> actual baseline delivery order is [0, 2, 1]!
    expect(graph.referenceDeliveryOrder).toEqual([0, 2, 1]);
    // Inverting (0, 1) relative to [0, 2, 1] -> [1, 0, 2] is valid
    expect(scheduleFromInversions([[0, 1]], graph)).toEqual([1, 0, 2]);
    // Inverting (2, 1) relative to [0, 2, 1] -> [0, 1, 2] is valid
    expect(scheduleFromInversions([[2, 1]], graph)).toEqual([0, 1, 2]);
    // Inverting (0, 2) contradicts 0 -> 2 -> must return null
    expect(scheduleFromInversions([[0, 2]], graph)).toBeNull();
  });

  it('extracts exact inversion sets and generates valid random schedules', () => {
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/0', sentAt: 0, deliveredAt: 500, completed: true },
      { index: 1, method: 'GET', url: '/1', sentAt: 10, deliveredAt: 200, completed: true },
      { index: 2, method: 'GET', url: '/2', sentAt: 210, deliveredAt: 400, completed: true },
      { index: 3, method: 'GET', url: '/3', sentAt: 20, deliveredAt: 500, completed: true },
    ];
    const graph = buildDependencyGraph(events);

    expect(extractInversions([0, 1, 2, 3])).toEqual([]);
    expect(extractInversions([3, 1, 2, 0])).toEqual([
      [0, 1],
      [0, 2],
      [0, 3],
      [1, 3],
      [2, 3],
    ]);

    let seed = 42;
    const rng = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 20; i += 1) {
      const rand = generateRandomValidSchedule(graph, rng);
      expect(isValidSchedule(rand, graph)).toBe(true);
    }
  });

  it('handles zero-duration identical timestamps without creating cycles', () => {
    const events: RequestEvent[] = [
      { index: 0, method: 'GET', url: '/a', sentAt: 100, deliveredAt: 100, completed: true },
      { index: 1, method: 'GET', url: '/b', sentAt: 100, deliveredAt: 100, completed: true },
    ];
    const graph = buildDependencyGraph(events);
    expect(hasPath(graph, 0, 1)).toBe(true);
    expect(hasPath(graph, 1, 0)).toBe(false);
    expect(isValidSchedule([0, 1], graph)).toBe(true);
  });
});
