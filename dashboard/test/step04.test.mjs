import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'laptop', width: 1024, height: 768 },
  { name: 'mobile', width: 375, height: 812 },
];

test('hosted showcase covers scenario cards, V2 stages/dispositions, unknown-hash fallback, and responsive viewports', async t => {
  const root = new URL('../showcase-dist/', import.meta.url);
  const files = new Map([['/', readFileSync(new URL('index.html', root))]]);
  for (const file of readdirSync(new URL('assets/', root))) {
    files.set('/assets/' + file, readFileSync(new URL('assets/' + file, root)));
  }
  const server = createServer((req, res) => {
    if (!files.has(req.url)) return res.writeHead(404).end();
    const type = req.url.endsWith('.js') ? 'text/javascript' : req.url.endsWith('.css') ? 'text/css' : 'text/html';
    res.writeHead(200, { 'Content-Type': type }).end(files.get(req.url));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const vp of VIEWPORTS) {
    const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(origin);
    await page.getByText('HOSTED SHOWCASE').waitFor();
    for (const heading of ['Stale Search', 'Duplicate Checkout', 'Stuck Spinner']) {
      assert.equal(await page.getByRole('heading', { name: heading }).isVisible(), true);
    }
    assert.equal(await page.locator('input,form,iframe').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `overview overflow at ${vp.name}`);

    await page.goto(origin + '/#does-not-exist');
    await page.getByRole('status').filter({ hasText: /unavailable in this showcase/i }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `unknown-hash overflow at ${vp.name}`);

    await page.goto(origin + '/#v2/calibration');
    await page.getByText('4 of 6 evaluated').waitFor();
    for (const stage of ['requested', 'supported', 'reached', 'control-valid', 'intervention-verified', 'evaluated', 'confirmed']) {
      assert.equal(await page.locator('.show-stage-label', { hasText: new RegExp(`^${stage}$`) }).isVisible(), true);
    }
    assert.equal(await page.getByText('EARLIER_CANCELLED_BY_APP').first().isVisible(), true);
    assert.equal(await page.getByText('NO_OVERLAP').first().isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `v2 overflow at ${vp.name}`);

    await page.goto(origin + '/#v2/calibration/control-impatient');
    await page.getByText(/Matched delay \(sham\): 1 violation/).waitFor();
    await page.getByText(/cannot be attributed solely to request ordering/i).first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `v2 detail overflow at ${vp.name}`);

    await page.goto(origin + '/#v2/calibration/search-fixed');
    await page.getByText(/Matched delay \(sham\): unavailable/).waitFor();

    assert.equal(await page.locator('.mcp-setup').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('local workspace opens saved scenario, timeline, and V2 preview cleanly across viewports', async t => {
  const server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const results = JSON.parse(readFileSync(new URL('../src/showcase/samples/results.json', import.meta.url), 'utf8'));

  for (const vp of VIEWPORTS) {
    const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

    await page.route('**/api/v2/tools/**', async route => {
      const name = route.request().url().split('/').pop();
      if (name === 'run_list') return route.fulfill({ json: { ok: true, data: { jobs: [{ jobId: 'job-1', state: 'completed', createdAt: '2026-12-16T16:04:33.164Z' }] } } });
      if (name === 'coverage_get') return route.fulfill({ json: { ok: true, data: { jobId: 'job-1', ...results } } });
      if (name === 'findings_list') return route.fulfill({ json: { ok: true, data: { confirmed: [{ caseId: 'search-buggy', violatedAssertion: 'results-show-latest' }], unscored: results.cases.filter(c => c.disposition !== 'confirmed').map(c => ({ caseId: c.caseId, disposition: c.disposition, code: c.code })) } } });
      if (name === 'finding_get') {
        const body = route.request().postDataJSON();
        const found = results.cases.find(c => c.caseId === body.caseId) ?? results.cases[0];
        return route.fulfill({ json: { ok: true, data: { caseId: found.caseId, testTitle: 'Search demo test', disposition: found.disposition, scored: found.disposition === 'confirmed', violatedAssertion: found.disposition === 'confirmed' ? 'results-show-latest' : null, stop: found.code ? { code: found.code, condition: 'Stopped early', remedy: 'Verify app overlap', observation: null } : null, counts: found.counts, attempts: [{ attemptId: 'att-1', role: 'sham', pairIndex: 0, valid: true, outcome: 'clean', code: null, durationMs: 300 }] } } });
      }
      return route.fulfill({ status: 404, json: { error: 'Unknown tool' } });
    });

    await page.goto(url);
    await page.locator('.sidebar-status').waitFor();
    assert.equal(await page.locator('.sidebar-status').innerText(), 'LOCAL WORKSPACE');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `local overview overflow at ${vp.name}`);

    await page.getByRole('button', { name: 'Open Stale Search report' }).click();
    await page.getByRole('heading', { name: 'Scan report' }).waitFor();
    await page.getByRole('link', { name: /Jump to Export for Coding Agent/i }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `local report overflow at ${vp.name}`);

    await page.locator('.finding button').first().click();
    await page.getByRole('heading', { name: 'Request timeline' }).waitFor();
    await page.getByText('◆ Delivery inversion').waitFor();
    await page.getByText('Request evidence unavailable.').first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `finding detail overflow at ${vp.name}`);

    await page.getByRole('button', { name: /V2 Playwright Preview/ }).click();
    await page.getByRole('heading', { name: 'V2 Playwright Preview' }).waitFor();
    const setup = page.locator('.mcp-setup');
    await setup.locator('summary').click();
    const template = setup.locator('pre');
    const guide = readFileSync(new URL('../../docs/v2/mcp-compatibility.md', import.meta.url), 'utf8');
    const samples = [...guide.matchAll(/```(?:toml|json)\r?\n([\s\S]*?)\r?\n```/g)];
    assert.equal(samples.length, 3);
    for (const [index, match] of samples.entries()) {
      await setup.locator('select').selectOption(String(index));
      const actual = await template.innerText();
      if (index) assert.deepEqual(JSON.parse(actual), JSON.parse(match[1]));
      else assert.equal(actual.replaceAll(', ', ','), match[1].replaceAll('\r', '').replaceAll(', ', ','));
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    // Keep browser tests independent of the user's system clipboard.
    await page.evaluate(() => {
      let copied;
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async text => { copied = text; },
        readText: async () => copied,
      } });
    });
    await setup.getByRole('button', { name: 'Copy configuration' }).click();
    await setup.getByText(/Template copied/).waitFor({ timeout: 4000 });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await template.innerText());
    await setup.locator('summary').click();
    await page.locator('.v2-list button').first().click();
    await page.getByText('4 of 6 evaluated').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `local V2 overflow at ${vp.name}`);

    await page.getByRole('button', { name: /control-impatient/ }).first().click();
    await page.getByText(/cannot be attributed solely to request ordering/i).first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `local V2 case overflow at ${vp.name}`);

    const run = page.locator('.v2-list button').first();
    await page.route('**/api/v2/tools/coverage_get', route => route.fulfill({ json: { ok: true, data: {
      ...results, cases: ['pending', 'unavailable'].map(disposition => ({ caseId: disposition, disposition })),
    } } }));
    await run.click();
    await page.getByText(/Waiting for a verdict/).waitFor();
    assert.equal(await page.locator('.v2-case-item button:disabled').count(), 2);
    assert.equal(await page.getByRole('region', { name: 'Case report' }).count(), 0);
    await page.route('**/api/v2/tools/coverage_get', route => route.fulfill({ json: { ok: true, data: {
      ...results, evidence: 'unavailable', cases: [],
    } } }));
    await run.click();
    await page.getByText(/Stored case evidence is unavailable/).waitFor();
    assert.equal(await page.getByRole('region', { name: 'Funnel' }).count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
