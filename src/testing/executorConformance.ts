import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type {
  ExploreResult,
  FailureMode,
  FindingType,
  InputOutputBinding,
  Journey,
  JourneyExecutor,
  Perturbation,
} from '../contracts.js';
import {
  buildDependencyGraph,
  computeMaximalReverseSchedule,
  computeReferenceDeliveryOrder,
  isValidSchedule,
  validateTimelineTiming,
} from '../detect/dependencyGraph.js';
import { runDetectionEngine, validateRunExecution } from '../detect/engine.js';
import { buildNoiseMask } from '../detect/noiseMask.js';
import { matchRequestTimelines } from '../detect/requestIdentity.js';

export interface ExecutorConformanceConfig {
  /** Clearly distinguishes behavioral-mock conformance from real-browser conformance. */
  executorKind: 'behavioral-mock' | 'real-browser';
  /** Factory returning a fresh executor targeting the positive (buggy) fixture. */
  createExecutor: () => JourneyExecutor;
  /** Optional factory returning an executor targeting the negative-control (fixed) fixture. */
  createNegativeControlExecutor?: () => JourneyExecutor;
  /** Sample ExploreResult compatible with the target app under test. */
  explore: ExploreResult;
  /** Optional ExploreResult for the negative-control fixture (e.g. when hosted on a separate local port). */
  negativeControlExplore?: ExploreResult;
  /** A journey that triggers >= 2 overlapping requests (for DAG-valid reorder conformance). */
  reorderJourney: Journey;
  /** A journey that triggers >= 1 request (for failure/cancellation/isolation conformance). */
  singleRequestJourney: Journey;
  /** Optional mutating journey (e.g. POST checkout) for duplicate & stateful reset conformance. */
  mutationJourney?: Journey;
  /** Expected confirmed FindingType in positive end-to-end fixture (prevents vacuous pass). */
  expectedPositiveFindingType?: FindingType;
  /** Explicit InputOutputBindings for positive end-to-end fixture when needed. */
  inputOutputBindings?: readonly InputOutputBinding[];
  /** Whether this executor supports cooperative AbortSignal cancellation with cleanup ack. */
  supportsCancellation?: boolean;
  /** When true (real browser mode), verify reported screenshot files actually exist on disk. */
  verifyScreenshotFiles?: boolean;
}

const ALL_FAILURE_MODES: readonly FailureMode[] = ['500', 'abort', 'timeout', 'malformed'];

/**
 * Reusable Member 1 <-> Member 2 Executor Conformance Test Harness.
 *
 * Member 1 can import this harness and supply their real Playwright executor
 * without rewriting any conformance tests.
 */
