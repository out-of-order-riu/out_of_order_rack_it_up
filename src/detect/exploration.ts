import type {
  ExplorationStrategy,
  ExplorationTelemetry,
  Journey,
  RequestEvent,
} from '../contracts.js';
import {
  computeMaximalReverseSchedule,
  extractInversions,
  findReorderCandidates,
  generateRandomValidSchedule,
  isValidSchedule,
  scheduleFromInversions,
  type DependencyGraph,
} from './dependencyGraph.js';
import { fingerprintRequestBody, normalizeRequestUrl } from './requestIdentity.js';

export interface RiskScoringWeights {
  /** Same normalized origin+pathname with differing query parameters (e.g. search/filter). */
  sameEndpointDifferentParams: number;
  /** Same normalized origin+pathname with differing request body fingerprints. */
  sameResourceDifferentPayload: number;
  /** Requests originating from the same action/selector or consecutive input steps. */
  sharedInitiatingInteraction: number;
  /** Overlapping read (GET) and write (POST/PUT/PATCH/DELETE). */
  overlappingReadWrite: number;
  /** Overlapping write-write mutations. */
  concurrentMutations: number;
  /** Weight multiplied by normalized lifetime overlap ratio in [0, 1]. */
  lifetimeOverlapRatio: number;
  /** Bonus when journey involves navigation context (click-then-navigate). */
  navigationContext: number;
  /** Adaptive feedback boost applied from prior diverging outcomes. */
  priorOutcomeBoost: number;
}

export const DEFAULT_RISK_SCORING_WEIGHTS: RiskScoringWeights = {
  sameEndpointDifferentParams: 4.0,
  sameResourceDifferentPayload: 4.5,
  sharedInitiatingInteraction: 2.5,
  overlappingReadWrite: 3.5,
  concurrentMutations: 4.0,
  lifetimeOverlapRatio: 2.0,
  navigationContext: 2.5,
  priorOutcomeBoost: 3.0,
};

export interface PairRiskBreakdown {
  pair: [number, number];
  score: number;
  signals: Record<string, number>;
}

export interface ScoredSchedule {
  deliveryOrder: number[];
  swaps: Array<[number, number]>;
  score: number;
  breakdown: PairRiskBreakdown[];
  source: 'pairwise' | 'reverse' | 'random' | 'adaptive-neighbor';
}

