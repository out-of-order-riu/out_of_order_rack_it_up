import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runRaceBench } from '../benchmarks/racebench/runner.js';
import type { RaceBenchScenario } from '../benchmarks/racebench/types.js';
import type {
  ExploreResult,
  Journey,
  JourneyExecutor,
  RequestEvent,
  RunResult,
} from '../src/contracts.js';
import { classify, compareRun } from '../src/detect/compare.js';
import { buildDependencyGraph } from '../src/detect/dependencyGraph.js';
import {
  evaluateSafetyPolicy,
  runDetectionEngine,
  validateRunExecution,
} from '../src/detect/engine.js';
import { generateReorderSchedules } from '../src/detect/exploration.js';
import { buildNoiseMask } from '../src/detect/noiseMask.js';
import { sanitizeFinding } from '../src/detect/sanitize.js';

function makeRun(
  journeyId: string,
  perturbation: RunResult['perturbation'],
  overrides: Partial<RunResult> = {},
): RunResult {
  const timeline: RequestEvent[] = overrides.requestTimeline ?? [
    {
      index: 0,
      method: 'GET',
      url: 'http://localhost:3000/api/data',
      sentAt: 100,
      deliveredAt: 200,
      status: 200,
      stepIndex: 1,
      completed: true,
    },
  ];
  return {
    journeyId,
    perturbation,
    finalUrl: 'http://localhost:3000/app',
    visibleText: 'Loaded',
    domHtml: '<html><body><p>Loaded</p></body></html>',
    apiState: { status: 'ok' },
    consoleErrors: [],
    requestTimeline: timeline,
    screenshotPath: 'runs/screenshots/test.png',
    durationMs: 120,
    execution: {
      status: 'ok',
      replayCompleted: true,
      perturbationApplied: perturbation.kind !== 'none',
      observedOrder: [0],
      isolationStatus: 'isolated',
    },
    ...overrides,
  };
}

describe('Round 3 P0: Pre-execution safety policy', () => {
  it('never invokes executor for unauthorized mutating journeys or unknown HTTP methods', async () => {
    let executorCalls = 0;
    const spyExecutor: JourneyExecutor = (j, p) => {
      executorCalls += 1;
      return Promise.resolve(makeRun(j.id, p));
    };

    const mutatingExplore: ExploreResult = {
      baseUrl: 'http://prod.example.com',
      exploredAt: '2026-12-07T00:00:00.000Z',
      actions: [
        {
          id: 'pay-prod',
          pageUrl: 'http://prod.example.com/checkout',
          selector: '#pay',
          label: 'Pay',
          kind: 'submit',
          async: true,
          httpMethod: 'POST',
        },
        {
          id: 'unknown-method-click',
          pageUrl: 'http://prod.example.com/checkout',
          selector: '#mystery',
          label: 'Mystery action',
          kind: 'click',
          async: true,
          // httpMethod intentionally omitted -> must NOT be assumed safe!
        },
      ],
    };

    // 1. Default read-only policy -> 0 executor invocations!
    const defaultReport = await runDetectionEngine(mutatingExplore, spyExecutor);
    expect(executorCalls).toBe(0);
    expect(defaultReport.confirmedFindings).toHaveLength(0);
    expect(defaultReport.skippedUnsafeExperiments.length).toBeGreaterThan(0);

    // 2. Production environment explicitly rejected even if allowMutations=true!
    const prodReport = await runDetectionEngine(mutatingExplore, spyExecutor, {
      safetyPolicy: {
        allowMutations: true,
        environment: 'production',
        isolationVerified: true,
      },
    });
    expect(executorCalls).toBe(0);
    expect(prodReport.skippedUnsafeExperiments.length).toBeGreaterThan(0);
  });

  it('allows read-only GET journeys under default safety policy', () => {
    const readOnlyJourney: Journey = {
      id: 'j-ro',
      name: 'Read only',
      pageUrl: 'http://localhost:3000/search',
      template: 'failure',
      priority: 50,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/search' },
        { action: 'click', selector: '#load', httpMethod: 'GET' },
      ],
    };
    expect(evaluateSafetyPolicy(readOnlyJourney, { kind: 'none' }).allowed).toBe(true);
    expect(evaluateSafetyPolicy(readOnlyJourney, { kind: 'fail', requestIndex: 0, mode: '500' }).allowed).toBe(true);
  });
});

