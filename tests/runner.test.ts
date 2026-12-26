import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Journey, JourneyExecutor, Perturbation } from '../src/contracts.js';
import { close, launch } from '../src/engine/browser.js';
import { createRunner } from '../src/engine/runner.js';
import { startDemoServer, type DemoServer } from './fixtures/demoServer.js';

let browser: Browser;
let server: DemoServer;
let run: JourneyExecutor;

const searchJourney = (): Journey => ({
  id: 'j-search',
  name: 'search',
  pageUrl: `${server.url}/shop`,
  template: 'rapid-reinput',
  priority: 1,
  steps: [
    { action: 'goto', url: `${server.url}/shop` },
    { action: 'input', selector: '#search', value: 're', actionId: 'search' },
    { action: 'input', selector: '#search', value: 'react', delayMs: 40, actionId: 'search' },
  ],
});

const payJourney = (): Journey => ({
  id: 'j-pay',
  name: 'pay',
  pageUrl: `${server.url}/checkout`,
  template: 'repeat-click',
  priority: 1,
  steps: [
    { action: 'goto', url: `${server.url}/checkout` },
    { action: 'click', selector: '#pay-btn', actionId: 'pay', httpMethod: 'POST' },
  ],
});

const go = (j: Journey, p: Perturbation, timeoutMs?: number) =>
  run(j, p, timeoutMs ? { timeoutMs } : undefined);

beforeAll(async () => {
  browser = await launch();
  server = await startDemoServer();
  const outDir = await mkdtemp(join(tmpdir(), 'ooo-run-'));
  run = createRunner({
    browser,
    origin: server.url,
    outDir,
    stallMs: 800,
    allowMutations: true,
    resetUrl: `${server.url}/__reset`,
    apiProbes: ['/api/orders'],
  });
}, 60_000);

afterAll(async () => {
  await close(browser);
  await server.close();
});

