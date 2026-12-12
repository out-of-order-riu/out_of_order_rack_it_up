import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  ExploreResult,
  InputOutputBinding,
  Journey,
  JourneyExecutor,
  RequestEvent,
  RunResult,
} from '../src/contracts.js';
import { classify, compareRun } from '../src/detect/compare.js';
import { runDetectionEngine, validateRunExecution } from '../src/detect/engine.js';
import { buildNoiseMask } from '../src/detect/noiseMask.js';
import {
  assignRequestIdentities,
  fingerprintRequestBody,
  isValidBodyFingerprint,
  normalizeRequestUrl,
} from '../src/detect/requestIdentity.js';
import { sanitizeFinding, sanitizeText, sanitizeUrl } from '../src/detect/sanitize.js';

const singleActionExplore: ExploreResult = {
  baseUrl: 'http://localhost:3000',
  exploredAt: '2026-12-07T00:00:00.000Z',
  actions: [
    {
      id: 'act-load',
      pageUrl: 'http://localhost:3000/app',
      selector: '#load',
      label: 'Load',
      kind: 'click',
      async: true,
      httpMethod: 'GET',
    },
  ],
};

function makeValidRun(
  journeyId: string,
  perturbation: RunResult['perturbation'],
  overrides: Partial<RunResult> = {},
): RunResult {
  return {
    journeyId,
    perturbation,
    finalUrl: 'http://localhost:3000/app',
    visibleText: 'Loaded',
    domHtml: '<html><body><p>Loaded</p></body></html>',
    apiState: { status: 'ok' },
    consoleErrors: [],
    requestTimeline: [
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
    ],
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

describe('Phase 1.1: Execution lifecycle (timeout, cancellation, overlap prevention)', () => {
  it('halts safely with unsafeOverlapHalted=true when executor ignores abort after timeout', async () => {
    let calls = 0;
    const hangingExecutor: JourneyExecutor = () => {
      calls += 1;
      // Never settles even when signal aborts!
      return new Promise<RunResult>(() => undefined);
    };

    const report = await runDetectionEngine(singleActionExplore, hangingExecutor, {
      budget: {
        executionTimeoutMs: 25,
        cleanupGraceMs: 15,
        baselineCount: 3,
      },
      executorSupportsCancellation: false,
    });

    // Must halt immediately after the 1 hanging call — zero overlapping calls!
    expect(calls).toBe(1);
    expect(report.budgetReport.unsafeOverlapHalted).toBe(true);
    expect(report.budgetReport.cancellationRequested).toBe(true);
    expect(report.budgetReport.cancellationAcknowledged).toBe(false);
    expect(report.confirmedFindings).toHaveLength(0);
    expect(report.inconclusiveExperiments.length).toBeGreaterThanOrEqual(1);
  });

  it('acknowledges cancellation cleanly when executor respects per-execution AbortSignal', async () => {
    let receivedSignalAborted = false;
    const cooperativeExecutor: JourneyExecutor = (journey, perturbation, ctx) =>
      new Promise<RunResult>((resolve, reject) => {
        const onAbort = (): void => {
          receivedSignalAborted = true;
          const err = new Error('Aborted cleanly') as Error & { cleanupAcknowledged: boolean };
          err.cleanupAcknowledged = true;
          reject(err);
        };
        if (ctx?.signal?.aborted) {
          onAbort();
          return;
        }
        ctx?.signal?.addEventListener('abort', onAbort, { once: true });
        setTimeout(() => {
          resolve(makeValidRun(journey.id, perturbation));
        }, 500);
      });

    const report = await runDetectionEngine(singleActionExplore, cooperativeExecutor, {
      budget: {
        executionTimeoutMs: 20,
        cleanupGraceMs: 40,
        baselineCount: 1,
      },
      executorSupportsCancellation: true,
    });

    expect(receivedSignalAborted).toBe(true);
    expect(report.budgetReport.cancellationRequested).toBe(true);
    expect(report.budgetReport.cancellationAcknowledged).toBe(true);
    expect(report.budgetReport.unsafeOverlapHalted).toBe(false);
  });
});

describe('Phase 1.2: Sensitive evidence sanitization boundary', () => {
  it('strips sentinel secrets from exported findings.json, timelines, diffs, console, and diagnostics', async () => {
    const SENTINEL_TOKEN = 'SENTINEL_SECRET_TOKEN_98765';
    const SENTINEL_PASS = 'SENTINEL_PASSWORD_ABCDE';
    const SENTINEL_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SENTINEL_SIG_XYZ';
    const outPath = resolve(import.meta.dirname, '..', 'runs', 'test-sanitized-findings.json');
    if (existsSync(outPath)) rmSync(outPath);

    const leakyExecutor: JourneyExecutor = (journey, perturbation) => {
      const baseEvent: RequestEvent = {
        index: 0,
        method: 'GET',
        url: `https://admin:${SENTINEL_PASS}@api.shop.test/orders?token=${SENTINEL_TOKEN}&page=1`,
        sentAt: 100,
        deliveredAt: 200,
        status: perturbation.kind === 'fail' ? 500 : 200,
        stepIndex: 1,
        completed: true,
        requestBody: { password: SENTINEL_PASS, bearer: `Bearer ${SENTINEL_TOKEN}` },
      };

      if (perturbation.kind === 'fail' && perturbation.mode === '500') {
        return Promise.resolve(
          makeValidRun(journey.id, perturbation, {
            visibleText: `Loading... Authorization: Bearer ${SENTINEL_TOKEN}`,
            domHtml: `<html><body><div class="spinner" aria-busy="true">Loading ${SENTINEL_JWT}</div></body></html>`,
            apiState: { secretToken: SENTINEL_TOKEN, loading: true },
            consoleErrors: [`UnhandledPromiseRejection: auth failed with Bearer ${SENTINEL_TOKEN}`],
            requestTimeline: [baseEvent],
          }),
        );
      }

      return Promise.resolve(
        makeValidRun(journey.id, perturbation, {
          requestTimeline: [baseEvent],
        }),
      );
    };

    const report = await runDetectionEngine(singleActionExplore, leakyExecutor, {
      outputPath: outPath,
      budget: { baselineCount: 2, confirmRuns: 3 },
    });

    expect(report.confirmedFindings).toHaveLength(1);
    const exportedJson = readFileSync(outPath, 'utf8');
    rmSync(outPath);

    expect(exportedJson).not.toContain(SENTINEL_TOKEN);
    expect(exportedJson).not.toContain(SENTINEL_PASS);
    expect(exportedJson).not.toContain(SENTINEL_JWT);
    expect(exportedJson).not.toContain('"requestBody":');
    expect(exportedJson).not.toContain('rawBaseline');
    expect(exportedJson).not.toContain('rawPerturbed');

    // Direct helper checks
    expect(sanitizeUrl(`https://u:${SENTINEL_PASS}@host.test/p?api_key=${SENTINEL_TOKEN}`)).not.toContain(
      SENTINEL_PASS,
    );
    expect(sanitizeText(`password=${SENTINEL_PASS} cookie=sid123`, { maxDiffLength: 30 })).toContain(
      '<REDACTED>',
    );
    const firstFinding = report.confirmedFindings[0];
    expect(firstFinding).toBeDefined();
    if (firstFinding) {
      const sanitized = sanitizeFinding(firstFinding);
      expect(sanitized.requestTimeline[0]?.requestBody).toBeUndefined();
    }
  });
});

describe('Phase 1.3: Strict execution validity', () => {
  const journey: Journey = {
    id: 'j-strict',
    name: 'Strict test',
    pageUrl: 'http://localhost:3000/app',
    template: 'failure',
    priority: 50,
    steps: [{ action: 'goto', url: 'http://localhost:3000/app' }, { action: 'click', selector: '#a' }],
  };

  it('rejects missing ExecutionMetadata by default and allows only with allowLegacyUnverifiedExecutor', () => {
    const run = makeValidRun(journey.id, { kind: 'none' });
    delete run.execution;

    expect(validateRunExecution(run, { kind: 'none' }, { journey }).valid).toBe(false);
    expect(
      validateRunExecution(run, { kind: 'none' }, {
        journey,
        allowLegacyUnverifiedExecutor: true,
      }).valid,
    ).toBe(true);
  });

  it('rejects journeyId mismatch, perturbation mismatch, contradictory metadata, and empty reorder order', () => {
    const wrongJourney = makeValidRun('other-journey', { kind: 'none' });
    expect(validateRunExecution(wrongJourney, { kind: 'none' }, { journey }).valid).toBe(false);

    const wrongPert = makeValidRun(journey.id, { kind: 'fail', requestIndex: 0, mode: 'abort' });
    expect(
      validateRunExecution(wrongPert, { kind: 'fail', requestIndex: 0, mode: '500' }, { journey }).valid,
    ).toBe(false);

    const contradictory = makeValidRun(journey.id, { kind: 'none' }, {
      execution: {
        status: 'ok',
        replayCompleted: true,
        perturbationApplied: false,
        timedOut: true,
      },
    });
    expect(validateRunExecution(contradictory, { kind: 'none' }, { journey }).valid).toBe(false);

    const emptyReorder = makeValidRun(
      journey.id,
      { kind: 'reorder', deliveryOrder: [1, 0] },
      {
        requestTimeline: [],
        execution: {
          status: 'ok',
          replayCompleted: true,
          perturbationApplied: true,
          observedOrder: [],
        },
      },
    );
    expect(
      validateRunExecution(emptyReorder, { kind: 'reorder', deliveryOrder: [1, 0] }, { journey }).valid,
    ).toBe(false);
  });
});

describe('Phase 1.4: Duplicate mutation correctness (repeatable vs unintended duplicate)', () => {
  it('returns PASS for intentionally repeatable mutations (repeatable: true)', () => {
    const repeatableJourney: Journey = {
      id: 'j-cart',
      name: 'Add to cart',
      pageUrl: 'http://localhost:3000/cart',
      template: 'repeat-click',
      priority: 80,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/cart' },
        { action: 'click', selector: '#add-item', httpMethod: 'POST', repeatable: true },
      ],
    };
    const base = makeValidRun(repeatableJourney.id, { kind: 'none' }, {
      apiState: { cartItems: [{ sku: 'A1', qty: 1 }] },
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/cart', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
      ],
    });
    const pert = makeValidRun(repeatableJourney.id, { kind: 'duplicate', stepIndex: 1, delayMs: 30 }, {
      apiState: { cartItems: [{ sku: 'A1', qty: 1 }, { sku: 'A1', qty: 1 }] },
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/cart', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
        { index: 1, method: 'POST', url: 'http://localhost:3000/api/cart', sentAt: 130, deliveredAt: 230, status: 201, completed: true },
      ],
    });

    const mask = buildNoiseMask([base, base]);
    const comp = compareRun(base, pert, mask);
    expect(classify(comp, pert.perturbation, { journey: repeatableJourney, baselineRef: base, perturbed: pert })).toBeNull();
  });

  it('downgrades distinct-item array growth (without duplicate payload) to SUSPECTED instead of CONFIRMED', () => {
    const base = makeValidRun('j-dup', { kind: 'none' }, {
      apiState: { items: [{ name: 'Item A', price: 10 }] },
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/items', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
      ],
    });
    const pert = makeValidRun('j-dup', { kind: 'duplicate', stepIndex: 1, delayMs: 30 }, {
      apiState: { items: [{ name: 'Item A', price: 10 }, { name: 'Item B', price: 20 }] },
      requestTimeline: [
        { index: 0, method: 'POST', url: 'http://localhost:3000/api/items', sentAt: 100, deliveredAt: 200, status: 201, completed: true },
        { index: 1, method: 'POST', url: 'http://localhost:3000/api/items', sentAt: 130, deliveredAt: 230, status: 201, completed: true },
      ],
    });

    const mask = buildNoiseMask([base, base]);
    const comp = compareRun(base, pert, mask);
    const cls = classify(comp, pert.perturbation);
    expect(cls?.verdict).toBe('SUSPECTED');
    expect(cls?.evidence.duplicateSideEffectsConfirmed).toBe(false);
  });
});

