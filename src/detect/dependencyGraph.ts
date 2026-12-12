import type { RequestEvent } from '../contracts.js';

export interface DependencyGraphOptions {
  /**
   * Optional proven causal dependencies [prerequisiteIndex, dependentIndex]
   * supplied by instrumentation or explicit application knowledge.
   */
  explicitDependencies?: ReadonlyArray<readonly [number, number]>;
}

export interface DependencyGraph {
  /** Sorted request indices present in the baseline timeline. */
  nodes: number[];
  /** Request indices sorted by initiation time (`sentAt`, tie-break by `index`). */
  initiationOrder: number[];
  /**
   * Reference response delivery order derived from observed `deliveredAt` timestamps
   * (tie-break by `sentAt`, then `index`). This may differ from `initiationOrder` when
   * responses naturally arrive out of order during the baseline run.
   */
  referenceDeliveryOrder: number[];
  /** Lookup table from request index to its baseline RequestEvent. */
  eventsByIndex: ReadonlyMap<number, RequestEvent>;
  /**
   * Observed temporal precedence edges: a -> b iff b.sentAt >= a.deliveredAt.
   * These are conservative temporal constraints, NOT proven causal dependencies.
   */
  temporalEdges: ReadonlyMap<number, ReadonlySet<number>>;
  /** Proven causal edges explicitly supplied via options (empty unless provided). */
  explicitCausalEdges: ReadonlyMap<number, ReadonlySet<number>>;
  /** Combined conservative constraint DAG (`temporalEdges` U `explicitCausalEdges`). */
  edges: ReadonlyMap<number, ReadonlySet<number>>;
  /** Transitive closure of `edges`. */
  reachable: ReadonlyMap<number, ReadonlySet<number>>;
  /** Detected timing anomalies (negative, non-finite, inverted, or duplicate indices). */
  timingIssues: string[];
}

/**
 * Validates request timeline timestamps and indices.
 * Returns a list of human-readable issues (empty when timing metadata is valid).
 */
export function validateTimelineTiming(events: readonly RequestEvent[]): string[] {
  const issues: string[] = [];
  const seenIndices = new Set<number>();

  for (const ev of events) {
    if (seenIndices.has(ev.index)) {
      issues.push(`Duplicate request index ${ev.index}`);
    }
    seenIndices.add(ev.index);

    if (!Number.isFinite(ev.sentAt) || ev.sentAt < 0) {
      issues.push(`Request ${ev.index} has invalid sentAt=${String(ev.sentAt)}`);
    }

    const isCompleted = ev.completed !== false;
    if (isCompleted) {
      if (!Number.isFinite(ev.deliveredAt) || ev.deliveredAt < 0) {
        issues.push(`Request ${ev.index} has invalid deliveredAt=${String(ev.deliveredAt)}`);
      } else if (Number.isFinite(ev.sentAt) && ev.deliveredAt < ev.sentAt) {
        issues.push(
          `Request ${ev.index} has deliveredAt (${ev.deliveredAt}) < sentAt (${ev.sentAt})`,
        );
      }
    }
  }

  return issues;
}

/**
 * Computes the actual observed response delivery order from a timeline's `deliveredAt`
 * timestamps, with deterministic tie-breaking by `sentAt`, then `index`.
 * Incomplete requests (or non-finite `deliveredAt`) are placed at the end.
 */
export function computeReferenceDeliveryOrder(
  events: readonly RequestEvent[],
): number[] {
  const unique = new Map<number, RequestEvent>();
  for (const ev of events) {
    if (!unique.has(ev.index)) {
      unique.set(ev.index, ev);
    }
  }

  return Array.from(unique.values())
    .sort((a, b) => {
      const aDone = a.completed !== false && Number.isFinite(a.deliveredAt) && a.deliveredAt >= 0;
      const bDone = b.completed !== false && Number.isFinite(b.deliveredAt) && b.deliveredAt >= 0;
      if (aDone !== bDone) {
        return aDone ? -1 : 1;
      }
      if (aDone && bDone && a.deliveredAt !== b.deliveredAt) {
        return a.deliveredAt - b.deliveredAt;
      }
      if (a.sentAt !== b.sentAt) {
        return a.sentAt - b.sentAt;
      }
      return a.index - b.index;
    })
    .map((ev) => ev.index);
}

