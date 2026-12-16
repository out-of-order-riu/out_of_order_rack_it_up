import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { chromium } from 'playwright';

test('two independent visitors can use only the static showcase', async t => {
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
  await Promise.all(['buggy', 'patched'].map(async (choice, i) => {
    const page = await browser.newPage({ viewport: { width: i ? 375 : 1152, height: 812 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && files.has(url.pathname) && route.request().method() === 'GET') return route.continue();
      errors.push('Unexpected request');
      return route.abort();
    });
    await page.goto(origin);
    const follow = hash => page.locator('a[href="#' + hash + '"]').click();
    await follow('demo/stale-search');
    await page.getByText('Try ' + choice).click();
    await page.getByText(i ? /reply ignored/ : /reply overwrote/).waitFor();
    await page.getByText('Reset').click();
    await page.goBack();
    for (const id of ['search', 'spinner', 'checkout']) {
      await follow('report/' + id);
      await page.locator('img').nth(1).waitFor();
      await page.locator('img').evaluateAll(images => Promise.all(images.map(img => img.decode())));
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await follow('overview');
    }
    await follow('v2/calibration');
    await page.reload();
    await page.getByText('4 of 6 evaluated', { exact: false }).waitFor();
    await follow('v2/calibration/search-buggy');
    await page.getByText(/Matched delay/).waitFor();
    assert.equal(await page.locator('input,form,iframe').count(), 0);
    assert.deepEqual(errors, []);
  }));
});
