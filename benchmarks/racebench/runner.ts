import type {
  EngineEvent,
  ExecutionBudget,
  ExplorationStrategy,
  ExplorationTelemetry,
  ExploreResult,
} from '../../src/contracts.js';
import { runDetectionEngine } from '../../src/detect/engine.js';
import {
  safeRatio,
  type BenchmarkTrack,
  type RaceBenchMetrics,
  type RaceBenchRunReport,
  type RaceBenchScenario,
  type ScenarioBenchmarkResult,
  type ScenarioVerdictBucket,
} from './types.js';

export interface RunBenchmarkOptions {
  track?: BenchmarkTrack;
  strategy?: ExplorationStrategy;
  seed?: number;
  budget?: ExecutionBudget;
  scenarios?: readonly RaceBenchScenario[];
}

function averageOrNull(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return sum / values.length;
}

function stripSemanticContractsForBlackBox(explore: ExploreResult): ExploreResult {
  return {
    ...explore,
    actions: explore.actions.map((a) => {
      const { mutationSemantics: _drop, ...rest } = a;
      return rest;
    }),
  };
}

/**
 * Executes RaceBench under a specified track (`unassisted-black-box` vs `invariant-assisted`),
 * exploration strategy, seed, and execution budget.
 *
 * Uses `EngineOptions.onEvent` to capture exact event-time discovery counts
 * (`experimentsToFirstSuspected`, `experimentsToFirstInvariantViolation`,
 * `experimentsToFirstConfirmed`) rather than post-scan totals.
 */