describe('Round 3 P0: Comprehensive allowlisted sanitization', () => {
  it('redacts sentinel secrets from journey URLs, steps, perturbations, initiators, screenshots, and adaptive traces', async () => {
    const S1 = 'SENTINEL_JOURNEY_TOKEN_111';
    const S2 = 'SENTINEL_STEP_SECRET_222';
    const S3 = 'SENTINEL_INITIATOR_JWT_eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SIG333';
    const outPath = resolve(import.meta.dirname, '..', 'runs', 'test-r3-sanitized.json');
    if (existsSync(outPath)) rmSync(outPath);

    const explore: ExploreResult = {
      baseUrl: 'http://localhost:3000',
      exploredAt: '2026-12-07T00:00:00.000Z',
      actions: [
        {
          id: 'act-sec',
          pageUrl: `http://localhost:3000/app?token=${S1}`,
          selector: '#load',
          label: `Load password=${S2}`,
          kind: 'click',
          async: true,
          httpMethod: 'GET',
        },
      ],
    };

    const exec: JourneyExecutor = (journey, perturbation) => {
      const isFail = perturbation.kind === 'fail' && perturbation.mode === '500';
      const tl: RequestEvent[] = [
        {
          index: 0,
          method: 'GET',
          url: `http://localhost:3000/api/data?token=${S1}`,
          sentAt: 100,
          deliveredAt: 200,
          status: isFail ? 500 : 200,
          ...(isFail ? { failedMode: '500' as const } : {}),
          stepIndex: 1,
          completed: true,
          initiator: `fetch-wrapper ${S3}`,
        },
      ];
      return Promise.resolve(
        makeRun(journey.id, perturbation, {
          finalUrl: `http://localhost:3000/app?token=${S1}`,
          visibleText: isFail ? `Loading Bearer ${S1}` : 'Ready',
          domHtml: isFail
            ? `<html><body><div class="spinner" aria-busy="true">Loading password=${S2}</div></body></html>`
            : '<html><body><p>Ready</p></body></html>',
          requestTimeline: tl,
          screenshotPath: `runs/screenshots/shot-token=${S1}.png`,
        }),
      );
    };

    const report = await runDetectionEngine(explore, exec, {
      outputPath: outPath,
      budget: { baselineCount: 2, confirmRuns: 3 },
      sanitization: { omitScreenshotPaths: false },
    });

    expect(report.confirmedFindings).toHaveLength(1);
    const inMemorySerialized = JSON.stringify(report);
    const fileSerialized = readFileSync(outPath, 'utf8');
    rmSync(outPath);

    for (const payload of [inMemorySerialized, fileSerialized]) {
      expect(payload).not.toContain(S1);
      expect(payload).not.toContain(S2);
      expect(payload).not.toContain(S3);
    }

    // Verify allowlisted construction drops arbitrary unknown extra properties
    const first = report.confirmedFindings[0];
    expect(first).toBeDefined();
    if (first) {
      const withExtra = {
        ...first,
        unlistedSecretField: S1,
      };
      const cleaned = sanitizeFinding(withExtra);
      expect('unlistedSecretField' in cleaned).toBe(false);
    }
  });
});