describe('Phase 1.5: Structured browser error evidence', () => {
  it('treats structured console-error logs as handled (PASS on fail) while page-error/unhandled-rejection are CONFIRMED', () => {
    const base = makeValidRun('j-err', { kind: 'none' });
    const mask = buildNoiseMask([base, base]);

    const loggedOnly = makeValidRun('j-err', { kind: 'fail', requestIndex: 0, mode: '500' }, {
      visibleText: 'Could not load data',
      domHtml: '<html><body><div role="alert">Could not load data</div></body></html>',
      consoleErrors: ['API error caught and logged by app'],
      browserErrors: [{ kind: 'console-error', message: 'API error caught and logged by app' }],
    });
    expect(classify(compareRun(base, loggedOnly, mask), loggedOnly.perturbation)).toBeNull();

    const unhandledRej = makeValidRun('j-err', { kind: 'fail', requestIndex: 0, mode: 'malformed' }, {
      visibleText: 'Could not load data',
      domHtml: '<html><body><div role="alert">Could not load data</div></body></html>',
      consoleErrors: ['SyntaxError: Unexpected token < in JSON'],
      browserErrors: [
        { kind: 'unhandled-rejection', message: 'SyntaxError: Unexpected token < in JSON' },
      ],
    });
    const cls = classify(compareRun(base, unhandledRej, mask), unhandledRej.perturbation);
    expect(cls?.verdict).toBe('CONFIRMED');
    expect(cls?.type).toBe('console-error');
  });
});

