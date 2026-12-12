import type { ExplorationTelemetry, Journey } from '../contracts.js';
import {
  findReorderCandidates,
  isValidSchedule,
  scheduleFromInversions,
  type DependencyGraph,
} from './dependencyGraph.js';
import {
  DEFAULT_RISK_SCORING_WEIGHTS,
  generateReorderSchedules,
  scoreSchedule,
  type RiskScoringWeights,
  type ScoredSchedule,
} from './exploration.js';

export type AdaptiveOutcome = 'pass' | 'suspected' | 'confirmed' | 'inconclusive';

export interface AdaptiveDecisionRecord {
  step: number;
  selectedOrder: number[];
  score: number;
  source: ScoredSchedule['source'];
  outcome?: AdaptiveOutcome;
  neighborsAdded: number;
  boostedPairs: string[];
}

export interface AdaptiveQueueOptions {
  maxSchedules?: number;
  maxQueueSize?: number;
  maxNeighborsPerDivergence?: number;
  maxCandidatePairsToScore?: number;
  randomSeed?: number;
  weights?: Partial<RiskScoringWeights>;
  telemetryOut?: ExplorationTelemetry;
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/**
 * Bounded, deterministic, deduplicated priority queue for feedback-guided adaptive
 * schedule exploration (Phase 4).
 *
 * - Initializes from static risk-scored valid schedules.
 * - On `suspected` or `confirmed` outcomes, boosts priority of related queued schedules
 *   sharing inverted request pairs and enqueues bounded 1-inversion valid DAG neighbors.
 * - Never re-executes equivalent schedules (strict key deduplication).
 * - Never treats divergence as proof of incorrectness (scheduling signal only).
 */
export class AdaptiveScheduleQueue {
  private readonly journey: Journey;
  private readonly graph: DependencyGraph;
  private readonly weights: RiskScoringWeights;
  private readonly maxSchedules: number;
  private readonly maxQueueSize: number;
  private readonly maxNeighborsPerDivergence: number;
  private readonly candidates: Array<[number, number]>;
  private readonly seenKeys = new Set<string>();
  private readonly priorPairBoosts = new Map<string, number>();
  private readonly queue: ScoredSchedule[] = [];
  private readonly decisions: AdaptiveDecisionRecord[] = [];
  private readonly telemetryOut: ExplorationTelemetry | undefined;
  private poppedCount = 0;

  constructor(
    journey: Journey,
    graph: DependencyGraph,
    options: AdaptiveQueueOptions = {},
  ) {
    this.journey = journey;
    this.graph = graph;
    this.weights = {
      ...DEFAULT_RISK_SCORING_WEIGHTS,
      ...options.weights,
    };
    this.maxSchedules = options.maxSchedules ?? 20;
    this.maxQueueSize = options.maxQueueSize ?? Math.max(this.maxSchedules * 3, 40);
    this.maxNeighborsPerDivergence = options.maxNeighborsPerDivergence ?? 4;
    this.telemetryOut = options.telemetryOut;
    const allCandidates = findReorderCandidates(graph);
    const maxPairs = options.maxCandidatePairsToScore ?? 120;
    this.candidates =
      allCandidates.length > maxPairs
        ? allCandidates.slice(allCandidates.length - maxPairs)
        : allCandidates;

    this.seenKeys.add(graph.referenceDeliveryOrder.join(','));

    const initial = generateReorderSchedules(journey, graph, {
      strategy: 'risk-guided',
      maxReorderPerturbations: this.maxQueueSize,
      maxCandidatePairsToScore: maxPairs,
      randomSeed: options.randomSeed ?? 1337,
      weights: this.weights,
      ...(this.telemetryOut !== undefined ? { telemetryOut: this.telemetryOut } : {}),
    });

    for (const item of initial) {
      const key = item.deliveryOrder.join(',');
      if (!this.seenKeys.has(key)) {
        this.seenKeys.add(key);
        this.queue.push(item);
      }
    }
    if (this.telemetryOut) {
      this.telemetryOut.maxQueueSizeObserved = Math.max(
        this.telemetryOut.maxQueueSizeObserved,
        this.queue.length,
      );
    }
    this.sortQueue();
  }