describe('Round 3 P0: Strict perturbation verification', () => {
  const journey: Journey = {
    id: 'j-val',
    name: 'Validation test',
    pageUrl: 'http://localhost:3000/app',
    template: 'failure',
    priority: 50,
    steps: [{ action: 'goto', url: 'http://localhost:3000/app' }, { action: 'click', selector: '#a', httpMethod: 'GET' }],
  };

  it('rejects contradictory observedOrder vs timeline-derived delivery order', () => {
    const baseTl: RequestEvent[] = [
      { index: 0, method: 'GET', url: 'http://localhost:3000/a', sentAt: 100, deliveredAt: 200, status: 200, completed: true },
      { index: 1, method: 'GET', url: 'http://localhost:3000/b', sentAt: 110, deliveredAt: 300, status: 200, completed: true },
    ];
    const graph = buildDependencyGraph(baseTl);
    const lyingRun = makeRun(
      journey.id,
      { kind: 'reorder', deliveryOrder: [1, 0] },
      {
        // Timeline actually delivered [0, 1], but executor claimed observedOrder: [1, 0]!
        requestTimeline: baseTl,
        execution: {
          status: 'ok',
          replayCompleted: true,
          perturbationApplied: true,
          observedOrder: [1, 0],
        },
      },
    );

    const res = validateRunExecution(lyingRun, { kind: 'reorder', deliveryOrder: [1, 0] }, {
      journey,
      graph,
    });
    expect(res.valid).toBe(false);
    expect(res.reason).toContain('Contradictory reorder evidence');
  });

  it('rejects fail(500) when target returned 200, and permits legitimate downstream retries when target failed', () => {
    const base = makeRun(journey.id, { kind: 'none' });
    const unfailed = makeRun(
      journey.id,
      { kind: 'fail', requestIndex: 0, mode: '500' },
      {
        requestTimeline: [
          { index: 0, method: 'GET', url: 'http://localhost:3000/api/data', sentAt: 100, deliveredAt: 200, status: 200, stepIndex: 1, completed: true },
        ],
      },
    );
    expect(
      validateRunExecution(unfailed, { kind: 'fail', requestIndex: 0, mode: '500' }, {
        journey,
        baselineRef: base,
      }).valid,
    ).toBe(false);

    const withRetry = makeRun(
      journey.id,
      { kind: 'fail', requestIndex: 0, mode: '500' },
      {
        requestTimeline: [
          { index: 0, method: 'GET', url: 'http://localhost:3000/api/data', sentAt: 100, deliveredAt: 180, status: 500, failedMode: '500', stepIndex: 1, completed: true },
          { index: 1, method: 'GET', url: 'http://localhost:3000/api/data', sentAt: 200, deliveredAt: 300, status: 200, stepIndex: 1, completed: true },
        ],
      },
    );
    expect(
      validateRunExecution(withRetry, { kind: 'fail', requestIndex: 0, mode: '500' }, {
        journey,
        baselineRef: base,
      }).valid,
    ).toBe(true);
  });

  it('rejects normally completed 200 requests on abort/timeout/malformed even when perturbationApplied=true, and rejects contradictory failedMode/status', () => {
    const base = makeRun(journey.id, { kind: 'none' });
    const normalEvent: RequestEvent = {
      index: 0,
      method: 'GET',
      url: 'http://localhost:3000/api/data',
      sentAt: 100,
      deliveredAt: 200,
      status: 200,
      stepIndex: 1,
      completed: true,
    };

    for (const mode of ['abort', 'timeout', 'malformed'] as const) {
      const pert = { kind: 'fail' as const, requestIndex: 0, mode };
      const run = makeRun(journey.id, pert, {
        requestTimeline: [normalEvent],
        execution: {
          status: 'ok',
          replayCompleted: true,
          perturbationApplied: true,
          observedOrder: [0],
          isolationStatus: 'isolated',
        },
      });
      expect(
        validateRunExecution(run, pert, { journey, baselineRef: base }).valid,
      ).toBe(false);
    }

    // Contradictory metadata: failedMode='500' paired with status=200
    const contradictory500 = makeRun(
      journey.id,
      { kind: 'fail', requestIndex: 0, mode: '500' },
      {
        requestTimeline: [{ ...normalEvent, status: 200, failedMode: '500' }],
      },
    );
    expect(
      validateRunExecution(
        contradictory500,
        { kind: 'fail', requestIndex: 0, mode: '500' },
        { journey, baselineRef: base },
      ).valid,
    ).toBe(false);

    // Contradictory metadata: failedMode='abort' paired with status=200
    const contradictoryAbort = makeRun(
      journey.id,
      { kind: 'fail', requestIndex: 0, mode: 'abort' },
      {
        requestTimeline: [{ ...normalEvent, status: 200, failedMode: 'abort' }],
      },
    );
    expect(
      validateRunExecution(
        contradictoryAbort,
        { kind: 'fail', requestIndex: 0, mode: 'abort' },
        { journey, baselineRef: base },
      ).valid,
    ).toBe(false);
  });

  it('validates duplicateInteraction evidence and rejects contradictory duplicate metadata', () => {
    const dupJourney: Journey = {
      id: 'j-dup-val',
      name: 'Dup validation',
      pageUrl: 'http://localhost:3000/checkout',
      template: 'repeat-click',
      priority: 90,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/checkout' },
        { action: 'click', selector: '#pay', httpMethod: 'POST' },
      ],
    };
    const base = makeRun(dupJourney.id, { kind: 'none' }, {
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/pay', sentAt: 100, deliveredAt: 200, status: 201, stepIndex: 1, completed: true },
      ],
    });
    const pert = { kind: 'duplicate' as const, stepIndex: 1, delayMs: 30 };

    // Valid client-side UI suppression (1 request dispatched, suppressedByClientUi=true)
    const suppressedValid = makeRun(dupJourney.id, pert, {
      requestTimeline: base.requestTimeline,
      execution: {
        status: 'ok',
        replayCompleted: true,
        perturbationApplied: true,
        duplicateInteraction: { stepIndex: 1, attemptsExecuted: 1, suppressedByClientUi: true },
        isolationStatus: 'isolated',
      },
    });
    expect(
      validateRunExecution(suppressedValid, pert, { journey: dupJourney, baselineRef: base }).valid,
    ).toBe(true);

    // Contradictory: suppressedByClientUi=true while 2 requests were dispatched for stepIndex=1
    const suppressedContradictory = makeRun(dupJourney.id, pert, {
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/pay', sentAt: 100, deliveredAt: 200, status: 201, stepIndex: 1, completed: true },
        { index: 1, method: 'POST', url: 'http://localhost:3000/api/pay', sentAt: 130, deliveredAt: 230, status: 201, stepIndex: 1, completed: true },
      ],
      execution: {
        status: 'ok',
        replayCompleted: true,
        perturbationApplied: true,
        duplicateInteraction: { stepIndex: 1, attemptsExecuted: 1, suppressedByClientUi: true },
        isolationStatus: 'isolated',
      },
    });
    expect(
      validateRunExecution(suppressedContradictory, pert, { journey: dupJourney, baselineRef: base }).valid,
    ).toBe(false);

    // Invalid: attemptsExecuted=1 without client-UI suppression
    const onlyOneAttempt = makeRun(dupJourney.id, pert, {
      requestTimeline: base.requestTimeline,
      execution: {
        status: 'ok',
        replayCompleted: true,
        perturbationApplied: true,
        duplicateInteraction: { stepIndex: 1, attemptsExecuted: 1, suppressedByClientUi: false },
        isolationStatus: 'isolated',
      },
    });
    expect(
      validateRunExecution(onlyOneAttempt, pert, { journey: dupJourney, baselineRef: base }).valid,
    ).toBe(false);
  });
});