describe('Phase 1.6: Generic stale response detection via InputOutputBindings', () => {
  it('confirms stale product/pricing selection via generic DOM/API bindings without hardcoded query field', () => {
    const productJourney: Journey = {
      id: 'j-prod',
      name: 'Switch product selection',
      pageUrl: 'http://localhost:3000/products',
      template: 'parallel-actions',
      priority: 90,
      steps: [
        { action: 'goto', url: 'http://localhost:3000/products' },
        { action: 'click', selector: '#prod-a', value: 'sku-alpha' },
        { action: 'click', selector: '#prod-b', value: 'sku-beta' },
      ],
    };

    const base = makeValidRun(productJourney.id, { kind: 'none' }, {
      visibleText: 'Beta Pro $199',
      domHtml: '<html><body><section id="detail" data-product="sku-beta">Beta Pro $199</section></body></html>',
      apiState: { selectedProduct: 'sku-beta', price: 199 },
    });
    const pert = makeValidRun(productJourney.id, { kind: 'reorder', deliveryOrder: [1, 0] }, {
      visibleText: 'Alpha Lite $99',
      domHtml: '<html><body><section id="detail" data-product="sku-alpha">Alpha Lite $99</section></body></html>',
      apiState: { selectedProduct: 'sku-alpha', price: 99 },
    });

    const mask = buildNoiseMask([base, base]);
    const comp = compareRun(base, pert, mask);
    // Without explicit InputOutputBinding, generic DOM/API match stays SUSPECTED (Round 3 P1)
    const cls = classify(comp, pert.perturbation, {
      journey: productJourney,
      baselineRef: base,
      perturbed: pert,
    });
    expect(cls?.verdict).toBe('SUSPECTED');

    // Also test explicit custom InputOutputBinding
    const customBinding: InputOutputBinding = {
      id: 'custom-price-card',
      description: 'Reads displayed SKU from custom header',
      extractRenderedValue: (r) => (r.visibleText.includes('Beta') ? 'sku-beta' : 'sku-alpha'),
    };
    const baseNoAttr = { ...base, domHtml: '<html><body><p>Beta Pro</p></body></html>', apiState: {} };
    const pertNoAttr = { ...pert, domHtml: '<html><body><p>Alpha Lite</p></body></html>', apiState: {} };
    const clsCustom = classify(compareRun(baseNoAttr, pertNoAttr, buildNoiseMask([baseNoAttr, baseNoAttr])), pertNoAttr.perturbation, {
      journey: productJourney,
      baselineRef: baseNoAttr,
      perturbed: pertNoAttr,
      inputOutputBindings: [customBinding],
    });
    expect(clsCustom?.verdict).toBe('CONFIRMED');
    expect(clsCustom?.violatedInvariants).toEqual(['input-output-binding:custom-price-card']);
  });
});

