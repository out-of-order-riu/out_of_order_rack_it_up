import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InputOutputBinding } from '../src/contracts.js';
import { runDetectionEngine } from '../src/detect/engine.js';
import { close, launch } from '../src/engine/browser.js';
import { explore } from '../src/engine/explorer.js';
import { createRunner } from '../src/engine/runner.js';
import { startDemoServer, type DemoServerOptions } from './fixtures/demoServer.js';

let browser: Browser;

const searchResultBinding: InputOutputBinding = {
  id: 'demo-shop-search-results',
  description: 'Settled #results text must match the latest submitted search query',
  appliesTo: (j) => j.template === 'rapid-reinput',
  extractRenderedValue: (run) => {
    const match = /result-for-([a-zA-Z0-9_-]+)/.exec(run.visibleText);
    return match?.[1];
  },
};

beforeAll(async () => {
  browser = await launch();
}, 60_000);

afterAll(async () => {
  await close(browser);
}, 30_000);

async function scan(
  serverOptions: DemoServerOptions,
  options: { withSearchInvariant?: boolean } = {},
) {
  const server = await startDemoServer(serverOptions);
  try {
    const outDir = await mkdtemp(join(tmpdir(), 'ooo-e2e-'));
    // Crawler runs in default read-only mode (allowMutations: false) — zero POSTs reach the server!
    const explored = await explore(browser, server.url, { maxDepth: 2 });
    expect(server.postOrdersCount).toBe(0);

    const annotated = {
      ...explored,
      actions: explored.actions.map((a) =>
        a.label === 'Pay now' ? { ...a, mutationSemantics: 'idempotent' as const } : a,
      ),
    };
    const runner = createRunner({
      browser,
      origin: server.url,
      outDir,
      allowMutations: true,
      resetUrl: `${server.url}/__reset`,
      apiProbes: ['/api/orders'],
      timeoutObserveMs: 800,
    });
    return await runDetectionEngine(annotated, runner, {
      executorSupportsCancellation: true,
      safetyPolicy: {
        allowMutations: true,
        environment: 'isolated-disposable',
        isolationVerified: true,
        allowedOrigins: [server.url],
      },
      ...(options.withSearchInvariant ? { inputOutputBindings: [searchResultBinding] } : {}),
    });
  } finally {
    await server.close();
  }
}

describe('end to end through the real browser (Phase 6)', () => {
  it('buggy app (invariant-assisted): confirms baseline-existing search race [1, 0], double-submit, and failure handling 3/3', async () => {
    const report = await scan({ fixed: false, searchDelayMode: 'short-slower' }, { withSearchInvariant: true });

    const searchFinding = report.confirmedFindings.find((f) => f.type === 'race-reorder');
    expect(searchFinding).toBeDefined();
    expect(searchFinding?.verdict).toBe('CONFIRMED');
    expect(searchFinding?.violationOrigin).toBe('reproduced');
    expect(searchFinding?.reproductions).toEqual({ passed: 3, total: 3 });
    expect(searchFinding?.failingOrder).toMatchObject({ kind: 'reorder', deliveryOrder: [1, 0] });
    // Must NOT flag the passing order [0, 1] as a suspected race!
    expect(
      report.suspectedFindings.some(
        (f) => f.type === 'race-reorder' && f.failingOrder.kind === 'reorder' && f.failingOrder.deliveryOrder.join(',') === '0,1',
      ),
    ).toBe(false);

    expect(
      report.confirmedFindings.some((f) => f.type === 'double-submit' && f.reproductions.passed === 3),
    ).toBe(true);
    expect(
      report.confirmedFindings.some((f) => f.failingOrder.kind === 'fail' && f.reproductions.passed === 3),
    ).toBe(true);
    expect(report.inconclusiveExperiments).toEqual([]);
  }, 240_000);

  it('buggy app (unassisted black-box): confirms structural bugs without falsely promoting unannotated search race', async () => {
    const report = await scan({ fixed: false, searchDelayMode: 'short-slower' }, { withSearchInvariant: false });
    expect(
      report.confirmedFindings.some((f) => f.type === 'double-submit' && f.reproductions.passed === 3),
    ).toBe(true);
    expect(report.confirmedFindings.some((f) => f.failingOrder.kind === 'fail')).toBe(true);
    // Without an explicit semantic invariant, search divergence remains SUSPECTED (never CONFIRMED).
    expect(report.confirmedFindings.some((f) => f.type === 'race-reorder')).toBe(false);
    expect(report.suspectedFindings.some((f) => f.type === 'race-reorder')).toBe(true);
    expect(report.inconclusiveExperiments).toEqual([]);
  }, 240_000);

  it('buggy app (clean baseline + perturbation-induced): confirms search race as perturbation-induced', async () => {
    const report = await scan({ fixed: false, searchDelayMode: 'short-faster' }, { withSearchInvariant: true });
    const searchFinding = report.confirmedFindings.find((f) => f.type === 'race-reorder');
    expect(searchFinding).toBeDefined();
    expect(searchFinding?.violationOrigin).toBe('perturbation-induced');
    expect(searchFinding?.reproductions).toEqual({ passed: 3, total: 3 });
    expect(searchFinding?.failingOrder).toMatchObject({ kind: 'reorder', deliveryOrder: [1, 0] });
  }, 240_000);

  it('buggy app (intermittently racy baseline): confirms search race via schedule reproduction despite flaky baseline', async () => {
    const report = await scan(
      { fixed: false, searchDelayMode: 'flaky-out-of-order' },
      { withSearchInvariant: true },
    );
    const searchFinding = report.confirmedFindings.find((f) => f.type === 'race-reorder');
    expect(searchFinding).toBeDefined();
    expect(searchFinding?.verdict).toBe('CONFIRMED');
    expect(searchFinding?.reproductions).toEqual({ passed: 3, total: 3 });
  }, 240_000);

  it('fixed app (naturally out-of-order but correct): zero confirmed and zero suspected findings with valid experiments', async () => {
    const report = await scan({ fixed: true, searchDelayMode: 'short-slower' }, { withSearchInvariant: true });
    expect(report.stats.totalRunsExecuted).toBeGreaterThan(10);
    expect(report.inconclusiveExperiments).toEqual([]);
    expect(report.confirmedFindings).toEqual([]);
    expect(report.suspectedFindings).toEqual([]);
  }, 240_000);
});