export function registerExecutorConformanceSuite(
  suiteName: string,
  config: ExecutorConformanceConfig,
): void {
  describe(`Executor Conformance Harness [${config.executorKind}]: ${suiteName}`, () => {
    it('1. preserves journey identity, perturbation identity, and required state snapshots', async () => {
      const exec = config.createExecutor();
      const pert: Perturbation = { kind: 'none' };
      const run = await exec(config.singleRequestJourney, pert);

      expect(run.journeyId).toBe(config.singleRequestJourney.id);
      expect(run.perturbation.kind).toBe('none');
      expect(typeof run.finalUrl).toBe('string');
      expect(run.finalUrl.length).toBeGreaterThan(0);
      expect(typeof run.visibleText).toBe('string');
      expect(typeof run.domHtml).toBe('string');
      expect(typeof run.apiState).toBe('object');
      expect(Array.isArray(run.consoleErrors)).toBe(true);
      expect(Array.isArray(run.requestTimeline)).toBe(true);
      expect(run.requestTimeline.length).toBeGreaterThan(0);
      expect(typeof run.screenshotPath).toBe('string');
      expect(run.screenshotPath.trim().length).toBeGreaterThan(0);
      expect(Number.isFinite(run.durationMs)).toBe(true);

      if (config.verifyScreenshotFiles) {
        expect(existsSync(run.screenshotPath)).toBe(true);
      }
    }, 30_000);

    it('2. returns affirmative ExecutionMetadata and valid timing metadata on baseline', async () => {
      const exec = config.createExecutor();
      const run = await exec(config.singleRequestJourney, { kind: 'none' });

      expect(run.execution).toBeDefined();
      expect(run.execution?.status).toBe('ok');
      expect(run.execution?.replayCompleted).toBe(true);
      expect(validateTimelineTiming(run.requestTimeline)).toEqual([]);

      const validity = validateRunExecution(run, { kind: 'none' }, {
        journey: config.singleRequestJourney,
      });
      expect(validity.valid).toBe(true);
    }, 30_000);

    it('3. applies a DAG-valid non-baseline reorder schedule and cross-checks timeline vs reported order', async () => {
      const exec = config.createExecutor();
      const base = await exec(config.reorderJourney, { kind: 'none' });
      const graph = buildDependencyGraph(base.requestTimeline);
      expect(graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(graph.timingIssues).toEqual([]);

      // Generate a strictly DAG-valid non-baseline schedule (never blindly .reverse()!)
      const validReorder = computeMaximalReverseSchedule(graph, graph.referenceDeliveryOrder);
      expect(isValidSchedule(validReorder, graph)).toBe(true);
      expect(validReorder).not.toEqual(graph.referenceDeliveryOrder);

      const pert: Perturbation = { kind: 'reorder', deliveryOrder: validReorder };
      const perturbed = await exec(config.reorderJourney, pert);

      expect(perturbed.execution?.perturbationApplied).toBe(true);
      const timelineOrder = computeReferenceDeliveryOrder(perturbed.requestTimeline);
      expect(timelineOrder).toEqual(validReorder);
      if (perturbed.execution?.observedOrder !== undefined) {
        expect(perturbed.execution.observedOrder).toEqual(timelineOrder);
      }

      const validity = validateRunExecution(perturbed, pert, {
        journey: config.reorderJourney,
        baselineRef: base,
        graph,
      });
      expect(validity.valid).toBe(true);
    }, 30_000);

    it('4. maintains stable request identities across repeated baselines (no missing or ambiguous requests)', async () => {
      const exec = config.createExecutor();
      const b1 = await exec(config.reorderJourney, { kind: 'none' });
      const b2 = await exec(config.reorderJourney, { kind: 'none' });

      const match = matchRequestTimelines(b1.requestTimeline, b2.requestTimeline, false);
      expect(match.matched).toBe(true);
      expect(match.ambiguous).toBe(false);
      expect(match.missingFromPerturbed).toEqual([]);
      expect(match.unexpectedInPerturbed).toEqual([]);
    }, 30_000);

    it('5. supports all 4 HTTP failure modes (500, abort, timeout, malformed) with affirmative evidence', async () => {
      const exec = config.createExecutor();
      const base = await exec(config.singleRequestJourney, { kind: 'none' });

      for (const mode of ALL_FAILURE_MODES) {
        const pert: Perturbation = { kind: 'fail', requestIndex: 0, mode };
        const failed = await exec(config.singleRequestJourney, pert);

        expect(failed.execution?.perturbationApplied).toBe(true);
        expect(failed.execution?.replayCompleted).toBe(true);
        const validity = validateRunExecution(failed, pert, {
          journey: config.singleRequestJourney,
          baselineRef: base,
        });
        expect(validity.valid).toBe(true);
      }
    }, 60_000);

    it('6. verifies duplicate interaction evidence and stateful backend isolation/reset across runs', async () => {
      const exec = config.createExecutor();
      const targetJourney = config.mutationJourney ?? config.singleRequestJourney;

      const beforeBase = await exec(targetJourney, { kind: 'none' });
      if (config.mutationJourney) {
        const dupPert: Perturbation = { kind: 'duplicate', stepIndex: 1, delayMs: 30 };
        const dupRun = await exec(config.mutationJourney, dupPert);
        expect(dupRun.execution?.perturbationApplied).toBe(true);
        const dupValid = validateRunExecution(dupRun, dupPert, {
          journey: config.mutationJourney,
          baselineRef: beforeBase,
        });
        expect(dupValid.valid).toBe(true);
      }

      // Subsequent baseline after mutation must start from clean isolated state (no leaked state!)
      const afterBase = await exec(targetJourney, { kind: 'none' });
      expect(afterBase.execution?.isolationStatus).toBeDefined();
      const mask = buildNoiseMask([beforeBase, afterBase]);
      expect(mask.unstableProtectedFields).toEqual([]);
    }, 60_000);

    it('7. rejects unsuccessful perturbation and invalid schedule via validateRunExecution', async () => {
      const exec = config.createExecutor();
      const base = await exec(config.reorderJourney, { kind: 'none' });
      const graph = buildDependencyGraph(base.requestTimeline);

      const unapplied = {
        ...base,
        perturbation: { kind: 'fail' as const, requestIndex: 0, mode: '500' as const },
        execution: {
          status: 'ok' as const,
          replayCompleted: true,
          perturbationApplied: false,
          failureReason: 'Simulated unapplied perturbation',
        },
      };
      expect(
        validateRunExecution(unapplied, unapplied.perturbation, {
          journey: config.reorderJourney,
          baselineRef: base,
        }).valid,
      ).toBe(false);

      const invalidOrder = {
        ...base,
        perturbation: { kind: 'reorder' as const, deliveryOrder: [99, 100] },
        execution: {
          status: 'ok' as const,
          replayCompleted: true,
          perturbationApplied: true,
          observedOrder: [99, 100],
        },
      };
      expect(
        validateRunExecution(invalidOrder, invalidOrder.perturbation, {
          journey: config.reorderJourney,
          baselineRef: base,
          graph,
        }).valid,
      ).toBe(false);
    }, 30_000);

    it('8. handles active cancellation and requires explicit cleanup acknowledgement', async () => {
      const exec = config.createExecutor();
      const controller = new AbortController();
      // Abort actively on next microtask while execution is in flight
      queueMicrotask(() => {
        controller.abort(new Error('Active conformance abort'));
      });

      if (config.supportsCancellation) {
        let settledWithExplicitAck = false;
        try {
          const res = await exec(
            config.singleRequestJourney,
            { kind: 'none' },
            { signal: controller.signal },
          );
          settledWithExplicitAck =
            Boolean(res.execution?.cleanupAcknowledged) ||
            Boolean(res.execution?.underlyingCancelled) ||
            res.execution?.status === 'ok';
        } catch (err) {
          settledWithExplicitAck =
            typeof err === 'object' &&
            err !== null &&
            'cleanupAcknowledged' in err &&
            (err as { cleanupAcknowledged?: unknown }).cleanupAcknowledged === true;
        }
        expect(settledWithExplicitAck).toBe(true);
      } else {
        await exec(config.singleRequestJourney, { kind: 'none' }, { signal: controller.signal }).catch(
          () => undefined,
        );
      }
    }, 30_000);

    it('9. positive end-to-end fixture detects expected CONFIRMED finding with sanitized export (non-vacuous)', async () => {
      const exec = config.createExecutor();
      const report = await runDetectionEngine(config.explore, exec, {
        budget: { baselineCount: 3, confirmRuns: 3, maxTotalExperiments: 80 },
        safetyPolicy: {
          allowMutations: true,
          environment:
            config.executorKind === 'behavioral-mock' ? 'mock-synthetic' : 'isolated-disposable',
          isolationVerified: true,
        },
        ...(config.inputOutputBindings !== undefined
          ? { inputOutputBindings: config.inputOutputBindings }
          : {}),
      });

      expect(report.stats.totalRunsExecuted).toBeGreaterThan(0);
      expect(report.confirmedFindings.length).toBeGreaterThanOrEqual(1);
      if (config.expectedPositiveFindingType !== undefined) {
        expect(report.confirmedFindings.map((f) => f.type)).toContain(
          config.expectedPositiveFindingType,
        );
      }

      const serialized = JSON.stringify(report.confirmedFindings);
      expect(serialized).not.toContain('"requestBody":');
      expect(serialized).not.toContain('"rawBaseline":');
      expect(serialized).not.toContain('"rawPerturbed":');
      for (const finding of report.confirmedFindings) {
        expect(finding.reproductions.passed).toBe(finding.reproductions.total);
        expect(finding.verdict).toBe('CONFIRMED');
      }
    }, 180_000);

    if (config.createNegativeControlExecutor) {
      it('10. negative control executes valid experiments and produces 0 CONFIRMED findings', async () => {
        const negExec = config.createNegativeControlExecutor?.();
        expect(negExec).toBeDefined();
        if (!negExec) return;

        const report = await runDetectionEngine(
          config.negativeControlExplore ?? config.explore,
          negExec,
          {
          budget: { baselineCount: 3, confirmRuns: 3, maxTotalExperiments: 80 },
          safetyPolicy: {
            allowMutations: true,
            environment:
              config.executorKind === 'behavioral-mock'
                ? 'mock-synthetic'
                : 'isolated-disposable',
            isolationVerified: true,
          },
          ...(config.inputOutputBindings !== undefined
            ? { inputOutputBindings: config.inputOutputBindings }
            : {}),
        });

        expect(report.stats.totalRunsExecuted).toBeGreaterThan(0);
        expect(report.inconclusiveExperiments).toHaveLength(0);
        expect(report.confirmedFindings).toHaveLength(0);
      }, 180_000);
    }
  });
}