describe('Round 3 P0: Benchmark event-time discovery & confusion-matrix integrity', () => {
  it('measures experimentsToFirstConfirmed at exact discovery time even when more runs execute afterward', async () => {
    const multiStepScenario: RaceBenchScenario = {
      id: 'early-discovery-late-finish',
      name: 'Bug confirmed on first fail mode while 3 more fail modes run afterward',
      category: 'http-failure',
      groundTruth: 'bug',
      expectedFindingType: 'unhandled-failure',
      explore: {
        baseUrl: 'http://bench.local',
        exploredAt: '2026-12-07T00:00:00.000Z',
        actions: [
          {
            id: 'a1',
            pageUrl: 'http://bench.local/p',
            selector: '#btn',
            label: 'Btn',
            kind: 'click',
            async: true,
            httpMethod: 'GET',
          },
        ],
      },
      createExecutor: () => (journey, perturbation) => {
        const isFail = perturbation.kind === 'fail';
        const is500 = isFail && perturbation.mode === '500';
        const tl: RequestEvent[] = [
          {
            index: 0,
            method: 'GET',
            url: 'http://bench.local/api/x',
            sentAt: 100,
            deliveredAt: 200,
            status: isFail ? (is500 ? 500 : 0) : 200,
            ...(isFail ? { failedMode: perturbation.mode } : {}),
            stepIndex: 1,
            completed: true,
          },
        ];
        return Promise.resolve(
          makeRun(journey.id, perturbation, {
            visibleText: is500 ? 'Loading...' : isFail ? 'Recovered' : 'Loaded',
            domHtml: is500
              ? '<html><body><div class="spinner" aria-busy="true">Loading...</div></body></html>'
              : `<html><body><p>${isFail ? 'Recovered' : 'Loaded'}</p></body></html>`,
            requestTimeline: tl,
          }),
        );
      },
    };

    const report = await runRaceBench([multiStepScenario], {
      track: 'invariant-assisted',
      budget: { baselineCount: 3, confirmRuns: 3 },
    });
    const res = report.scenarios[0];
    expect(res).toBeDefined();
    if (!res) return;

    // 3 baselines + 1 discovery (500) + 3 confirmations = 7 runs at confirmation,
    // followed by 3 more fail modes (abort, timeout, malformed) = 10 total runs!
    expect(res.experimentsToFirstConfirmed).toBe(7);
    expect(res.experimentsExecuted).toBe(10);
    expect(res.experimentsToFirstConfirmed).toBeLessThan(res.experimentsExecuted);
  });

  it('does not count a no-bug scenario with 0 valid runs as TN, and flags unrelated confirmed findings as findingFp', async () => {
    const brokenNoBug: RaceBenchScenario = {
      id: 'no-bug-all-inconclusive',
      name: 'No-bug scenario where every run crashes infrastructure',
      category: 'execution-validity',
      groundTruth: 'no-bug',
      explore: {
        baseUrl: 'http://bench.local',
        exploredAt: '2026-12-07T00:00:00.000Z',
        actions: [
          { id: 'x', pageUrl: 'http://bench.local/x', selector: '#x', label: 'X', kind: 'click', async: true, httpMethod: 'GET' },
        ],
      },
      createExecutor: () => (journey, perturbation) =>
        Promise.resolve(
          makeRun(journey.id, perturbation, {
            execution: {
              status: 'infrastructure-crash',
              replayCompleted: false,
              perturbationApplied: false,
              failureReason: 'Browser crashed',
            },
          }),
        ),
    };

    const report = await runRaceBench([brokenNoBug], { track: 'invariant-assisted' });
    expect(report.metrics.tn).toBe(0);
    expect(report.metrics.unexpectedInconclusive).toBe(1);
  });
});