describe('Phase 1.7: Stable request identities (origin preservation, malformed URLs, body validation)', () => {
  it('preserves sanitized origin so different hosts never collapse to the same request identity', () => {
    const a = normalizeRequestUrl('https://api-a.example.com/v1/orders?id=1');
    const b = normalizeRequestUrl('https://api-b.example.com/v1/orders?id=1');
    expect(a).toBe('https://api-a.example.com/v1/orders?id=1');
    expect(b).toBe('https://api-b.example.com/v1/orders?id=1');
    expect(a).not.toBe(b);
  });

  it('redacts userinfo and secrets even on malformed URLs, validates body fingerprints, and redacts form bodies', () => {
    const malformed = normalizeRequestUrl('http://user:pass123@bad host/api?token=secret99&ok=1');
    expect(malformed).not.toContain('pass123');
    expect(malformed).not.toContain('secret99');
    expect(malformed).toContain('ok=1');

    expect(isValidBodyFingerprint('deadbeef12345678')).toBe(true);
    expect(isValidBodyFingerprint('not-a-valid-hex!')).toBe(false);

    // Form-urlencoded bodies differing only in password produce identical redacted fingerprints
    const fp1 = fingerprintRequestBody('item=book&password=secret1');
    const fp2 = fingerprintRequestBody('item=book&password=secret2');
    expect(fp1).toBe(fp2);

    // Circular object does not throw
    const circular: Record<string, unknown> = { item: 'book' };
    circular['self'] = circular;
    expect(fingerprintRequestBody(circular)).toMatch(/^[0-9a-f]{16}$/);

    // Invalid caller-supplied fingerprint is ignored and recomputed safely
    const ids = assignRequestIdentities([
      {
        index: 0,
        method: 'POST',
        url: 'https://shop.test/api/pay',
        sentAt: 10,
        deliveredAt: 20,
        requestBodyFingerprint: 'INVALID_FP',
        requestBody: { item: 'book' },
      },
    ]);
    expect(ids[0]?.bodyFingerprint).toMatch(/^[0-9a-f]{16}$/);
  });
});