  private sortQueue(): void {
    this.queue.sort((x, y) => {
      if (y.score !== x.score) return y.score - x.score;
      if (x.swaps.length !== y.swaps.length) return x.swaps.length - y.swaps.length;
      return x.deliveryOrder.join(',').localeCompare(y.deliveryOrder.join(','));
    });
  }

  public hasNext(): boolean {
    return this.poppedCount < this.maxSchedules && this.queue.length > 0;
  }

  public remainingBudget(): number {
    return Math.max(0, this.maxSchedules - this.poppedCount);
  }

  public pendingCount(): number {
    return Math.min(this.remainingBudget(), this.queue.length);
  }

  public popNext(): ScoredSchedule | undefined {
    if (!this.hasNext()) {
      return undefined;
    }
    const next = this.queue.shift();
    if (!next) {
      return undefined;
    }
    this.poppedCount += 1;
    this.decisions.push({
      step: this.poppedCount,
      selectedOrder: [...next.deliveryOrder],
      score: next.score,
      source: next.source,
      neighborsAdded: 0,
      boostedPairs: [],
    });
    return next;
  }

  /**
   * Feeds back the outcome of the most recently popped schedule, boosting related
   * schedules and enqueueing bounded valid 1-inversion neighbors when meaningful
   * divergence (`suspected` or `confirmed`) was observed.
   */
  public recordOutcome(schedule: ScoredSchedule, outcome: AdaptiveOutcome): void {
    const lastDecision = this.decisions[this.decisions.length - 1];
    if (lastDecision) {
      lastDecision.outcome = outcome;
    }

    if (outcome !== 'suspected' && outcome !== 'confirmed') {
      return;
    }

    const boostIncrement = outcome === 'confirmed' ? 1.5 : 1.0;
    const boostedPairs: string[] = [];

    for (const [a, b] of schedule.swaps) {
      const key = pairKey(a, b);
      const updated = Math.min(3.0, (this.priorPairBoosts.get(key) ?? 0) + boostIncrement);
      this.priorPairBoosts.set(key, updated);
      boostedPairs.push(key);
    }

    // Re-score remaining queued schedules with updated priorPairBoosts
    for (const item of this.queue) {
      const rescored = scoreSchedule(
        item.deliveryOrder,
        this.graph,
        this.journey,
        this.weights,
        this.priorPairBoosts,
      );
      item.score = rescored.score;
      item.breakdown = rescored.breakdown;
    }

    // Enqueue bounded 1-inversion valid neighbor schedules combining schedule.swaps + 1 candidate pair
    let neighborsAdded = 0;
    const existingPairs = new Set(schedule.swaps.map(([a, b]) => pairKey(a, b)));

    for (const cand of this.candidates) {
      if (
        neighborsAdded >= this.maxNeighborsPerDivergence ||
        this.queue.length >= this.maxQueueSize
      ) {
        break;
      }
      if (existingPairs.has(pairKey(cand[0], cand[1]))) {
        continue;
      }
      const expandedSwaps: Array<[number, number]> = [...schedule.swaps, cand];
      const neighborOrder = scheduleFromInversions(
        expandedSwaps,
        this.graph,
        this.graph.referenceDeliveryOrder,
      );
      if (!neighborOrder || !isValidSchedule(neighborOrder, this.graph)) {
        continue;
      }
      const key = neighborOrder.join(',');
      if (this.seenKeys.has(key)) {
        continue;
      }
      this.seenKeys.add(key);
      const scored = scoreSchedule(
        neighborOrder,
        this.graph,
        this.journey,
        this.weights,
        this.priorPairBoosts,
      );
      this.queue.push({
        deliveryOrder: neighborOrder,
        swaps: scored.swaps,
        score: scored.score,
        breakdown: scored.breakdown,
        source: 'adaptive-neighbor',
      });
      neighborsAdded += 1;
      if (this.telemetryOut) {
        this.telemetryOut.adaptiveNeighborsGenerated += 1;
        this.telemetryOut.maxQueueSizeObserved = Math.max(
          this.telemetryOut.maxQueueSizeObserved,
          this.queue.length,
        );
      }
    }

    this.sortQueue();

    if (lastDecision) {
      lastDecision.neighborsAdded = neighborsAdded;
      lastDecision.boostedPairs = boostedPairs;
    }
  }

  public getDecisions(): readonly AdaptiveDecisionRecord[] {
    return this.decisions;
  }
}
