import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Journey } from '../src/contracts.js';
import { close, launch } from '../src/engine/browser.js';
import { explore } from '../src/engine/explorer.js';
import { createRunner } from '../src/engine/runner.js';
import { isReadOnlyMethod, isWebSocketInScope } from '../src/engine/scope.js';
import { startDemoServer } from './fixtures/demoServer.js';

let browser: Browser;

beforeAll(async () => {
  browser = await launch();
}, 60_000);

afterAll(async () => {
  await close(browser);
}, 30_000);

describe('Execution safety enforcement (Phase 2)', () => {
  it('classifies HTTP methods and WebSocket origins conservatively', () => {
    expect(isReadOnlyMethod('GET')).toBe(true);
    expect(isReadOnlyMethod('HEAD')).toBe(true);
    expect(isReadOnlyMethod('OPTIONS')).toBe(true);
    expect(isReadOnlyMethod('POST')).toBe(false);
    expect(isReadOnlyMethod('PUT')).toBe(false);
    expect(isReadOnlyMethod('PATCH')).toBe(false);
    expect(isReadOnlyMethod('DELETE')).toBe(false);

    expect(isWebSocketInScope('ws://127.0.0.1:3000/live', 'http://127.0.0.1:3000')).toBe(true);
    expect(isWebSocketInScope('wss://127.0.0.1:3000/live', 'http://127.0.0.1:3000')).toBe(false);
    expect(isWebSocketInScope('ws://evil.example/live', 'http://127.0.0.1:3000')).toBe(false);
  });

  it('read-only explorer discovers POST actions and forms without sending mutations to the backend', async () => {
    const server = await startDemoServer({ includeForm: true });
    try {
      const explored = await explore(browser, server.url, { maxDepth: 2 });
      const pay = explored.actions.find((a) => a.selector === '#pay-btn');
      expect(pay).toMatchObject({
        async: true,
        httpMethod: 'POST',
        requestUrlPattern: '/api/orders',
      });
      // Independently verified on the fixture server: ZERO POST requests reached the backend.
      expect(server.postOrdersCount).toBe(0);
      expect(server.formPostCount).toBe(0);
      expect(server.orders).toBe(0);
    } finally {
      await server.close();
    }
  }, 60_000);

  it('read-only runner does not call /__reset and blocks mutating journeys before backend contact', async () => {
    const server = await startDemoServer();
    try {
      const outDir = await mkdtemp(join(tmpdir(), 'ooo-safe-ro-'));
      const runner = createRunner({
        browser,
        origin: server.url,
        outDir,
        // allowMutations defaults to false; resetUrl defaults to null
      });

      const readJourney: Journey = {
        id: 'j-search-ro',
        name: 'Read-only search',
        pageUrl: `${server.url}/shop`,
        template: 'rapid-reinput',
        priority: 1,
        steps: [
          { action: 'goto', url: `${server.url}/shop` },
          { action: 'input', selector: '#search', value: 're' },
        ],
      };
      const readRes = await runner(readJourney, { kind: 'none' });
      expect(readRes.execution?.status).toBe('ok');
      expect(readRes.execution?.resetVerified).toBe(false);
      expect(server.resetCount).toBe(0);

      // Mutating journey with explicit httpMethod: 'POST' is refused pre-execution
      const payJourney: Journey = {
        id: 'j-pay-ro',
        name: 'Pay blocked',
        pageUrl: `${server.url}/checkout`,
        template: 'repeat-click',
        priority: 1,
        steps: [
          { action: 'goto', url: `${server.url}/checkout` },
          { action: 'click', selector: '#pay-btn', httpMethod: 'POST' },
        ],
      };
      const blockedMeta = await runner(payJourney, { kind: 'none' });
      expect(blockedMeta.execution?.status).toBe('replay-failed');
      expect(server.postOrdersCount).toBe(0);

      // Even a journey that omits httpMethod on its step is blocked at the network route layer!
      const sneakyJourney: Journey = {
        id: 'j-pay-sneaky',
        name: 'Unannotated POST click',
        pageUrl: `${server.url}/checkout`,
        template: 'failure',
        priority: 1,
        steps: [
          { action: 'goto', url: `${server.url}/checkout` },
          { action: 'click', selector: '#pay-btn' },
        ],
      };
      const blockedNetwork = await runner(sneakyJourney, { kind: 'none' });
      expect(blockedNetwork.execution?.status).toBe('replay-failed');
      expect(server.postOrdersCount).toBe(0);
      expect(server.resetCount).toBe(0);
    } finally {
      await server.close();
    }
  }, 60_000);

  it('fails closed when resetUrl is out of scope or returns non-2xx for a mutating run', async () => {
    const server = await startDemoServer();
    try {
      const outDir = await mkdtemp(join(tmpdir(), 'ooo-safe-reset-'));
      const payJourney: Journey = {
        id: 'j-pay-reset',
        name: 'Pay reset fail-closed',
        pageUrl: `${server.url}/checkout`,
        template: 'repeat-click',
        priority: 1,
        steps: [
          { action: 'goto', url: `${server.url}/checkout` },
          { action: 'click', selector: '#pay-btn', httpMethod: 'POST' },
        ],
      };

      const crossOriginReset = createRunner({
        browser,
        origin: server.url,
        outDir,
        allowMutations: true,
        resetUrl: 'https://example.com/__reset',
      });
      const r1 = await crossOriginReset(payJourney, { kind: 'none' });
      expect(r1.execution?.status).toBe('replay-failed');
      expect(r1.execution?.resetVerified).toBe(false);
      expect(r1.execution?.failureReason).toMatch(/outside verified origin/i);
      expect(server.postOrdersCount).toBe(0);

      const brokenReset = createRunner({
        browser,
        origin: server.url,
        outDir,
        allowMutations: true,
        resetUrl: `${server.url}/nonexistent-reset`,
      });
      const r2 = await brokenReset(payJourney, { kind: 'none' });
      expect(r2.execution?.status).toBe('replay-failed');
      expect(r2.execution?.resetVerified).toBe(false);
      expect(r2.execution?.failureReason).toMatch(/HTTP 404|reset/i);
      expect(server.postOrdersCount).toBe(0);

      // Even an UNANNOTATED journey (omitting httpMethod) must fail closed when reset failed!
      const unannotatedPayJourney: Journey = {
        id: 'j-pay-unannotated-reset',
        name: 'Unannotated pay after reset failure',
        pageUrl: `${server.url}/checkout`,
        template: 'failure',
        priority: 1,
        steps: [
          { action: 'goto', url: `${server.url}/checkout` },
          { action: 'click', selector: '#pay-btn' },
        ],
      };
      const r3 = await brokenReset(unannotatedPayJourney, { kind: 'none' });
      expect(r3.execution?.status).toBe('replay-failed');
      expect(r3.execution?.resetVerified).toBe(false);
      expect(server.postOrdersCount).toBe(0);
    } finally {
      await server.close();
    }
  }, 60_000);

  it('blocks cross-origin 302 redirects across reset endpoints, API probes, explorer fetch, and runner fetch', async () => {
    let externalHits = 0;
    const externalServer: Server = createServer((_req, res) => {
      externalHits += 1;
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ leaked: true }));
    });
    await new Promise<void>((r) => externalServer.listen(0, '127.0.0.1', r));
    const extPort = (externalServer.address() as AddressInfo).port;
    const externalOrigin = `http://127.0.0.1:${extPort}`;

    const targetServer: Server = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://x');
      if (u.pathname === '/__reset-redirect' && req.method === 'POST') {
        res.statusCode = 302;
        res.setHeader('location', `${externalOrigin}/steal-reset`);
        res.end();
      } else if (u.pathname === '/api/probe-redirect') {
        res.statusCode = 302;
        res.setHeader('location', `${externalOrigin}/steal-probe`);
        res.end();
      } else if (u.pathname === '/api/fetch-redirect') {
        res.statusCode = 302;
        res.setHeader('location', `${externalOrigin}/steal-fetch`);
        res.end();
      } else {
        res.setHeader('content-type', 'text/html');
        res.end(`<!doctype html><html><body>
          <button id="redir-btn">Trigger redirect</button>
          <div id="out"></div>
          <script>
            document.getElementById('redir-btn').addEventListener('click', async () => {
              try {
                const r = await fetch('/api/fetch-redirect');
                document.getElementById('out').textContent = await r.text();
              } catch {
                document.getElementById('out').textContent = 'blocked';
              }
            });
          </script>
        </body></html>`);
      }
    });
    await new Promise<void>((r) => targetServer.listen(0, '127.0.0.1', r));
    const targetPort = (targetServer.address() as AddressInfo).port;
    const targetOrigin = `http://127.0.0.1:${targetPort}`;

    try {
      const outDir = await mkdtemp(join(tmpdir(), 'ooo-safe-redir-'));

      // 1. Explorer blocks cross-origin fetch 302 redirect
      await explore(browser, targetOrigin, { maxDepth: 0 });
      expect(externalHits).toBe(0);

      // 2. Runner blocks reset endpoint 302 redirect
      const resetRedirRunner = createRunner({
        browser,
        origin: targetOrigin,
        outDir,
        allowMutations: true,
        resetUrl: `${targetOrigin}/__reset-redirect`,
      });
      const redirJourney: Journey = {
        id: 'j-redir',
        name: 'Redirect test',
        pageUrl: targetOrigin,
        template: 'failure',
        priority: 1,
        steps: [
          { action: 'goto', url: targetOrigin },
          { action: 'click', selector: '#redir-btn' },
        ],
      };
      const resetRes = await resetRedirRunner(redirJourney, { kind: 'none' });
      expect(resetRes.execution?.status).toBe('replay-failed');
      expect(resetRes.execution?.resetVerified).toBe(false);
      expect(resetRes.execution?.failureReason).toMatch(/redirect/i);
      expect(externalHits).toBe(0);

      // 3. Runner blocks both API probe 302 redirect and browser fetch 302 redirect
      const probeAndFetchRunner = createRunner({
        browser,
        origin: targetOrigin,
        outDir,
        allowMutations: false,
        apiProbes: ['/api/probe-redirect'],
      });
      const runRes = await probeAndFetchRunner(redirJourney, { kind: 'none' });
      expect(runRes.execution?.status).toBe('ok');
      expect(runRes.apiState['/api/probe-redirect']).toBeUndefined();
      expect(externalHits).toBe(0);
    } finally {
      externalServer.closeAllConnections();
      targetServer.closeAllConnections();
      await Promise.all([
        new Promise<void>((r) => {
          externalServer.close(() => {
            r();
          });
        }),
        new Promise<void>((r) => {
          targetServer.close(() => {
            r();
          });
        }),
      ]);
    }
  }, 60_000);
});