function isTemporalEdge(a: RequestEvent, b: RequestEvent): boolean {
  if (a.index === b.index) {
    return false;
  }
  if (
    a.completed === false ||
    !Number.isFinite(a.sentAt) ||
    !Number.isFinite(a.deliveredAt) ||
    a.sentAt < 0 ||
    a.deliveredAt < a.sentAt
  ) {
    return false;
  }
  if (!Number.isFinite(b.sentAt) || b.sentAt < 0) {
    return false;
  }
  if (b.sentAt < a.deliveredAt) {
    return false;
  }
  // Break zero-duration timestamp ties deterministically by initiation index so the
  // temporal graph remains strictly acyclic.
  if (
    a.sentAt === a.deliveredAt &&
    b.sentAt === b.deliveredAt &&
    a.deliveredAt === b.sentAt
  ) {
    return a.index < b.index;
  }
  return true;
}

/**
 * Builds the conservative request constraint DAG from a baseline timeline.
 *
 * Explicitly separates:
 * - `temporalEdges`: observed `b.sentAt >= a.deliveredAt` precedence (conservative)
 * - `explicitCausalEdges`: proven causal dependencies (if supplied)
 * - `referenceDeliveryOrder`: actual observed response arrival order (NOT assumed `[0..N-1]`)
 * - `timingIssues`: detected invalid timing metadata
 */
export function buildDependencyGraph(
  events: readonly RequestEvent[],
  options: DependencyGraphOptions = {},
): DependencyGraph {
  const timingIssues = validateTimelineTiming(events);
  const eventsByIndex = new Map<number, RequestEvent>();
  const nodes: number[] = [];

  for (const ev of events) {
    if (!eventsByIndex.has(ev.index)) {
      eventsByIndex.set(ev.index, ev);
      nodes.push(ev.index);
    }
  }
  nodes.sort((a, b) => a - b);

  const initiationOrder = [...nodes].sort((aIdx, bIdx) => {
    const a = eventsByIndex.get(aIdx);
    const b = eventsByIndex.get(bIdx);
    if (a && b && a.sentAt !== b.sentAt) {
      return a.sentAt - b.sentAt;
    }
    return aIdx - bIdx;
  });

  const referenceDeliveryOrder = computeReferenceDeliveryOrder(events);

  const temporalEdges = new Map<number, Set<number>>();
  const explicitCausalEdges = new Map<number, Set<number>>();
  const edges = new Map<number, Set<number>>();

  for (const node of nodes) {
    temporalEdges.set(node, new Set<number>());
    explicitCausalEdges.set(node, new Set<number>());
    edges.set(node, new Set<number>());
  }

  for (const aIdx of nodes) {
    const a = eventsByIndex.get(aIdx);
    if (!a) continue;
    const tOut = temporalEdges.get(aIdx);
    const eOut = edges.get(aIdx);
    if (!tOut || !eOut) continue;

    for (const bIdx of nodes) {
      const b = eventsByIndex.get(bIdx);
      if (!b) continue;
      if (isTemporalEdge(a, b)) {
        tOut.add(bIdx);
        eOut.add(bIdx);
      }
    }
  }

  if (options.explicitDependencies) {
    for (const [u, v] of options.explicitDependencies) {
      if (u !== v && eventsByIndex.has(u) && eventsByIndex.has(v)) {
        explicitCausalEdges.get(u)?.add(v);
        edges.get(u)?.add(v);
      }
    }
  }

  // Compute transitive reachability via BFS from every node.
  const reachable = new Map<number, Set<number>>();
  for (const start of nodes) {
    const visited = new Set<number>();
    const queue: number[] = [];
    const direct = edges.get(start);
    if (direct) {
      for (const next of direct) {
        visited.add(next);
        queue.push(next);
      }
    }
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      const neighbors = edges.get(current);
      if (!neighbors) continue;
      for (const neighbor of neighbors) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
    reachable.set(start, visited);
  }

  return {
    nodes,
    initiationOrder,
    referenceDeliveryOrder,
    eventsByIndex,
    temporalEdges,
    explicitCausalEdges,
    edges,
    reachable,
    timingIssues,
  };
}

/** Returns true iff there is a directed constraint path from `from` to `to` in `graph`. */
export function hasPath(graph: DependencyGraph, from: number, to: number): boolean {
  return graph.reachable.get(from)?.has(to) ?? false;
}

function buildRankMap(referenceOrder: readonly number[]): Map<number, number> {
  const rank = new Map<number, number>();
  for (let i = 0; i < referenceOrder.length; i += 1) {
    const node = referenceOrder[i];
    if (node !== undefined) {
      rank.set(node, i);
    }
  }
  return rank;
}

