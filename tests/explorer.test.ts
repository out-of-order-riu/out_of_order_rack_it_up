import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { close, launch } from '../src/engine/browser.js';
import { explore } from '../src/engine/explorer.js';
import { generateJourneys } from '../src/detect/journeys.js';
import { startDemoServer, type DemoServer } from './fixtures/demoServer.js';
import type { ExploreResult } from '../src/contracts.js';

let browser: Browser;
let server: DemoServer;
let result: ExploreResult;

beforeAll(async () => {
  browser = await launch();
  server = await startDemoServer();
  result = await explore(browser, server.url, { maxDepth: 2 });
}, 120_000);

afterAll(async () => {
  await close(browser);
  await server.close();
});

const find = (sel: string) => result.actions.find((a) => a.selector === sel);

describe('explorer', () => {
  it('discovers separate hash routes but collapses plain anchors', async () => {
    const url = server.url + '/orders';
    const r = await explore(browser, url, { maxDepth: 0, seedUrls: [url + '#details', url + '#/history'] });
    expect(r.actions.filter(a => a.selector === '#load-orders').map(a => a.pageUrl))
      .toEqual([url, url + '#/history']);
  }, 60_000);

  it('crawls seed URLs the link graph would not reach at this depth', async () => {
    const r = await explore(browser, `${server.url}/shop`, { maxDepth: 0, seedUrls: [`${server.url}/orders`, 'https://example.com/x'] });
    expect(r.actions.some((a) => a.selector === '#load-orders')).toBe(true);
    expect(r.actions.every((a) => a.pageUrl.startsWith(server.url))).toBe(true);
  }, 60_000);

  it('finds the search input as async, overlapping GET with sample values', () => {
    expect(find('#search')).toMatchObject({
      kind: 'input',
      async: true,
      overlapping: true,
      httpMethod: 'GET',
      requestUrlPattern: '/api/search',
      sampleValues: ['re', 'react'],
    });
  });

  it('finds the pay button as an async POST', () => {
    expect(find('#pay-btn')).toMatchObject({ async: true, httpMethod: 'POST', requestUrlPattern: '/api/orders' });
  });

  it('finds the load-orders button as async', () => {
    expect(find('#load-orders')).toMatchObject({ async: true, requestUrlPattern: '/api/orders/history' });
  });

  it('marks a purely local click as not async', () => {
    expect(find('#theme-toggle')).toMatchObject({ kind: 'click', async: false });
  });

  it('skips destructive controls and stays on the origin', () => {
    expect(find('#logout')).toBeUndefined();
    expect(result.actions.some((a) => a.targetUrl?.includes('example.com'))).toBe(false);
    expect(result.actions.every((a) => a.pageUrl.startsWith(server.url))).toBe(true);
  });

  it('records same-origin links as navigation targets', () => {
    expect(result.actions.some((a) => a.kind === 'link' && a.targetUrl === `${server.url}/shop`)).toBe(true);
  });

  it('produces output B journey generator accepts', () => {
    const journeys = generateJourneys(result.actions);
    expect(journeys.length).toBeGreaterThan(0);
    expect(journeys.some((j) => j.template === 'rapid-reinput')).toBe(true);
  });
});

import { rankCandidates } from '../src/engine/explorer.js';
describe('rankCandidates', () => {
  it('puts text/search inputs first, keeps DOM order otherwise, and is deterministic', () => {
    const c = [{ tag: 'button', id: 'b1' }, { tag: 'select', id: 's' }, { tag: 'input', type: 'search', id: 'q' },
      { tag: 'input', type: 'checkbox', id: 'c' }, { tag: 'textarea', id: 't' }, { tag: 'button', id: 'b2' }];
    const ids = rankCandidates(c).map((x) => x.id);
    expect(ids).toEqual(['q', 't', 'b1', 's', 'c', 'b2']);
    expect(rankCandidates(c).map((x) => x.id)).toEqual(ids);
    expect(c[0]?.id).toBe('b1'); // input array is not mutated
  });
});
