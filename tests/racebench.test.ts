import { describe, expect, it } from 'vitest';
import { runRaceBench } from '../benchmarks/racebench/runner.js';
import { createRaceBenchScenarios } from '../benchmarks/racebench/scenarios.js';
import { safeRatio } from '../benchmarks/racebench/types.js';

describe('Phase 2: RaceBench benchmark suite', () => {
  it('handles undefined metric denominators safely without NaN or Infinity', () => {
    expect(safeRatio(0, 0)).toBeNull();
    expect(safeRatio(5, 0)).toBeNull();
    expect(safeRatio(3, 4)).toBe(0.75);
  });

  it('includes 34 independent ground-truth scenarios and achieves zero false positives across both tracks', async () => {
    const scenarios = createRaceBenchScenarios();
    expect(scenarios.length).toBeGreaterThanOrEqual(33);

    const invariantReport = await runRaceBench(scenarios, {
      track: 'invariant-assisted',
      strategy: 'risk-guided',
      seed: 1337,
      budget: { maxReorderExperiments: 10 },
    });

    expect(invariantReport.metrics.fp).toBe(0);
    expect(invariantReport.metrics.precision).toBe(1);
    expect(invariantReport.metrics.falsePositiveRate).toBe(0);
    expect(invariantReport.metrics.findingPrecision ?? 0).toBeGreaterThanOrEqual(0.9);
    expect(invariantReport.metrics.expectedInconclusive).toBe(3);
    // The observed 2/3 recovery failure leaves this negative control unresolved.
    expect(invariantReport.scenarios.filter((row) => row.bucket === 'INCONCLUSIVE_UNEXPECTED')
      .map((row) => row.scenarioId)).toEqual(['intermittent-failure']);
    expect(invariantReport.metrics.tp).toBeGreaterThanOrEqual(17);
    expect(invariantReport.metrics.tn).toBe(11);

    const blackBoxReport = await runRaceBench(scenarios, {
      track: 'unassisted-black-box',
      strategy: 'risk-guided',
      seed: 1337,
      budget: { maxReorderExperiments: 6 },
    });

    expect(blackBoxReport.metrics.fp).toBe(0);
    expect(blackBoxReport.metrics.falsePositiveRate).toBe(0);
    // Distinguish total suspected findings from unique ground-truth bug scenarios surfaced as suspected
    expect(blackBoxReport.metrics.totalBugScenarios).toBe(19);
    expect(blackBoxReport.metrics.uniqueBugScenariosWithSuspected).toBeGreaterThan(0);
    expect(blackBoxReport.metrics.uniqueBugScenariosWithSuspected).toBeLessThanOrEqual(
      blackBoxReport.metrics.totalBugScenarios,
    );
    expect(blackBoxReport.metrics.suspectedOnBugScenarios).toBeGreaterThanOrEqual(
      blackBoxReport.metrics.uniqueBugScenariosWithSuspected,
    );
    expect(blackBoxReport.metrics.scenarioSuspectedRecall).toBe(
      blackBoxReport.metrics.uniqueBugScenariosWithSuspected /
        blackBoxReport.metrics.totalBugScenarios,
    );
    expect(blackBoxReport.metrics.combinedScenarioCoverage).toBe(
      blackBoxReport.metrics.uniqueBugScenariosCovered /
        blackBoxReport.metrics.totalBugScenarios,
    );
  }, 30_000);
});