/**
 * Finds all pairs [a, b] (ordered so `a` precedes `b` in `graph.referenceDeliveryOrder`)
 * of completed requests that have strictly overlapping lifetimes and no directed constraint
 * path between them in either direction.
 */
export function findReorderCandidates(graph: DependencyGraph): Array<[number, number]> {
  const candidates: Array<[number, number]> = [];
  const refOrder = graph.referenceDeliveryOrder;
  const { eventsByIndex } = graph;

  for (let i = 0; i < refOrder.length; i += 1) {
    const aIdx = refOrder[i];
    if (aIdx === undefined) continue;
    const a = eventsByIndex.get(aIdx);
    if (
      !a ||
      a.completed === false ||
      !Number.isFinite(a.sentAt) ||
      !Number.isFinite(a.deliveredAt) ||
      a.deliveredAt < a.sentAt
    ) {
      continue;
    }
    for (let j = i + 1; j < refOrder.length; j += 1) {
      const bIdx = refOrder[j];
      if (bIdx === undefined) continue;
      const b = eventsByIndex.get(bIdx);
      if (
        !b ||
        b.completed === false ||
        !Number.isFinite(b.sentAt) ||
        !Number.isFinite(b.deliveredAt) ||
        b.deliveredAt < b.sentAt
      ) {
        continue;
      }
      if (hasPath(graph, aIdx, bIdx) || hasPath(graph, bIdx, aIdx)) {
        continue;
      }
      const overlapStart = Math.max(a.sentAt, b.sentAt);
      const overlapEnd = Math.min(a.deliveredAt, b.deliveredAt);
      if (overlapStart < overlapEnd) {
        candidates.push([aIdx, bIdx]);
      }
    }
  }

  return candidates;
}

/**
 * Verifies that `order` is a valid topological delivery schedule for `graph`:
 * 1. Contains every request index in `graph.nodes` exactly once.
 * 2. Respects every conservative constraint edge u -> v (`pos(u) < pos(v)`).
 */