export interface ScheduleGenerationOptions {
  strategy?: ExplorationStrategy;
  maxReorderPerturbations?: number;
  maxRandomPermutations?: number;
  /** Hard bound on candidate pairs scored before schedule construction (default: 120). */
  maxCandidatePairsToScore?: number;
  randomSeed?: number;
  weights?: Partial<RiskScoringWeights>;
  priorPairBoosts?: ReadonlyMap<string, number>;
  /** Optional telemetry sink populated with bounded planning statistics. */
  telemetryOut?: ExplorationTelemetry;
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Mulberry32 deterministic PRNG in [0, 1). */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function splitOriginPathAndQuery(rawUrl: string): { basePath: string; query: string } {
  const normalized = normalizeRequestUrl(rawUrl);
  const qIdx = normalized.indexOf('?');
  if (qIdx < 0) {
    return { basePath: normalized, query: '' };
  }
  return {
    basePath: normalized.slice(0, qIdx),
    query: normalized.slice(qIdx + 1),
  };
}

function pairBoostKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/**
 * Computes an explainable, deterministic risk score for inverting request pair [a, b].
 * Note: Risk signals prioritize exploration order ONLY; they NEVER prove a race condition.
 */
export function scoreInvertedPair(
  a: RequestEvent,
  b: RequestEvent,
  journey: Journey,
  weights: RiskScoringWeights = DEFAULT_RISK_SCORING_WEIGHTS,
  priorPairBoosts?: ReadonlyMap<string, number>,
): PairRiskBreakdown {
  const signals: Record<string, number> = {};
  const urlA = splitOriginPathAndQuery(a.url);
  const urlB = splitOriginPathAndQuery(b.url);
  const samePath = urlA.basePath === urlB.basePath;

  if (samePath && urlA.query !== urlB.query) {
    signals['sameEndpointDifferentParams'] = weights.sameEndpointDifferentParams;
  }

  const fpA = a.requestBodyFingerprint ?? fingerprintRequestBody(a.requestBody);
  const fpB = b.requestBodyFingerprint ?? fingerprintRequestBody(b.requestBody);
  if (samePath && fpA !== undefined && fpB !== undefined && fpA !== fpB) {
    signals['sameResourceDifferentPayload'] = weights.sameResourceDifferentPayload;
  }

  const stepA = a.stepIndex !== undefined ? journey.steps[a.stepIndex] : undefined;
  const stepB = b.stepIndex !== undefined ? journey.steps[b.stepIndex] : undefined;
  const sameStepOrAction =
    (a.stepIndex !== undefined && a.stepIndex === b.stepIndex) ||
    (stepA?.actionId !== undefined && stepA.actionId === stepB?.actionId) ||
    (stepA?.selector !== undefined && stepA.selector === stepB?.selector);
  if (sameStepOrAction) {
    signals['sharedInitiatingInteraction'] = weights.sharedInitiatingInteraction;
  }

  const aMut = MUTATION_METHODS.has(a.method.toUpperCase());
  const bMut = MUTATION_METHODS.has(b.method.toUpperCase());
  if (aMut && bMut) {
    signals['concurrentMutations'] = weights.concurrentMutations;
  } else if (aMut !== bMut) {
    signals['overlappingReadWrite'] = weights.overlappingReadWrite;
  }

  const overlapStart = Math.max(a.sentAt, b.sentAt);
  const overlapEnd = Math.min(a.deliveredAt, b.deliveredAt);
  const overlapMs = Math.max(0, overlapEnd - overlapStart);
  const minDur = Math.max(1, Math.min(a.deliveredAt - a.sentAt, b.deliveredAt - b.sentAt));
  const ratio = Math.min(1, overlapMs / minDur);
  if (ratio > 0) {
    signals['lifetimeOverlapRatio'] = Number((ratio * weights.lifetimeOverlapRatio).toFixed(4));
  }

  if (journey.template === 'click-then-navigate') {
    signals['navigationContext'] = weights.navigationContext;
  }

  const priorBoost = priorPairBoosts?.get(pairBoostKey(a.index, b.index)) ?? 0;
  if (priorBoost > 0) {
    signals['priorOutcomeBoost'] = Number((priorBoost * weights.priorOutcomeBoost).toFixed(4));
  }

  const score = Number(
    Object.values(signals)
      .reduce((acc, v) => acc + v, 0)
      .toFixed(4),
  );

  return {
    pair: [a.index, b.index],
    score,
    signals,
  };
}

export function scoreSchedule(
  order: readonly number[],
  graph: DependencyGraph,
  journey: Journey,
  weights: RiskScoringWeights = DEFAULT_RISK_SCORING_WEIGHTS,
  priorPairBoosts?: ReadonlyMap<string, number>,
): { score: number; swaps: Array<[number, number]>; breakdown: PairRiskBreakdown[] } {
  const swaps = extractInversions(order, graph.referenceDeliveryOrder);
  const breakdown: PairRiskBreakdown[] = [];

  for (const [aIdx, bIdx] of swaps) {
    const evA = graph.eventsByIndex.get(aIdx);
    const evB = graph.eventsByIndex.get(bIdx);
    if (evA && evB) {
      breakdown.push(scoreInvertedPair(evA, evB, journey, weights, priorPairBoosts));
    }
  }

  if (breakdown.length === 0) {
    return { score: 0, swaps, breakdown };
  }

  const maxPair = Math.max(...breakdown.map((b) => b.score));
  const avgPair = breakdown.reduce((acc, b) => acc + b.score, 0) / breakdown.length;
  const parsimonyPenalty = Math.max(0, swaps.length - 1) * 0.05;
  const score = Number((maxPair + 0.5 * avgPair - parsimonyPenalty).toFixed(4));

  return { score, swaps, breakdown };
}

/**
 * Generates DAG-valid candidate reorder schedules with bounded planning work
 * (`maxCandidatePairsToScore`) and deterministic telemetry recording.
 */
export function generateReorderSchedules(
  journey: Journey,
  graph: DependencyGraph,
  options: ScheduleGenerationOptions = {},
): ScoredSchedule[] {
  const planStart = Date.now();
  const {
    strategy = 'pairwise',
    maxReorderPerturbations = 20,
    maxRandomPermutations = 5,
    maxCandidatePairsToScore = 120,
    randomSeed = 1337,
    weights: partialWeights,
    priorPairBoosts,
    telemetryOut,
  } = options;

  if (graph.timingIssues.length > 0 || maxReorderPerturbations <= 0) {
    return [];
  }

  const allCandidates = findReorderCandidates(graph);
  if (allCandidates.length === 0) {
    return [];
  }

  const weights: RiskScoringWeights = {
    ...DEFAULT_RISK_SCORING_WEIGHTS,
    ...partialWeights,
  };
  const refOrder = graph.referenceDeliveryOrder;
  const refKey = refOrder.join(',');
  const seen = new Set<string>([refKey]);
  const rng = createSeededRng(randomSeed);
  let schedulesScored = 0;

  const buildEntry = (
    order: number[],
    source: ScoredSchedule['source'],
  ): ScoredSchedule | null => {
    if (!isValidSchedule(order, graph)) return null;
    const key = order.join(',');
    if (seen.has(key)) return null;
    seen.add(key);
    schedulesScored += 1;
    const scored = scoreSchedule(order, graph, journey, weights, priorPairBoosts);
    return {
      deliveryOrder: order,
      swaps: scored.swaps,
      score: scored.score,
      breakdown: scored.breakdown,
      source,
    };
  };

  const recordTelemetry = (
    pairsScored: number,
    pairsPruned: number,
    emittedCount: number,
  ): void => {
    if (!telemetryOut) return;
    telemetryOut.candidatePairsGenerated += allCandidates.length;
    telemetryOut.candidatePairsScored += pairsScored;
    telemetryOut.candidatePairsPruned += pairsPruned;
    telemetryOut.schedulesScored += schedulesScored;
    telemetryOut.uniqueSchedulesExplored += emittedCount;
    telemetryOut.planningDurationMs += Date.now() - planStart;
  };

  // Strategy 1: Seeded random valid schedule generation
  if (strategy === 'random') {
    const out: ScoredSchedule[] = [];
    const maxAttempts = Math.max(maxReorderPerturbations * 12, 40);
    for (let i = 0; i < maxAttempts && out.length < maxReorderPerturbations; i += 1) {
      const rand = generateRandomValidSchedule(graph, rng);
      const entry = buildEntry(rand, 'random');
      if (entry) out.push(entry);
    }
    recordTelemetry(0, 0, out.length);
    return out;
  }

  // Strategy 2: Systematic pairwise inversion + maximal reverse (+ random if <= 6 candidates)
  if (strategy === 'pairwise') {
    const out: ScoredSchedule[] = [];
    for (const [a, b] of allCandidates) {
      if (out.length >= maxReorderPerturbations) break;
      const swapped = scheduleFromInversions([[a, b]], graph, refOrder);
      if (swapped) {
        const entry = buildEntry(swapped, 'pairwise');
        if (entry) out.push(entry);
      }
    }
    if (out.length < maxReorderPerturbations) {
      const reversed = computeMaximalReverseSchedule(graph, refOrder);
      const entry = buildEntry(reversed, 'reverse');
      if (entry) out.push(entry);
    }
    if (allCandidates.length <= 6 && out.length < maxReorderPerturbations) {
      let added = 0;
      for (
        let i = 0;
        i < maxRandomPermutations * 8 &&
        added < maxRandomPermutations &&
        out.length < maxReorderPerturbations;
        i += 1
      ) {
        const rand = generateRandomValidSchedule(graph, rng);
        const entry = buildEntry(rand, 'random');
        if (entry) {
          out.push(entry);
          added += 1;
        }
      }
    }
    recordTelemetry(0, 0, out.length);
    return out;
  }

  // Strategy 3 & 4 ('risk-guided' / initial pool for 'adaptive'):
  // Step A: Cheaply score bounded candidate pairs first (O(min(|E|, maxCandidatePairsToScore)))
  // so large 20+ request timelines never construct O(N^2) topological schedules!
  const boundedCandidates =
    allCandidates.length > maxCandidatePairsToScore
      ? allCandidates.slice(allCandidates.length - maxCandidatePairsToScore)
      : allCandidates;
  const pairsPruned = Math.max(0, allCandidates.length - boundedCandidates.length);

  const scoredPairs: PairRiskBreakdown[] = [];
  for (const [aIdx, bIdx] of boundedCandidates) {
    const evA = graph.eventsByIndex.get(aIdx);
    const evB = graph.eventsByIndex.get(bIdx);
    if (evA && evB) {
      scoredPairs.push(scoreInvertedPair(evA, evB, journey, weights, priorPairBoosts));
    }
  }
  scoredPairs.sort((x, y) => {
    if (y.score !== x.score) return y.score - x.score;
    if (x.pair[0] !== y.pair[0]) return x.pair[0] - y.pair[0];
    return x.pair[1] - y.pair[1];
  });

  // Step B: Construct schedules ONLY for the top bounded slice of pairs + maximal reverse + small random sample
  const topPairLimit = Math.min(scoredPairs.length, Math.max(maxReorderPerturbations * 2, 16));
  const pool: ScoredSchedule[] = [];
  for (let i = 0; i < topPairLimit; i += 1) {
    const p = scoredPairs[i];
    if (!p) continue;
    const swapped = scheduleFromInversions([p.pair], graph, refOrder);
    if (swapped) {
      const entry = buildEntry(swapped, 'pairwise');
      if (entry) pool.push(entry);
    }
  }

  const reversed = computeMaximalReverseSchedule(graph, refOrder);
  const revEntry = buildEntry(reversed, 'reverse');
  if (revEntry) pool.push(revEntry);

  const randomSampleTarget = Math.min(6, Math.max(maxRandomPermutations, 2));
  for (let i = 0; i < randomSampleTarget * 3; i += 1) {
    const rand = generateRandomValidSchedule(graph, rng);
    const entry = buildEntry(rand, 'random');
    if (entry) pool.push(entry);
  }

  pool.sort((x, y) => {
    if (y.score !== x.score) return y.score - x.score;
    if (x.swaps.length !== y.swaps.length) return x.swaps.length - y.swaps.length;
    return x.deliveryOrder.join(',').localeCompare(y.deliveryOrder.join(','));
  });

  const emitted = pool.slice(0, maxReorderPerturbations);
  recordTelemetry(scoredPairs.length, pairsPruned, emitted.length);
  return emitted;
}
