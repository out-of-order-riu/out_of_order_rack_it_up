// A tiny local buggy/fixed pair, plus four negative controls, for the full protocol without Docker.
//   buggy      renders whichever search reply arrives last
//   fixed      ignores replies to superseded queries
//   abort      aborts the previous request when a new query starts (reversal cannot apply)
//   impatient  ignores superseded replies (like fixed), renders after a 500 ms animation, and shows an
//              error when any reply took over 400 ms: delay alone breaks it, order does not
import { createServer } from 'node:http';
import { test, expect } from './index.js';
import type { Page } from '@playwright/test';

const origin = process.env.OUTOFORDER_ORIGIN ?? 'http://127.0.0.1:19940';
const RECIPES = ['Apple Pie', 'Banana Bread', 'Cherry Tart'];
const PAGE = `<!doctype html><meta charset="utf-8"><title>Search</title>
<input id="q" aria-label="Search"><p id="error"></p><ul id="results"></ul>
<script>
  const mode = location.search.slice(1);
  let latest = 0;
  let controller;
  document.getElementById('q').addEventListener('input', async event => {
    const id = ++latest;
    if (mode === 'abort') { controller?.abort(); controller = new AbortController(); }
    const started = performance.now();
    let items;
    try {
      const response = await fetch('/api/search?q=' + encodeURIComponent(event.target.value), mode === 'abort' ? { signal: controller.signal } : {});
      items = await response.json();
    } catch { return; }
    if (mode === 'impatient' && performance.now() - started > 400) document.getElementById('error').textContent = 'Search timed out';
    if (mode !== 'buggy' && id !== latest) return;
    if (mode === 'impatient') await new Promise(resolve => setTimeout(resolve, 500));
    document.getElementById('results').replaceChildren(...items.map(text => Object.assign(document.createElement('li'), { textContent: text })));
  });
</script>`;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', origin);
  if (url.pathname === '/api/search') {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify(RECIPES.filter(r => r.toLowerCase().includes(q))));
  }
  res.setHeader('content-type', 'text/html');
  res.end(PAGE);
});

const search = (q: string) => ({ id: `search-${q}`, method: 'GET' as const, path: '/api/search', query: { q } });
test.use({
  baseURL: async ({}, use) => {
    const { hostname, port } = new URL(origin);
    await new Promise<void>(resolve => server.listen(Number(port), hostname, resolve));
    await use(origin);
    await new Promise(resolve => server.close(resolve));
  },
  oooCase: { operations: [search('apple'), search('banana')], pair: { earlier: 'search-apple', later: 'search-banana' }, renderSignal: 'later-rendered' },
});

const results = (page: Page) => page.locator('#results li');

/** Type apple, then banana, and judge the final screen. Options turn the flow into a negative control. */
async function searchTwice(page: Page, ooo: { pending(id: string): Promise<void>; rendered(): Promise<void>; settled(): Promise<void> },
  mode: string, options: { waitForFirst?: boolean; judgeOutsideStep?: boolean } = {}) {
  await page.goto('/?' + mode);
  const box = page.getByLabel('Search');
  await box.fill('apple');
  await ooo.pending('search-apple');
  if (options.waitForFirst) await expect(results(page)).toHaveText(['Apple Pie'], { timeout: 15_000 });
  await box.fill('banana');
  await ooo.pending('search-banana');
  await expect(results(page).filter({ hasText: 'Banana Bread' })).toBeVisible();
  await ooo.rendered();
  await ooo.settled();
  await page.waitForTimeout(300); // let a late reply render before judging
  if (options.judgeOutsideStep) await expect(results(page)).toHaveText(['Banana Bread'], { timeout: 1_000 });
  await test.step('ooo:assert:results-show-latest', async () => {
    await expect(box).toHaveValue('banana');
    await expect(page.locator('#error')).toBeEmpty();
    if (!options.judgeOutsideStep) await expect(results(page)).toHaveText(['Banana Bread'], { timeout: 1_000 });
  });
}

for (const variant of ['buggy', 'fixed']) {
  test(`${variant} search shows the latest results`, async ({ page, ooo }) => { await searchTwice(page, ooo, variant); });
}
test('control: the app aborts the earlier search', async ({ page, ooo }) => { await searchTwice(page, ooo, 'abort'); });
test('control: the test waits for the first result', async ({ page, ooo }) => { await searchTwice(page, ooo, 'buggy', { waitForFirst: true }); });
test('control: the page gives up on slow replies', async ({ page, ooo }) => { await searchTwice(page, ooo, 'impatient'); });
test('control: stale result checked outside the named step', async ({ page, ooo }) => { await searchTwice(page, ooo, 'buggy', { judgeOutsideStep: true }); });