export function isValidSchedule(
  order: readonly number[],
  graph: DependencyGraph,
): boolean {
  if (order.length !== graph.nodes.length) {
    return false;
  }

  const position = new Map<number, number>();
  for (let i = 0; i < order.length; i += 1) {
    const node = order[i];
    if (node === undefined || !graph.eventsByIndex.has(node) || position.has(node)) {
      return false;
    }
    position.set(node, i);
  }

  for (const [from, targets] of graph.edges.entries()) {
    const fromPos = position.get(from);
    if (fromPos === undefined) {
      return false;
    }
    for (const to of targets) {
      const toPos = position.get(to);
      if (toPos === undefined || fromPos >= toPos) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Extracts all inverted pairs `[a, b]` relative to `referenceOrder`:
 * `a` appears before `b` in `referenceOrder`, while `b` appears before `a` in `order`.
 *
 * When `referenceOrder` is omitted, defaults to ascending numeric order of elements in `order`.
 */
export function extractInversions(
  order: readonly number[],
  referenceOrder?: readonly number[],
): Array<[number, number]> {
  const ref = referenceOrder ?? [...order].sort((x, y) => x - y);
  const rank = buildRankMap(ref);
  const inversions: Array<[number, number]> = [];

  for (let i = 0; i < order.length; i += 1) {
    const left = order[i];
    if (left === undefined) continue;
    const leftRank = rank.get(left);
    if (leftRank === undefined) continue;

    for (let j = i + 1; j < order.length; j += 1) {
      const right = order[j];
      if (right === undefined) continue;
      const rightRank = rank.get(right);
      if (rightRank === undefined) continue;

      // In `order`, `left` comes before `right`, but in `ref`, `right` came before `left`.
      if (leftRank > rightRank) {
        inversions.push([right, left]);
      }
    }
  }

  inversions.sort((x, y) => {
    const rx0 = rank.get(x[0]) ?? x[0];
    const ry0 = rank.get(y[0]) ?? y[0];
    if (rx0 !== ry0) return rx0 - ry0;
    const rx1 = rank.get(x[1]) ?? x[1];
    const ry1 = rank.get(y[1]) ?? y[1];
    return rx1 - ry1;
  });

  return inversions;
}

/**
 * Constructs a valid topological schedule satisfying all edges in `graph` AND forcing
 * `b` before `a` for every inverted pair `[a, b]` in `inversions` (where `a` precedes `b`
 * in `referenceOrder`). Tie-breaks by ascending rank in `referenceOrder` to minimize
 * unintended inversions. Returns `null` if the inversion set contradicts the DAG.
 */
export function scheduleFromInversions(
  inversions: ReadonlyArray<readonly [number, number]>,
  graph: DependencyGraph,
  referenceOrder: readonly number[] = graph.referenceDeliveryOrder,
): number[] | null {
  const rank = buildRankMap(referenceOrder);
  const adj = new Map<number, Set<number>>();
  const inDegree = new Map<number, number>();

  for (const node of graph.nodes) {
    adj.set(node, new Set<number>());
    inDegree.set(node, 0);
  }

  const addEdge = (u: number, v: number): boolean => {
    const set = adj.get(u);
    if (!set || !inDegree.has(v)) {
      return false;
    }
    if (!set.has(v)) {
      set.add(v);
      inDegree.set(v, (inDegree.get(v) ?? 0) + 1);
    }
    return true;
  };

  for (const [u, targets] of graph.edges.entries()) {
    for (const v of targets) {
      addEdge(u, v);
    }
  }

  for (const [a, b] of inversions) {
    const rankA = rank.get(a);
    const rankB = rank.get(b);
    if (rankA === undefined || rankB === undefined || rankA >= rankB) {
      return null;
    }
    // Inversion (a, b) means b must be delivered before a.
    if (!addEdge(b, a)) {
      return null;
    }
  }

  const compareByRefAsc = (x: number, y: number): number =>
    (rank.get(x) ?? x) - (rank.get(y) ?? y);

  const available: number[] = [];
  for (const node of graph.nodes) {
    if ((inDegree.get(node) ?? 0) === 0) {
      available.push(node);
    }
  }
  available.sort(compareByRefAsc);

  const result: number[] = [];
  while (available.length > 0) {
    const current = available.shift();
    if (current === undefined) break;
    result.push(current);
    const neighbors = adj.get(current);
    if (!neighbors) continue;
    for (const next of neighbors) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        available.push(next);
        available.sort(compareByRefAsc);
      }
    }
  }

  if (result.length !== graph.nodes.length) {
    return null;
  }

  return result;
}

/**
 * Computes the maximally reversed valid topological schedule relative to `referenceOrder`
 * using Kahn's algorithm with descending reference-rank selection.
 */
export function computeMaximalReverseSchedule(
  graph: DependencyGraph,
  referenceOrder: readonly number[] = graph.referenceDeliveryOrder,
): number[] {
  const rank = buildRankMap(referenceOrder);
  const inDegree = new Map<number, number>();
  for (const node of graph.nodes) {
    inDegree.set(node, 0);
  }
  for (const targets of graph.edges.values()) {
    for (const target of targets) {
      inDegree.set(target, (inDegree.get(target) ?? 0) + 1);
    }
  }

  const compareByRefDesc = (x: number, y: number): number =>
    (rank.get(y) ?? y) - (rank.get(x) ?? x);

  const available: number[] = [];
  for (const node of graph.nodes) {
    if ((inDegree.get(node) ?? 0) === 0) {
      available.push(node);
    }
  }
  available.sort(compareByRefDesc);

  const result: number[] = [];
  while (available.length > 0) {
    const current = available.shift();
    if (current === undefined) break;
    result.push(current);
    const neighbors = graph.edges.get(current);
    if (!neighbors) continue;
    for (const next of neighbors) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        available.push(next);
        available.sort(compareByRefDesc);
      }
    }
  }

  return result;
}

/**
 * Generates a random valid topological schedule respecting all edges in `graph`
 * using randomized Kahn's algorithm.
 */
export function generateRandomValidSchedule(
  graph: DependencyGraph,
  rng: () => number,
): number[] {
  const inDegree = new Map<number, number>();
  for (const node of graph.nodes) {
    inDegree.set(node, 0);
  }
  for (const targets of graph.edges.values()) {
    for (const target of targets) {
      inDegree.set(target, (inDegree.get(target) ?? 0) + 1);
    }
  }

  const available: number[] = [];
  for (const node of graph.nodes) {
    if ((inDegree.get(node) ?? 0) === 0) {
      available.push(node);
    }
  }

  const result: number[] = [];
  while (available.length > 0) {
    const pickIdx = Math.floor(rng() * available.length);
    const [current] = available.splice(pickIdx, 1);
    if (current === undefined) break;
    result.push(current);
    const neighbors = graph.edges.get(current);
    if (!neighbors) continue;
    for (const next of neighbors) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        available.push(next);
      }
    }
  }

  return result;
}