describe('runJourney', () => {
  it('records a complete baseline run', async () => {
    const r = await go(searchJourney(), { kind: 'none' });
    expect(r.execution).toMatchObject({ status: 'ok', replayCompleted: true, perturbationApplied: true, isolationStatus: 'isolated' });
    expect(r.requestTimeline).toHaveLength(2);
    expect(r.requestTimeline.map((e) => e.index)).toEqual([0, 1]);
    for (const e of r.requestTimeline) {
      expect(e.completed).toBe(true);
      expect(e.deliveredAt).toBeGreaterThanOrEqual(e.sentAt);
    }
    expect(r.finalUrl).toBe(`${server.url}/shop`);
    expect(r.visibleText).toContain('Toggle dark mode');
    expect(r.domHtml).not.toContain('<script');
    expect(r.apiState['/api/orders']).toEqual({ orders: [] });
  });

  it('delivers responses in the requested order and reports observedOrder', async () => {
    const natural = await go(searchJourney(), { kind: 'none' });
    const naturalOrder = [...natural.requestTimeline].sort((a, b) => a.deliveredAt - b.deliveredAt).map((e) => e.index);
    expect(naturalOrder).toEqual([1, 0]); // short query is slower: already out of order

    const fwd = await go(searchJourney(), { kind: 'reorder', deliveryOrder: [0, 1] });
    expect(fwd.execution?.perturbationApplied).toBe(true);
    expect(fwd.execution?.observedOrder).toEqual([0, 1]);
    expect(fwd.visibleText).toContain('result-for-react');

    const rev = await go(searchJourney(), { kind: 'reorder', deliveryOrder: [1, 0] });
    expect(rev.execution?.observedOrder).toEqual([1, 0]);
    expect(rev.visibleText).toContain('result-for-re');
    expect(rev.visibleText).not.toContain('result-for-react');
  }, 30_000);

  it('flags a reorder as not applied when expected requests never arrive', async () => {
    const r = await go(searchJourney(), { kind: 'reorder', deliveryOrder: [0, 1, 2] });
    expect(r.execution?.perturbationApplied).toBe(false);
    expect(r.execution?.missingRequests).toEqual(['request#2']);
  });

  it('injects all four failure modes', async () => {
    const r500 = await go(searchJourney(), { kind: 'fail', requestIndex: 1, mode: '500' });
    expect(r500.requestTimeline[1]).toMatchObject({ status: 500, failedMode: '500', completed: true });
    expect(r500.execution?.perturbationApplied).toBe(true);
    expect(r500.consoleErrors.join('\n')).toMatch(/500|Uncaught/);

    const abort = await go(searchJourney(), { kind: 'fail', requestIndex: 1, mode: 'abort' });
    expect(abort.requestTimeline[1]).toMatchObject({ failedMode: 'abort' });

    const bad = await go(searchJourney(), { kind: 'fail', requestIndex: 1, mode: 'malformed' });
    expect(bad.requestTimeline[1]?.status).toBe(200);
    expect(bad.consoleErrors.join('\n')).toMatch(/Uncaught SyntaxError|JSON/);

    const hung = await go(searchJourney(), { kind: 'fail', requestIndex: 1, mode: 'timeout' });
    expect(hung.requestTimeline[1]).toMatchObject({ failedMode: 'timeout', completed: false });
    expect(hung.requestTimeline[1]?.deliveredAt).toBeGreaterThanOrEqual(hung.requestTimeline[1]?.sentAt ?? 0);
  }, 30_000);

  it('does not claim a fault was applied to a request that never happened', async () => {
    const r = await go(searchJourney(), { kind: 'fail', requestIndex: 9, mode: '500' });
    expect(r.execution?.perturbationApplied).toBe(false);
  });

  it('double-submits and resets the backend between runs', async () => {
    const base = await go(payJourney(), { kind: 'none' });
    expect(base.apiState['/api/orders']).toEqual({ orders: [{ id: 1, item: 'Blue Widget', total: 19 }] });
    const dup = await go(payJourney(), { kind: 'duplicate', stepIndex: 1, delayMs: 30 });
    expect(dup.execution?.perturbationApplied).toBe(true);
    expect(dup.execution?.duplicateInteraction).toEqual({
      stepIndex: 1,
      attemptsExecuted: 2,
      suppressedByClientUi: false,
    });
    expect(dup.execution?.resetVerified).toBe(true);
    expect(dup.requestTimeline.filter((e) => e.method === 'POST')).toHaveLength(2);
    expect(dup.apiState['/api/orders']).toEqual({ orders: [{ id: 1, item: 'Blue Widget', total: 19 }, { id: 2, item: 'Blue Widget', total: 19 }] });
    const again = await go(payJourney(), { kind: 'none' });
    expect(again.apiState['/api/orders']).toEqual({ orders: [{ id: 1, item: 'Blue Widget', total: 19 }] }); // reset worked
  });

  it('probes a hung request and holds for the probe window', async () => {
    const r = await go(searchJourney(), { kind: 'hang', requestIndex: 0, probeTimeoutMs: 1000 });
    expect(r.execution?.perturbationApplied).toBe(true);
    expect(r.hangProbe?.elapsedMs).toBeGreaterThanOrEqual(1000);
    expect(r.hangProbe?.attemptedControls).toContain('link');
    expect(r.hangProbe?.linkResponded).toBe(true);
  }, 30_000);

  it('shows the hung page in the screenshot, not the page the probe left behind', async () => {
    const j: Journey = { ...searchJourney(), id: 'orders', pageUrl: `${server.url}/orders`, steps: [{ action: 'click', selector: '#load-orders' }] };
    const hung = await go(j, { kind: 'hang', requestIndex: 0, probeTimeoutMs: 500 });
    const stuck = await go(j, { kind: 'fail', requestIndex: 0, mode: 'timeout' });
    const idle = await go({ ...j, steps: [] }, { kind: 'none' });
    const [a, b, c] = await Promise.all([hung, stuck, idle].map(r => readFile(r.screenshotPath)));
    expect(a?.equals(b as Buffer)).toBe(true);
    expect(a?.equals(c as Buffer)).toBe(false);
  }, 30_000);

  it('releases a held response after navigating away', async () => {
    const dest = `${server.url}/orders`;
    const r = await go(searchJourney(), { kind: 'navigate-away', requestIndex: 0, navigateToUrl: dest, releaseAfterMs: 200 });
    expect(r.execution?.perturbationApplied).toBe(true);
    expect(r.finalUrl).toBe(dest);
    expect(r.requestTimeline[0]?.completed).toBe(true);
  }, 30_000);

  it('returns replay-failed (not a crash) when a selector is missing', async () => {
    const j = searchJourney();
    j.steps[1] = { action: 'click', selector: '#nope' };
    const r = await go(j, { kind: 'none' });
    expect(r.execution?.status).toBe('replay-failed');
    expect(r.execution?.replayCompleted).toBe(false);
    expect(r.visibleText).toContain('Toggle dark mode'); // still snapshotted
  }, 30_000);

  it('returns a complete result with status timeout when the run budget is exceeded', async () => {
    const r = await go(searchJourney(), { kind: 'hang', requestIndex: 0, probeTimeoutMs: 20_000 }, 6000); // leaves the probe time to come back from the link it tries
    expect(r.execution).toMatchObject({ status: 'timeout', timedOut: true });
    expect(r.visibleText).toContain('Toggle dark mode');
    expect(r.requestTimeline.length).toBeGreaterThan(0);
    expect(r.durationMs).toBeLessThan(8000);
  }, 30_000);

  it('serializes concurrent callers so the backend reset stays valid', async () => {
    const [a, b] = await Promise.all([
      go(payJourney(), { kind: 'none' }),
      go(payJourney(), { kind: 'none' }),
    ]);
    expect(a.apiState['/api/orders']).toEqual({ orders: [{ id: 1, item: 'Blue Widget', total: 19 }] });
    expect(b.apiState['/api/orders']).toEqual({ orders: [{ id: 1, item: 'Blue Widget', total: 19 }] });
  }, 30_000);

  it('reports shared isolation when concurrency is above 1', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'ooo-run-'));
    const parallel = createRunner({
      browser,
      origin: server.url,
      outDir,
      concurrency: 2,
      allowMutations: true,
      requireResetForMutations: false,
    });
    const r = await parallel(payJourney(), { kind: 'none' });
    expect(r.execution?.isolationStatus).toBe('shared');
  }, 30_000);

  it('honours cancellation', async () => {
    const ac = new AbortController();
    const p = run(searchJourney(), { kind: 'hang', requestIndex: 0, probeTimeoutMs: 5000 }, { signal: ac.signal });
    setTimeout(() => {
      ac.abort();
    }, 700);
    const r = await p;
    expect(r.execution).toMatchObject({
      status: 'cancelled',
      cancelled: true,
      underlyingCancelled: true,
      cleanupAcknowledged: true,
    });
  }, 30_000);
});