export async function runRaceBench(
  allScenarios: readonly RaceBenchScenario[],
  options: RunBenchmarkOptions = {},
): Promise<RaceBenchRunReport> {
  const track: BenchmarkTrack = options.track ?? 'invariant-assisted';
  const strategy: ExplorationStrategy = options.strategy ?? 'pairwise';
  const seed = options.seed ?? 1337;
  const budget: ExecutionBudget = {
    baselineCount: 3,
    confirmRuns: 3,
    maxReorderExperiments: 20,
    maxFaultExperiments: 16,
    maxMinimizationEvaluations: 25,
    maxTotalExperiments: 200,
    ...options.budget,
  };

  const selected = options.scenarios ?? allScenarios;
  const scenarioResults: ScenarioBenchmarkResult[] = [];
  const benchStart = Date.now();

  const aggregateTelemetry: ExplorationTelemetry = {
    candidatePairsGenerated: 0,
    candidatePairsScored: 0,
    candidatePairsPruned: 0,
    schedulesScored: 0,
    uniqueSchedulesExplored: 0,
    adaptiveNeighborsGenerated: 0,
    maxQueueSizeObserved: 0,
    planningDurationMs: 0,
  };

  for (const scenario of selected) {
    const start = Date.now();
    const rawExecutor = scenario.createExecutor();

    // Capture exact event-time counters via EngineEvent callback
    let experimentsToFirstSuspected: number | null = null;
    let experimentsToFirstInvariantViolation: number | null = null;
    let experimentsToFirstConfirmed: number | null = null;

    const handleEvent = (ev: EngineEvent): void => {
      if (ev.kind === 'suspected-divergence' && experimentsToFirstSuspected === null) {
        experimentsToFirstSuspected = ev.totalExperiments;
      } else if (ev.kind === 'invariant-violation' && experimentsToFirstInvariantViolation === null) {
        experimentsToFirstInvariantViolation = ev.totalExperiments;
      } else if (ev.kind === 'confirmed-finding' && experimentsToFirstConfirmed === null) {
        if (
          scenario.groundTruth === 'bug' &&
          (scenario.expectedFindingType === undefined ||
            ev.findingType === scenario.expectedFindingType)
        ) {
          experimentsToFirstConfirmed = ev.totalExperiments;
        }
      }
    };

    const exploreInput =
      track === 'unassisted-black-box'
        ? stripSemanticContractsForBlackBox(scenario.explore)
        : scenario.explore;

    const report = await runDetectionEngine(exploreInput, rawExecutor, {
      budget,
      safetyPolicy: {
        allowMutations: true,
        environment: 'mock-synthetic',
        isolationVerified: true,
      },
      includeStretch: scenario.includeStretch ?? false,
      ...(track === 'invariant-assisted' && scenario.invariants !== undefined
        ? { invariants: scenario.invariants }
        : {}),
      ...(track === 'invariant-assisted' && scenario.inputOutputBindings !== undefined
        ? { inputOutputBindings: scenario.inputOutputBindings }
        : {}),
      explorationStrategy: strategy,
      randomSeed: seed,
      onEvent: handleEvent,
    });

    // Accumulate bounded exploration telemetry
    const tel = report.explorationTelemetry;
    aggregateTelemetry.candidatePairsGenerated += tel.candidatePairsGenerated;
    aggregateTelemetry.candidatePairsScored += tel.candidatePairsScored;
    aggregateTelemetry.candidatePairsPruned += tel.candidatePairsPruned;
    aggregateTelemetry.schedulesScored += tel.schedulesScored;
    aggregateTelemetry.uniqueSchedulesExplored += tel.uniqueSchedulesExplored;
    aggregateTelemetry.adaptiveNeighborsGenerated += tel.adaptiveNeighborsGenerated;
    aggregateTelemetry.maxQueueSizeObserved = Math.max(
      aggregateTelemetry.maxQueueSizeObserved,
      tel.maxQueueSizeObserved,
    );
    aggregateTelemetry.planningDurationMs += tel.planningDurationMs;

    const confirmedCount = report.confirmedFindings.length;
    const suspectedCount = report.suspectedFindings.length;
    const flakyCount = report.flakyFindings.length;
    const inconclusiveCount = report.inconclusiveExperiments.length;
    const confirmedTypes = report.confirmedFindings.map((f) => f.type);
    const suspectedTypes = report.suspectedFindings.map((f) => f.type);
    const coverage = report.coverage?.journeys;
    const hasCompletedCheck = coverage?.some((journey) =>
      journey.completedComparisons > 0 || journey.passedBaselineChecks > 0) === true;
    // Preflight can produce the expected coverage gap without attempting an invalid replay.
    const hasInconclusiveEvidence = inconclusiveCount > 0 ||
      coverage?.some((journey) => journey.ineligiblePerturbations > 0) === true;

    // Strict scenario-level AND finding-level confusion-matrix accounting
    let bucket: ScenarioVerdictBucket;
    let findingTp = 0;
    let findingFp = 0;
    let extraUnexpectedFindings = 0;

    if (scenario.groundTruth === 'bug') {
      const expectedType = scenario.expectedFindingType;
      const matchingFindings =
        expectedType === undefined
          ? confirmedCount
          : confirmedTypes.filter((t) => t === expectedType).length;
      const unrelatedFindings = confirmedCount - matchingFindings;
      const maxExpectedCount = scenario.expectedBugCount ?? 1;

      if (matchingFindings > 0) {
        bucket = 'TP';
        findingTp = Math.min(matchingFindings, maxExpectedCount);
        const excessMatching = Math.max(0, matchingFindings - maxExpectedCount);
        extraUnexpectedFindings = unrelatedFindings + excessMatching;
        findingFp = extraUnexpectedFindings;
      } else {
        bucket = 'FN';
        extraUnexpectedFindings = unrelatedFindings;
        findingFp = unrelatedFindings;
      }
    } else if (scenario.groundTruth === 'no-bug') {
      if (confirmedCount > 0) {
        bucket = 'FP';
        findingFp = confirmedCount;
        extraUnexpectedFindings = confirmedCount;
      } else if (
        !hasCompletedCheck || coverage.some((journey) => journey.unresolvedConfirmations > 0)
      ) {
        // A correct scenario with no valid completed experiments MUST NOT count as TN!
        bucket = 'INCONCLUSIVE_UNEXPECTED';
      } else {
        bucket = 'TN';
      }
    } else {
      // groundTruth === 'inconclusive'
      if (confirmedCount > 0) {
        bucket = 'FP';
        findingFp = confirmedCount;
        extraUnexpectedFindings = confirmedCount;
      } else if (hasInconclusiveEvidence) {
        bucket = 'INCONCLUSIVE_EXPECTED';
      } else {
        bucket = 'INCONCLUSIVE_UNEXPECTED';
      }
    }

    const reproNumerator =
      report.confirmedFindings.reduce((acc, f) => acc + f.reproductions.passed, 0) +
      report.flakyFindings.reduce((acc, f) => acc + f.passed, 0);
    const reproDenominator =
      report.confirmedFindings.reduce((acc, f) => acc + f.reproductions.total, 0) +
      report.flakyFindings.reduce((acc, f) => acc + f.total, 0);
    const reproductionRate = safeRatio(reproNumerator, reproDenominator);

    const minRatios: number[] = [];
    for (const f of report.confirmedFindings) {
      if (
        f.failingOrder.kind === 'reorder' &&
        f.originalPerturbation?.kind === 'reorder'
      ) {
        const origSwaps = f.originalPerturbation.swaps?.length ?? 0;
        const minSwaps = f.failingOrder.swaps?.length ?? 0;
        if (origSwaps > 0) {
          minRatios.push(Math.max(0, (origSwaps - minSwaps) / origSwaps));
        }
      }
    }

    scenarioResults.push({
      scenarioId: scenario.id,
      name: scenario.name,
      category: scenario.category,
      groundTruth: scenario.groundTruth,
      ...(scenario.expectedFindingType !== undefined
        ? { expectedFindingType: scenario.expectedFindingType }
        : {}),
      bucket,
      confirmedFindings: confirmedCount,
      suspectedFindings: suspectedCount,
      flakyFindings: flakyCount,
      inconclusiveExperiments: inconclusiveCount,
      confirmedTypes,
      suspectedTypes,
      findingTp,
      findingFp,
      extraUnexpectedFindings,
      experimentsExecuted: report.budgetReport.usage.totalExperiments,
      baselineExecutions: report.budgetReport.usage.baselineRuns,
      explorationExecutions: report.budgetReport.usage.perturbationRuns,
      minimizationExecutions: report.budgetReport.usage.minimizationEvaluations,
      confirmationExecutions: report.budgetReport.usage.confirmationRuns,
      experimentsToFirstSuspected,
      experimentsToFirstInvariantViolation,
      experimentsToFirstConfirmed,
      reproductionRate,
      minimizationEffectiveness: averageOrNull(minRatios),
      durationMs: Date.now() - start,
    });
  }

  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let expectedInconclusive = 0;
  let unexpectedInconclusive = 0;
  let findingTp = 0;
  let findingFp = 0;
  let extraUnexpectedFindings = 0;
  let suspectedOnBugScenarios = 0;
  let suspectedOnNoBugScenarios = 0;
  let suspectedOnInconclusiveScenarios = 0;
  let totalBugScenarios = 0;
  let uniqueBugScenariosWithConfirmed = 0;
  let uniqueBugScenariosWithSuspected = 0;
  let uniqueBugScenariosCovered = 0;

  for (const r of scenarioResults) {
    if (r.bucket === 'TP') tp += 1;
    else if (r.bucket === 'FP') fp += 1;
    else if (r.bucket === 'TN') tn += 1;
    else if (r.bucket === 'FN') fn += 1;
    else if (r.bucket === 'INCONCLUSIVE_EXPECTED') expectedInconclusive += 1;
    else unexpectedInconclusive += 1;

    findingTp += r.findingTp;
    findingFp += r.findingFp;
    extraUnexpectedFindings += r.extraUnexpectedFindings;

    if (r.groundTruth === 'bug') {
      totalBugScenarios += 1;
      suspectedOnBugScenarios += r.suspectedFindings;
      const hasConfirmed = r.bucket === 'TP';
      const hasSuspected = r.suspectedFindings > 0;
      if (hasConfirmed) uniqueBugScenariosWithConfirmed += 1;
      if (hasSuspected) uniqueBugScenariosWithSuspected += 1;
      if (hasConfirmed || hasSuspected) uniqueBugScenariosCovered += 1;
    } else if (r.groundTruth === 'no-bug') {
      suspectedOnNoBugScenarios += r.suspectedFindings;
    } else {
      suspectedOnInconclusiveScenarios += r.suspectedFindings;
    }
  }

  const firstSuspectedVals = scenarioResults
    .map((r) => r.experimentsToFirstSuspected)
    .filter((v): v is number => v !== null);
  const firstInvVals = scenarioResults
    .map((r) => r.experimentsToFirstInvariantViolation)
    .filter((v): v is number => v !== null);
  const firstConfirmedVals = scenarioResults
    .map((r) => r.experimentsToFirstConfirmed)
    .filter((v): v is number => v !== null);
  const reproVals = scenarioResults
    .map((r) => r.reproductionRate)
    .filter((v): v is number => v !== null);
  const minVals = scenarioResults
    .map((r) => r.minimizationEffectiveness)
    .filter((v): v is number => v !== null);

  const totalExperimentsExecuted = scenarioResults.reduce(
    (s, r) => s + r.experimentsExecuted,
    0,
  );
  const totalInconclusiveExperiments = scenarioResults.reduce(
    (s, r) => s + r.inconclusiveExperiments,
    0,
  );

  const metrics: RaceBenchMetrics = {
    tp,
    fp,
    tn,
    fn,
    expectedInconclusive,
    unexpectedInconclusive,
    precision: safeRatio(tp, tp + fp),
    recall: safeRatio(tp, tp + fn),
    falsePositiveRate: safeRatio(fp, fp + tn),
    findingTp,
    findingFp,
    extraUnexpectedFindings,
    findingPrecision: safeRatio(findingTp, findingTp + findingFp),
    totalSuspectedFindings:
      suspectedOnBugScenarios + suspectedOnNoBugScenarios + suspectedOnInconclusiveScenarios,
    suspectedOnBugScenarios,
    suspectedOnNoBugScenarios,
    suspectedOnInconclusiveScenarios,
    totalBugScenarios,
    uniqueBugScenariosWithConfirmed,
    uniqueBugScenariosWithSuspected,
    uniqueBugScenariosCovered,
    scenarioSuspectedRecall: safeRatio(uniqueBugScenariosWithSuspected, totalBugScenarios),
    combinedScenarioCoverage: safeRatio(uniqueBugScenariosCovered, totalBugScenarios),
    totalConfirmedFindings: scenarioResults.reduce((s, r) => s + r.confirmedFindings, 0),
    totalFlakyFindings: scenarioResults.reduce((s, r) => s + r.flakyFindings, 0),
    totalInconclusiveExperiments,
    inconclusiveRate: safeRatio(totalInconclusiveExperiments, totalExperimentsExecuted),
    totalExperimentsExecuted,
    totalBaselineExecutions: scenarioResults.reduce((s, r) => s + r.baselineExecutions, 0),
    totalExplorationExecutions: scenarioResults.reduce((s, r) => s + r.explorationExecutions, 0),
    totalMinimizationExecutions: scenarioResults.reduce((s, r) => s + r.minimizationExecutions, 0),
    totalConfirmationExecutions: scenarioResults.reduce((s, r) => s + r.confirmationExecutions, 0),
    avgExperimentsToFirstSuspected: averageOrNull(firstSuspectedVals),
    avgExperimentsToFirstInvariantViolation: averageOrNull(firstInvVals),
    avgExperimentsToFirstConfirmed: averageOrNull(firstConfirmedVals),
    avgReproductionRate: averageOrNull(reproVals),
    avgMinimizationEffectiveness: averageOrNull(minVals),
    explorationTelemetry: aggregateTelemetry,
    totalDurationMs: Date.now() - benchStart,
  };

  return {
    track,
    strategy,
    seed,
    budget,
    metrics,
    scenarios: scenarioResults,
  };
}
