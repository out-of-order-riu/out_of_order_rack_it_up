import { describe, expect, it, vi } from 'vitest';
import { runRaceBench } from '../benchmarks/racebench/runner.js';
import { createRaceBenchScenarios } from '../benchmarks/racebench/scenarios.js';
import type { RaceBenchScenario } from '../benchmarks/racebench/types.js';
import type { ExploreResult, JourneyExecutor, RequestEvent, RunResult } from '../src/contracts.js';
import { buildDependencyGraph } from '../src/detect/dependencyGraph.js';
import { runDetectionEngine } from '../src/detect/engine.js';
import { FailureCutoff } from '../src/detect/failureCutoff.js';
import { minimizeReorder } from '../src/detect/minimizer.js';
import { adaptLegacyExecutor, createBehavioralExecutor } from '../src/mocks/behavioralExecutor.js';

const searchExplore: ExploreResult = {
  baseUrl: 'http://localhost:3000',
  exploredAt: '2026-12-07T00:00:00.000Z',
  actions: [
    {
      id: 'act-search',
      pageUrl: 'http://localhost:3000/shop',
      selector: '#search',
      label: 'Search products',
      kind: 'input',
      async: true,
      overlapping: true,
      httpMethod: 'GET',
      sampleValues: ['re', 'react'],
    },
  ],
};

function makeSearchRun(
  journeyId: string,
  perturbation: RunResult['perturbation'],
  query: string,
  order: number[],
  overrides: Partial<RunResult> = {},
): RunResult {
  const timeline: RequestEvent[] = [
    {
      index: 0,
      method: 'GET',
      url: 'http://localhost:3000/api/search?q=re',
      sentAt: 100,
      deliveredAt: order[0] === 0 ? 200 : 300,
      status: 200,
      stepIndex: 1,
      completed: true,
    },
    {
      index: 1,
      method: 'GET',
      url: 'http://localhost:3000/api/search?q=react',
      sentAt: 140,
      deliveredAt: order[0] === 1 ? 200 : 300,
      status: 200,
      stepIndex: 2,
      completed: true,
    },
  ];
  return {
    journeyId,
    perturbation,
    finalUrl: 'http://localhost:3000/shop',
    visibleText: `Showing results for "${query}"`,
    domHtml: `<html><body><ul id="res" data-query="${query}"><li>${query}</li></ul></body></html>`,
    apiState: { query },
    consoleErrors: [],
    requestTimeline: timeline,
    screenshotPath: 'runs/screenshots/s.png',
    durationMs: 200,
    execution: {
      status: 'ok',
      replayCompleted: true,
      perturbationApplied: perturbation.kind !== 'none',
      observedOrder: order,
      isolationStatus: 'isolated',
    },
    ...overrides,
  };
}

it.each([
  ['no planned perturbations', 0, false, false, 100, 'INCONCLUSIVE_UNEXPECTED'],
  ['ineligible perturbations', 1, true, false, 100, 'INCONCLUSIVE_UNEXPECTED'],
  ['budget prevents perturbations', 1, false, false, 3, 'INCONCLUSIVE_UNEXPECTED'],
  ['completed negative comparison', 1, false, false, 100, 'TN'],
  ['applicable baseline-only invariant', 0, false, true, 100, 'TN'],
  ['inapplicable baseline-only invariant', 0, false, false, 100, 'INCONCLUSIVE_UNEXPECTED'],
] as const)('accounts for %s in RaceBench', async (name, reorders, drift, applies, maxTotal, expected) => {
  let baseline = 0;
  const scenario: RaceBenchScenario = {
    id: 'negative-control', name, category: 'execution-validity', groundTruth: 'no-bug', explore: searchExplore,
    invariants: [{
      id: 'current-results', description: 'Current results are rendered',
      appliesTo: () => applies, check: () => null,
      checkSingleRun: ({ run }) => run.apiState.query === 'react' ? null : {
        invariantId: 'current-results', description: 'Wrong results rendered',
      },
    }],
    createExecutor: () => (journey, perturbation) => {
      const run = makeSearchRun(journey.id, perturbation, 'react',
        perturbation.kind === 'reorder' ? perturbation.deliveryOrder : [0, 1]);
      if (drift && perturbation.kind === 'none') {
        baseline += 1;
        run.requestTimeline = run.requestTimeline.map((event) => ({ ...event, url: `${event.url}&seed=${baseline}` }));
      }
      return Promise.resolve(run);
    },
  };
  const report = await runRaceBench([scenario], {
    budget: { maxReorderExperiments: reorders, maxFaultExperiments: 0, maxTotalExperiments: maxTotal },
  });
  expect(report.scenarios[0]?.baselineExecutions).toBeGreaterThan(0);
  expect(report.scenarios[0]?.bucket).toBe(expected);
});

