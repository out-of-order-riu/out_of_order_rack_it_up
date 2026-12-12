import type {
  ApplicationInvariant,
  ExecutionBudget,
  ExplorationStrategy,
  ExplorationTelemetry,
  ExploreResult,
  FindingType,
  InputOutputBinding,
  JourneyExecutor,
} from '../../src/contracts.js';
import type { ComparisonResult } from '../../src/detect/compare.js';

export type GroundTruthOutcome = 'bug' | 'no-bug' | 'inconclusive';

export type BenchmarkTrack = 'unassisted-black-box' | 'invariant-assisted';

export interface RaceBenchScenario {
  id: string;
  name: string;
  category:
    | 'stale-response'
    | 'payload-race'
    | 'http-failure'
    | 'duplicate-mutation'
    | 'hung-request'
    | 'navigation-race'
    | 'noise-and-semantic'
    | 'execution-validity'
    | 'multi-request-exploration';
  groundTruth: GroundTruthOutcome;
  expectedFindingType?: FindingType;
  /** Number of distinct expected bugs in this scenario (default: 1 when groundTruth === 'bug'). */
  expectedBugCount?: number;
  explore: ExploreResult;
  includeStretch?: boolean;
  invariants?: readonly ApplicationInvariant<ComparisonResult>[];
  inputOutputBindings?: readonly InputOutputBinding[];
  createExecutor: () => JourneyExecutor;
}

export type ScenarioVerdictBucket =
  | 'TP'
  | 'FP'
  | 'TN'
  | 'FN'
  | 'INCONCLUSIVE_EXPECTED'
  | 'INCONCLUSIVE_UNEXPECTED';

export interface ScenarioBenchmarkResult {
  scenarioId: string;
  name: string;
  category: RaceBenchScenario['category'];
  groundTruth: GroundTruthOutcome;
  expectedFindingType?: FindingType;
  bucket: ScenarioVerdictBucket;
  confirmedFindings: number;
  suspectedFindings: number;
  flakyFindings: number;
  inconclusiveExperiments: number;
  confirmedTypes: FindingType[];
  suspectedTypes: FindingType[];
  /** Finding-level accounting for this scenario. */
  findingTp: number;
  findingFp: number;
  extraUnexpectedFindings: number;
  /** Exact phase breakdown of executions. */
  experimentsExecuted: number;
  baselineExecutions: number;
  explorationExecutions: number;
  minimizationExecutions: number;
  confirmationExecutions: number;
  /** Event-time discovery counters (recorded at exact event time, NOT post-scan). */
  experimentsToFirstSuspected: number | null;
  experimentsToFirstInvariantViolation: number | null;
  experimentsToFirstConfirmed: number | null;
  reproductionRate: number | null;
  minimizationEffectiveness: number | null;
  durationMs: number;
}

export interface RaceBenchMetrics {
  /** Scenario-level confusion matrix. */
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  expectedInconclusive: number;
  unexpectedInconclusive: number;
  /** Scenario-level precision: TP / (TP + FP), or null when denominator is 0. */
  precision: number | null;
  /** Scenario-level recall: TP / (TP + FN), or null when denominator is 0. */
  recall: number | null;
  /** Scenario-level FPR: FP / (FP + TN), or null when denominator is 0. */
  falsePositiveRate: number | null;
  /** Finding-level precision metrics (separates scenario detection from extra spurious findings). */
  findingTp: number;
  findingFp: number;
  extraUnexpectedFindings: number;
  findingPrecision: number | null;
  /** Suspected findings broken down by scenario ground truth (finding counts). */
  totalSuspectedFindings: number;
  suspectedOnBugScenarios: number;
  suspectedOnNoBugScenarios: number;
  suspectedOnInconclusiveScenarios: number;
  /** Unique ground-truth bug scenario coverage (distinct from total finding counts). */
  totalBugScenarios: number;
  uniqueBugScenariosWithConfirmed: number;
  uniqueBugScenariosWithSuspected: number;
  uniqueBugScenariosCovered: number;
  /** uniqueBugScenariosWithSuspected / totalBugScenarios, or null when denominator is 0. */
  scenarioSuspectedRecall: number | null;
  /** uniqueBugScenariosCovered / totalBugScenarios (confirmed OR suspected), or null when 0. */
  combinedScenarioCoverage: number | null;
  totalConfirmedFindings: number;
  totalFlakyFindings: number;
  totalInconclusiveExperiments: number;
  inconclusiveRate: number | null;
  totalExperimentsExecuted: number;
  totalBaselineExecutions: number;
  totalExplorationExecutions: number;
  totalMinimizationExecutions: number;
  totalConfirmationExecutions: number;
  avgExperimentsToFirstSuspected: number | null;
  avgExperimentsToFirstInvariantViolation: number | null;
  avgExperimentsToFirstConfirmed: number | null;
  avgReproductionRate: number | null;
  avgMinimizationEffectiveness: number | null;
  explorationTelemetry: ExplorationTelemetry;
  totalDurationMs: number;
}

export interface RaceBenchRunReport {
  track: BenchmarkTrack;
  strategy: ExplorationStrategy;
  seed: number;
  budget: ExecutionBudget;
  metrics: RaceBenchMetrics;
  scenarios: ScenarioBenchmarkResult[];
}

export function safeRatio(numerator: number, denominator: number): number | null {
  if (denominator <= 0 || !Number.isFinite(numerator) || !Number.isFinite(denominator)) {
    return null;
  }
  return numerator / denominator;
}