describe('Round 3 P1: Explicit cancellation ack, strict bindings, and duplicate semantics', () => {
  it('halts safely when executor rejects promptly on abort WITHOUT explicit cleanup acknowledgement', async () => {
    let calls = 0;
    const leakyRejectExecutor: JourneyExecutor = (_j, _p, ctx) =>
      new Promise<RunResult>((_resolve, reject) => {
        calls += 1;
        ctx?.signal?.addEventListener(
          'abort',
          () => {
            // Rejects promptly, but does NOT set cleanupAcknowledged=true (simulated leaked browser context!)
            reject(new Error('Aborted without releasing browser context'));
          },
          { once: true },
        );
      });

    const report = await runDetectionEngine(
      {
        baseUrl: 'http://localhost:3000',
        exploredAt: '2026-12-07T00:00:00.000Z',
        actions: [
          { id: 'a', pageUrl: 'http://localhost:3000/a', selector: '#a', label: 'A', kind: 'click', async: true, httpMethod: 'GET' },
        ],
      },
      leakyRejectExecutor,
      {
        budget: { executionTimeoutMs: 20, cleanupGraceMs: 20, baselineCount: 3 },
      },
    );

    expect(calls).toBe(1);
    expect(report.budgetReport.cancellationRequested).toBe(true);
    expect(report.budgetReport.cancellationAcknowledged).toBe(false);
    expect(report.budgetReport.unsafeOverlapHalted).toBe(true);
  });

  it('keeps generic inferred input-output matches as SUSPECTED (never CONFIRMED) across historical/cached/unrelated fields', () => {
    const journey: Journey = {
      id: 'j-hist',
      name: 'Search with history',
      pageUrl: 'http://localhost:3000/shop',
      template: 'rapid-reinput',
      priority: 100,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/shop' },
        { action: 'input', selector: '#search', value: 're', httpMethod: 'GET' },
        { action: 'input', selector: '#search', value: 'react', httpMethod: 'GET' },
      ],
    };

    // Negative controls: historicalQuery, previouslyViewed, cachedEntry, unrelatedField
    const base = makeRun(journey.id, { kind: 'none' }, {
      domHtml: '<html><body><div data-selected="react">react</div></body></html>',
      apiState: { historicalQuery: 'react', previouslyViewed: 'react', cachedEntry: 'react', unrelatedField: 'react' },
    });
    const pert = makeRun(journey.id, { kind: 'reorder', deliveryOrder: [1, 0] }, {
      domHtml: '<html><body><div data-selected="re">re</div></body></html>',
      apiState: { historicalQuery: 're', previouslyViewed: 're', cachedEntry: 're', unrelatedField: 're' },
    });

    const mask = buildNoiseMask([base, base]);
    const comp = compareRun(base, pert, mask);
    // Without explicit InputOutputBinding or ApplicationInvariant -> MUST remain SUSPECTED!
    const cls = classify(comp, pert.perturbation, { journey, baselineRef: base, perturbed: pert });
    expect(cls?.verdict).toBe('SUSPECTED');
  });

  it('treats unannotated duplicate mutations conservatively as SUSPECTED (never assumes idempotent)', () => {
    const unannotatedJourney: Journey = {
      id: 'j-unann',
      name: 'Unannotated POST',
      pageUrl: 'http://localhost:3000/post',
      template: 'repeat-click',
      priority: 80,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/post' },
        { action: 'click', selector: '#submit', httpMethod: 'POST' }, // mutationSemantics omitted!
      ],
    };
    const base = makeRun(unannotatedJourney.id, { kind: 'none' }, {
      apiState: { comments: [{ id: 1, text: 'Nice!' }] },
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/comments', sentAt: 100, deliveredAt: 200, status: 201, stepIndex: 1, completed: true },
      ],
    });
    const pert = makeRun(unannotatedJourney.id, { kind: 'duplicate', stepIndex: 1, delayMs: 30 }, {
      apiState: { comments: [{ id: 1, text: 'Nice!' }, { id: 2, text: 'Nice!' }] },
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/comments', sentAt: 100, deliveredAt: 200, status: 201, stepIndex: 1, completed: true },
        { index: 1, method: 'POST', url: 'http://localhost:3000/api/comments', sentAt: 130, deliveredAt: 230, status: 201, stepIndex: 1, completed: true },
      ],
    });

    const mask = buildNoiseMask([base, base]);
    const comp = compareRun(base, pert, mask);
    const cls = classify(comp, pert.perturbation, {
      journey: unannotatedJourney,
      baselineRef: base,
      perturbed: pert,
    });
    expect(cls?.verdict).toBe('SUSPECTED');
    expect(cls?.evidence.duplicateSideEffectsConfirmed).toBe(false);
  });
});