it.each(['incomplete', 'completed', 'cancelled', 'deadline'] as const)(
  'reports %s confirmation separately from a completed comparison',
  async (outcome) => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      let reorderCalls = 0;
      let confirmStarted: () => void = () => { throw new Error('Confirmation was not initialized'); };
      const entered = new Promise<void>((resolve) => { confirmStarted = resolve; });
      const executor: JourneyExecutor = (journey, perturbation, context) => {
        if (perturbation.kind !== 'reorder') {
          return Promise.resolve(makeSearchRun(journey.id, perturbation, 'react', [0, 1]));
        }
        reorderCalls += 1;
        const run = makeSearchRun(journey.id, perturbation, 're', perturbation.deliveryOrder);
        if (reorderCalls === 1 || outcome === 'completed') return Promise.resolve(run);
        if (outcome === 'incomplete') return Promise.reject(new Error('Confirmation fixture failed'));
        const signal = context?.signal;
        if (!signal) return Promise.reject(new Error('Missing cancellation signal'));
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            if (run.execution) run.execution.cleanupAcknowledged = true;
            resolve(run);
          }, { once: true });
          confirmStarted();
          if (outcome === 'cancelled') controller.abort();
        });
      };
      const detection = runDetectionEngine(searchExplore, executor, {
        maxJourneysPerPage: 1,
        budget: {
          maxReorderExperiments: 1, maxMinimizationEvaluations: 0, maxFaultExperiments: 0,
          maxScanDurationMs: 100, signal: controller.signal,
        },
      });
      if (outcome === 'deadline') {
        await entered;
        await vi.advanceTimersByTimeAsync(100);
      }
      const report = await detection;
      expect(report.coverage?.journeys[0]).toMatchObject({
        completedComparisons: 1,
        resolvedFindings: outcome === 'completed' ? 1 : 0,
        unresolvedConfirmations: outcome === 'completed' ? 0 : 1,
        disposition: outcome === 'completed' ? 'evaluated' : 'partial',
        ...(outcome === 'deadline' || outcome === 'cancelled' ? { stop: outcome } : {}),
      });
      expect(report.inconclusiveExperiments).toHaveLength(outcome === 'completed' ? 0 : 1);
      if (outcome === 'completed') {
        expect(report.suspectedFindings[0]?.reproductions).toEqual({ passed: 3, total: 3 });
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

it('keeps minimization coverage partial when a finding independently confirms', async () => {
  const scenario = createRaceBenchScenarios().find((item) => item.id === 'multi-inversion-race');
  if (!scenario?.invariants) throw new Error('Missing multi-inversion fixture');
  const report = await runDetectionEngine(scenario.explore, scenario.createExecutor(), {
    invariants: scenario.invariants,
    explorationStrategy: 'risk-guided',
    budget: { maxReorderExperiments: 6, maxMinimizationEvaluations: 1 },
  });
  const partial = report.coverage?.journeys.find((journey) => journey.incompleteMinimizations > 0);
  expect(partial).toMatchObject({ disposition: 'partial', unresolvedConfirmations: 0 });
  expect(partial?.resolvedFindings).toBeGreaterThan(0);
  expect(report.confirmedFindings.every((finding) => finding.reproductions.passed === 3)).toBe(true);
});

it.each(['changing query', 'ambiguous identity', 'stable identity'])(
  'preflights %s across the entire baseline cohort',
  async (scenario) => {
    const counts = new Map<string, number>();
    const perturbations: RunResult['perturbation'][] = [];
    const executor: JourneyExecutor = (journey, perturbation) => {
      const run = makeSearchRun(journey.id, perturbation, 'react', [0, 1]);
      if (perturbation.kind !== 'none') {
        perturbations.push(perturbation);
        return Promise.resolve(run);
      }
      const ordinal = (counts.get(journey.id) ?? 0) + 1;
      counts.set(journey.id, ordinal);
      if (scenario === 'changing query' && ordinal === 3) {
        run.requestTimeline = run.requestTimeline.map((event) => ({ ...event, url: `${event.url}&seed=changed` }));
      }
      if (scenario === 'ambiguous identity' && ordinal === 2) {
        run.requestTimeline = run.requestTimeline.map(({ stepIndex: _step, ...event }) => ({
          ...event, url: 'http://localhost:3000/api/search?q=react',
        }));
      }
      return Promise.resolve(run);
    };
    await runDetectionEngine(searchExplore, executor);
    expect([...counts.values()]).toEqual(scenario === 'ambiguous identity' ? [2, 3] : [3, 3]);
    if (scenario === 'stable identity') expect(perturbations.length).toBeGreaterThan(0);
    else expect(perturbations).toEqual([]);
  },
);

it.each(['pairwise', 'adaptive'] as const)(
  '%s stops after two missing-target reorders and still runs independent faults',
  async (explorationStrategy) => {
    const executor: JourneyExecutor = (journey, perturbation) => {
      const run = makeSearchRun(journey.id, perturbation, 'react', [0, 1]);
      run.requestTimeline = Array.from({ length: 14 }, (_, index): RequestEvent => ({
        index, method: 'GET', url: `http://localhost:3000/api/read?item=${index}`,
        sentAt: 100 + index, deliveredAt: 200 + index, status: 200, completed: true, stepIndex: 1,
      }));
      if (perturbation.kind === 'reorder' && run.execution) {
        run.execution.perturbationApplied = false;
        run.execution.missingRequests = ['request#13'];
      }
      if (perturbation.kind === 'fail') {
        const target = run.requestTimeline[perturbation.requestIndex];
        if (target) {
          target.failedMode = perturbation.mode;
          target.status = { '500': 500, abort: 0, timeout: 0, malformed: 200 }[perturbation.mode];
          target.completed = target.status !== 0;
        }
      }
      return Promise.resolve(run);
    };
    const report = await runDetectionEngine(searchExplore, executor, { explorationStrategy });
    expect(report.stats.journeysGenerated).toBe(2);
    const missing = report.inconclusiveExperiments.filter((log) => log.perturbation.kind === 'reorder');
    expect(missing).toHaveLength(4);
    expect(report.budgetReport.usage.perturbationRuns).toBe(20);
    expect(report.budgetReport.usage.totalExperiments).toBe(26);
    expect(report.coverage?.journeys.map((entry) => entry.cutoffSkipped)).toEqual([18, 18]);
    expect(report.coverage?.journeys.reduce((sum, entry) =>
      sum + entry.executions.perturbation + entry.cutoffSkipped, 0)).toBe(56);
    expect(report.coverage?.journeys.map((entry) => entry.unappliedPerturbations)).toEqual([2, 2]);
    expect(report.coverage?.journeys.reduce((sum, entry) => sum + entry.completedComparisons, 0)).toBe(16);
  },
);

it('resets streaks after valid replay and quarantines only the repeated missing identity', () => {
  const cutoff = new FailureCutoff();
  const reorder = { kind: 'reorder', deliveryOrder: [13, 0], deliveryIdentities: ['missing', 'stable'] } as const;
  const perturbation: RunResult['perturbation'] = {
    ...reorder, deliveryOrder: [...reorder.deliveryOrder], deliveryIdentities: [...reorder.deliveryIdentities],
  };
  const failure = { status: 'ok', replayCompleted: true, perturbationApplied: false, missingRequests: ['request#13'] } as const;
  const recordMissing = () => {
    cutoff.record(perturbation, { ...failure, missingRequests: [...failure.missingRequests] });
  };
  recordMissing();
  cutoff.record(perturbation);
  recordMissing();
  expect(cutoff.skips(['missing'])).toBe(false);
  recordMissing();
  expect(cutoff.skips(['missing'])).toBe(true);
  expect(cutoff.skips(['stable'])).toBe(false);
});

it('counts acknowledged timeouts and excludes cancellation, unacknowledged cleanup and application outcomes', () => {
  const cutoff = new FailureCutoff();
  const perturbation = { kind: 'none' } as const;
  const timeout = { status: 'timeout', replayCompleted: false, perturbationApplied: false, cleanupAcknowledged: true } as const;
  for (const execution of [
    { ...timeout, cleanupAcknowledged: false },
    { ...timeout, status: 'cancelled' as const },
    { ...timeout, status: 'application-crash' as const },
  ]) {
    cutoff.record(perturbation, timeout);
    cutoff.record(perturbation, execution);
    cutoff.record(perturbation, timeout);
    expect(cutoff.skips([])).toBe(false);
    cutoff.record(perturbation);
  }
  cutoff.record(perturbation, timeout);
  cutoff.record(perturbation, timeout);
  expect(cutoff.skips([])).toBe(true);
  expect(new FailureCutoff().skips([])).toBe(false);
});

it('reports failed discovery and comparison-level inconclusives separately', async () => {
  const [action] = searchExplore.actions;
  if (!action) throw new Error('Missing discovery fixture');
  const explore: ExploreResult = {
    ...searchExplore,
    actions: [...searchExplore.actions, { ...action, id: 'failed', probeStatus: 'failed' }],
  };
  const executor: JourneyExecutor = (journey, perturbation) => {
    const run = makeSearchRun(journey.id, perturbation, 'react', [0, 1]);
    if (perturbation.kind === 'hang' || perturbation.kind === 'fail') {
      const target = run.requestTimeline[perturbation.requestIndex];
      if (target) {
        target.status = perturbation.kind === 'fail' && perturbation.mode === '500' ? 500 : 0;
        target.completed = target.status === 500;
      }
    }
    return Promise.resolve(run);
  };
  const report = await runDetectionEngine(explore, executor, {
    includeStretch: true,
    budget: { maxReorderExperiments: 0, maxFaultExperiments: 2 },
  });
  expect(report.coverage?.excludedActions).toEqual({ 'failed-probe': 1, 'invalid-action': 0 });
  const failure = report.coverage?.journeys.find((entry) => entry.journeyId.startsWith('journey-failure'));
  expect(failure?.comparisonInconclusive).toBe(2);
  expect(failure?.cutoffSkipped).toBe(0);
  expect(failure?.disposition).toBe('partial');
});

it('confirms a baseline-existing invariant with unperturbed runs if exact request identities drift', async () => {
  let sequence = 0;
  const executor: JourneyExecutor = (journey, perturbation) => {
    const run = makeSearchRun(journey.id, perturbation, 'stale', [0, 1]);
    sequence += 1;
    run.requestTimeline = run.requestTimeline.map((event) => ({ ...event, url: `${event.url}&seed=${sequence}` }));
    return Promise.resolve(run);
  };
  const report = await runDetectionEngine(searchExplore, executor, {
    invariants: [{
      id: 'always-stale',
      description: 'Shows stale results in the controlled executor',
      check: () => null,
      checkSingleRun: () => ({ invariantId: 'always-stale', description: 'Stale results' }),
    }],
  });
  const [finding] = report.confirmedFindings;
  expect(finding?.violationOrigin).toBe('baseline-existing');
  expect(finding?.failingOrder).toEqual({ kind: 'none' });
  expect(finding?.reproductions).toEqual({ passed: 3, total: 3 });
  expect(report.budgetReport.usage.perturbationRuns).toBe(0);
});

it('marks every journey as unstarted when the deadline prevents execution', async () => {
  const report = await runDetectionEngine(searchExplore, () => {
    throw new Error('Deadline must be checked before starting the executor');
  }, { budget: { maxScanDurationMs: 0 } });
  expect(report.stats.totalRunsExecuted).toBe(0);
  expect(report.coverage?.journeys).toHaveLength(report.stats.journeysGenerated);
  expect(report.coverage?.journeys.map(({ disposition, stop }) => ({ disposition, stop }))).toEqual([
    { disposition: 'not-started', stop: 'deadline' },
    { disposition: 'not-started', stop: 'deadline' },
  ]);
});

it.each(['ok', 'infrastructure-crash'] as const)(
  'does not use a different journey’s %s execution to cut off the current journey',
  async (status) => {
    const executor: JourneyExecutor = (journey, perturbation) => {
      const run = makeSearchRun(journey.id, perturbation, 'react', [0, 1]);
      if (perturbation.kind !== 'none' && run.execution) {
        run.journeyId = 'unrelated';
        run.execution.status = status;
        run.execution.perturbationApplied = false;
        run.execution.missingRequests = ['request#1'];
      }
      return Promise.resolve(run);
    };
    const report = await runDetectionEngine(searchExplore, executor, { budget: { maxFaultExperiments: 4 } });
    const failure = report.coverage?.journeys.find((entry) => entry.journeyId.startsWith('journey-failure'));
    expect(failure?.cutoffSkipped).toBe(0);
    expect(failure?.invalidPerturbations).toBe(failure?.executions.perturbation);
    expect(failure?.executions.perturbation).toBeGreaterThan(2);
  },
);

describe('P0 #4: Execution validity & infrastructure vs application crash separation', () => {
  it('classifies infrastructure crashes, replay failures, and unapplied perturbations as INCONCLUSIVE (never CONFIRMED)', async () => {
    const infraCrashExecutor: JourneyExecutor = (journey, perturbation) => {
      if (perturbation.kind === 'none') {
        return Promise.resolve(makeSearchRun(journey.id, perturbation, 'react', [0, 1]));
      }
      if (perturbation.kind === 'reorder') {
        return Promise.resolve(
          makeSearchRun(journey.id, perturbation, 're', [1, 0], {
            execution: {
              status: 'infrastructure-crash',
              replayCompleted: false,
              perturbationApplied: false,
              failureReason: 'Browser process disconnected (SIGKILL)',
            },
          }),
        );
      }
      return Promise.resolve(
        makeSearchRun(journey.id, perturbation, 'react', [0, 1], {
          execution: {
            status: 'ok',
            replayCompleted: true,
            perturbationApplied: false,
            failureReason: 'Target request interceptor did not fire',
          },
        }),
      );
    };

    const report = await runDetectionEngine(searchExplore, infraCrashExecutor);
    expect(report.confirmedFindings).toHaveLength(0);
    expect(report.suspectedFindings).toHaveLength(0);
    expect(report.inconclusiveExperiments.length).toBeGreaterThanOrEqual(2);
  });

  it('treats application crashes (status: application-crash) as CONFIRMED application failures', async () => {
    const appCrashExecutor: JourneyExecutor = (journey, perturbation) => {
      if (perturbation.kind === 'none') {
        return Promise.resolve(makeSearchRun(journey.id, perturbation, 'react', [0, 1]));
      }
      if (perturbation.kind === 'fail' && perturbation.mode === '500') {
        const baseRun = makeSearchRun(journey.id, perturbation, 'react', [0, 1]);
        const failTl = baseRun.requestTimeline.map((ev) =>
          ev.index === perturbation.requestIndex
            ? { ...ev, status: 500, failedMode: '500' as const }
            : ev,
        );
        return Promise.resolve(
          makeSearchRun(journey.id, perturbation, 'react', [0, 1], {
            crashed: true,
            visibleText: '',
            domHtml: '<html><body></body></html>',
            requestTimeline: failTl,
            execution: {
              status: 'application-crash',
              replayCompleted: true,
              perturbationApplied: true,
              isolationStatus: 'isolated',
            },
          }),
        );
      }
      return Promise.resolve(makeSearchRun(journey.id, perturbation, 'react', [0, 1]));
    };

    const report = await runDetectionEngine(searchExplore, appCrashExecutor);
    expect(report.confirmedFindings).toHaveLength(1);
    expect(report.confirmedFindings[0]?.type).toBe('unhandled-failure');
    expect(report.confirmedFindings[0]?.verdict).toBe('CONFIRMED');
  });
});

describe('P1 #6: Non-poisoning deduplication (flaky-first, reproducible-later)', () => {
  it('allows a second perturbation with the same fingerprint to confirm after an earlier candidate was flaky', async () => {
    // 2 fail modes on the same journey: mode '500' is flaky (fails 1st time, passes confirmation),
    // while mode 'timeout' reliably reproduces 3/3 with the exact same unhandled-failure fingerprint!
    let mode500Calls = 0;

    const flakyThenReliableExecutor: JourneyExecutor = (journey, perturbation) => {
      if (perturbation.kind === 'none') {
        return Promise.resolve(makeSearchRun(journey.id, perturbation, 'react', [0, 1]));
      }
      if (perturbation.kind === 'fail' && perturbation.mode === '500') {
        mode500Calls += 1;
        const baseRun = makeSearchRun(journey.id, perturbation, 'react', [0, 1]);
        const failTl = baseRun.requestTimeline.map((ev) =>
          ev.index === perturbation.requestIndex
            ? { ...ev, status: 500, failedMode: '500' as const }
            : ev,
        );
        if (mode500Calls === 1) {
          return Promise.resolve(
            makeSearchRun(journey.id, perturbation, 'react', [0, 1], {
              domHtml: '<html><body><div class="spinner" aria-busy="true">Loading</div></body></html>',
              visibleText: 'Loading',
              requestTimeline: failTl,
            }),
          );
        }
        return Promise.resolve(
          makeSearchRun(journey.id, perturbation, 'react', [0, 1], { requestTimeline: failTl }),
        );
      }
      if (perturbation.kind === 'fail' && perturbation.mode === 'timeout') {
        const baseRun = makeSearchRun(journey.id, perturbation, 'react', [0, 1]);
        const failTl = baseRun.requestTimeline.map((ev) =>
          ev.index === perturbation.requestIndex
            ? { ...ev, status: 0, failedMode: 'timeout' as const }
            : ev,
        );
        return Promise.resolve(
          makeSearchRun(journey.id, perturbation, 'react', [0, 1], {
            domHtml: '<html><body><div class="spinner" aria-busy="true">Loading</div></body></html>',
            visibleText: 'Loading',
            requestTimeline: failTl,
          }),
        );
      }
      return Promise.resolve(makeSearchRun(journey.id, perturbation, 'react', [0, 1]));
    };

    const report = await runDetectionEngine(searchExplore, flakyThenReliableExecutor);
    expect(report.flakyFindings.length).toBeGreaterThanOrEqual(1);
    expect(report.confirmedFindings).toHaveLength(1);
    expect(report.confirmedFindings[0]?.type).toBe('unhandled-failure');
    expect(report.confirmedFindings[0]?.failingOrder).toMatchObject({
      kind: 'fail',
      mode: 'timeout',
    });
  });

  it('rejects confirmation when reproduction attempts produce different failure fingerprints', async () => {
    let confirmCall = 0;
    const shiftingFailureExecutor: JourneyExecutor = (journey, perturbation) => {
      if (perturbation.kind === 'none') {
        return Promise.resolve(makeSearchRun(journey.id, perturbation, 'react', [0, 1]));
      }
      if (perturbation.kind === 'reorder') {
        confirmCall += 1;
        const staleQuery = confirmCall % 2 === 1 ? 're' : 'r';
        return Promise.resolve(
          makeSearchRun(journey.id, perturbation, staleQuery, perturbation.deliveryOrder),
        );
      }
      return Promise.resolve(makeSearchRun(journey.id, perturbation, 'react', [0, 1]));
    };

    const report = await runDetectionEngine(searchExplore, shiftingFailureExecutor);
    expect(report.confirmedFindings).toHaveLength(0);
    expect(report.flakyFindings.length).toBeGreaterThanOrEqual(1);
  });
});

describe('P1 #7 & P1 #9: Execution budgets, cancellation, and legacy adapter compatibility', () => {
  it('enforces maxTotalExperiments budget and returns a valid partial report without false findings', async () => {
    const executor = createBehavioralExecutor({ mode: 'buggy', injectNoise: true });
    const report = await runDetectionEngine(searchExplore, executor, {
      budget: {
        maxTotalExperiments: 4,
        baselineCount: 3,
      },
    });

    expect(report.budgetReport.exhausted).toBe(true);
    expect(report.budgetReport.usage.totalExperiments).toBeLessThanOrEqual(4);
    expect(report.budgetReport.skippedExperiments).toBeGreaterThan(0);
    expect(report.confirmedFindings).toHaveLength(0);
  });

  it('respects AbortSignal cancellation cleanly and reports underlyingCancelled honestly', async () => {
    const controller = new AbortController();
    let calls = 0;
    const slowExecutor: JourneyExecutor = (journey, perturbation) => {
      calls += 1;
      if (calls >= 2) {
        controller.abort();
      }
      return Promise.resolve(makeSearchRun(journey.id, perturbation, 'react', [0, 1]));
    };

    const report = await runDetectionEngine(searchExplore, slowExecutor, {
      budget: { signal: controller.signal },
      executorSupportsCancellation: false,
    });

    expect(report.budgetReport.cancelled).toBe(true);
    expect(report.budgetReport.exhausted).toBe(true);
    expect(report.confirmedFindings).toHaveLength(0);
  });

  it('enforces maxEvaluations budget inside minimizeReorder and reports budget-limited-partial guarantee', async () => {
    const events: RequestEvent[] = Array.from({ length: 5 }, (_, idx) => ({
      index: idx,
      method: 'GET',
      url: `/api/${idx}`,
      sentAt: 100 + idx * 10,
      deliveredAt: 400 + idx * 10,
      completed: true,
    }));
    const graph = buildDependencyGraph(events);

    const res = await minimizeReorder(
      [4, 3, 2, 1, 0],
      graph,
      (order) => Promise.resolve(order.indexOf(3) < order.indexOf(1)),
      { maxEvaluations: 2 },
    );

    expect(res.valid).toBe(true);
    expect(res.evaluations).toBeLessThanOrEqual(2);
    expect(res.budgetExhausted).toBe(true);
    expect(res.guarantee).toBe('budget-limited-partial');
  });

  it('supports legacy 2-arg executors via adaptLegacyExecutor compatibility adapter', async () => {
    const rawExecutor = createBehavioralExecutor({ mode: 'buggy', injectNoise: true });
    const legacyOnly = async (
      j: Parameters<JourneyExecutor>[0],
      p: Parameters<JourneyExecutor>[1],
    ): Promise<RunResult> => {
      const res = await rawExecutor(j, p);
      const { execution: _drop, ...withoutExec } = res;
      return withoutExec;
    };

    const adapted = adaptLegacyExecutor(legacyOnly, { isolationStatus: 'isolated' });
    const report = await runDetectionEngine(searchExplore, adapted, {
      inputOutputBindings: [
        {
          id: 'search-query-binding',
          description: 'Binds #search query to apiState.query',
          extractRenderedValue: (r) =>
            typeof r.apiState['query'] === 'string' ? r.apiState['query'] : undefined,
        },
      ],
    });
    expect(report.confirmedFindings).toHaveLength(1);
    expect(report.confirmedFindings[0]?.type).toBe('race-reorder');
    expect(report.confirmedFindings[0]?.originalPerturbation).toBeDefined();
    expect(report.confirmedFindings[0]?.confirmationAttempts).toHaveLength(3);
  });
});

it.each([false, true])('drifting reorder identities preserve independent checks (%s)', async independent => {
  let calls = 0;
  const report = await runDetectionEngine(searchExplore, (journey, perturbation) => {
    const run = makeSearchRun(journey.id, perturbation, 'react', [0, 1]);
    calls++;
    run.requestTimeline = run.requestTimeline.map(event => ({ ...event, url: event.url + '&seed=' + String(calls) }));
    return Promise.resolve(run);
  }, {
    maxJourneysPerPage: 1,
    invariants: independent ? [{
      id: 'current', description: 'Current results', appliesTo: () => true,
      check: () => null, checkSingleRun: () => null,
    }] : [],
  });
  expect(calls).toBe(independent ? 3 : 2);
  expect(report.coverage?.journeys[0]).toMatchObject({
    eligibilityIssue: 'nonrecurring-request', completedComparisons: 0,
    passedBaselineChecks: independent ? 3 : 0,
    disposition: independent ? 'partial' : 'no-correctness-checks',
  });
});