describe('Round 3 P2: Bounded exploration scalability telemetry', () => {
  it('bounds candidate pair scoring on 20-request timelines and records pruned counts', () => {
    const journey: Journey = {
      id: 'j-scale',
      name: '20-request timeline',
      pageUrl: 'http://bench.local/scale',
      template: 'rapid-reinput',
      priority: 100,
      steps: [
        { action: 'goto', url: 'http://bench.local/scale' },
        { action: 'input', selector: '#q', value: 'a', httpMethod: 'GET' },
        { action: 'input', selector: '#q', value: 'ab', httpMethod: 'GET' },
      ],
    };
    const events: RequestEvent[] = Array.from({ length: 20 }, (_, i) => ({
      index: i,
      method: 'GET',
      url: `http://bench.local/api/r-${i}`,
      sentAt: 10 + i * 2,
      deliveredAt: 300 + i * 2,
      status: 200,
      completed: true,
    }));
    const graph = buildDependencyGraph(events);
    const telemetry = {
      candidatePairsGenerated: 0,
      candidatePairsScored: 0,
      candidatePairsPruned: 0,
      schedulesScored: 0,
      uniqueSchedulesExplored: 0,
      adaptiveNeighborsGenerated: 0,
      maxQueueSizeObserved: 0,
      planningDurationMs: 0,
    };

    const schedules = generateReorderSchedules(journey, graph, {
      strategy: 'risk-guided',
      maxReorderPerturbations: 5,
      maxCandidatePairsToScore: 40,
      telemetryOut: telemetry,
    });

    expect(schedules).toHaveLength(5);
    expect(telemetry.candidatePairsGenerated).toBe(190); // C(20, 2)
    expect(telemetry.candidatePairsScored).toBe(40);
    expect(telemetry.candidatePairsPruned).toBe(150);
  });
});
