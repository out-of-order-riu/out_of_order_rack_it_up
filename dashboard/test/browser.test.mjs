import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { confirmed, empty, malformed, scope, fullReport } from './fixtures.mjs';

let server, browser, url;
before(async () => {
  server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  url = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    await server?.close();
  }
});

const json = (name, value) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });

test('opens the saved real checkout report and screenshots offline', async () => {
  await withPage(async page => {
    const directory = resolve('offline-demo');
    await importFiles(page, [
      ...['detection-report.json', 'scope.json', 'explore.json'].map(name => resolve(directory, name)),
      ...['journey-repeat-click-act-4-create-demo-order-baseline-1.png',
        'journey-repeat-click-act-4-create-demo-order-dup-1-7.png'].map(name => resolve(directory, 'screenshots', name)),
    ]);
    await page.getByText('Verified via local development host').waitFor();
    await page.getByRole('button', { name: /duplicate|checkout|order/i }).first().click();
    assert.equal(await page.getByText('3/3 reproduced').isVisible(), true);
    await page.getByRole('img', { name: 'baseline screenshot evidence' }).waitFor();
    await page.getByRole('img', { name: 'failing screenshot evidence' }).waitFor();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download Playwright test' }).click();
    assert.match((await download).suggestedFilename(), /\.spec\.ts$/);
  });
});

async function withPage(run, options) {
  const page = await browser.newPage(options);
  try {
    await page.goto(url);
    await run(page);
  } finally {
    await page.close();
  }
}

async function importFiles(page, files) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose report files' }).click();
  await (await chooser).setFiles(files);
}

test('imports a report with the keyboard-accessible picker and opens inert finding evidence', async () => {
  await withPage(async page => {
    const offOrigin = [];
    const errors = [];
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === url) return route.continue();
      offOrigin.push(route.request().url());
      return route.abort();
    });
    page.on('pageerror', error => errors.push(error.message));
    assert.equal(await page.getByRole('button', { name: 'Run Scan' }).isDisabled(), true);
    await importFiles(page, [json('fixture-report.json', fullReport), json('scope.json', scope)]);
    await page.getByRole('heading', { name: 'Scan report' }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Confirmed bugs 1' }).isVisible(), true);
    assert.match(await page.getByRole('list', { name: 'Severity counts' }).innerText(), /Critical\s+1/);
    assert.equal(await page.getByText('Verified via local development host').isVisible(), true);
    assert.equal(await page.getByText('Estimate diverged', { exact: true }).isVisible(), false);
    await page.getByText('Suspected divergences').click();
    await page.getByText('Estimate diverged', { exact: true }).waitFor();
    assert.equal(await page.getByRole('article').filter({ hasText: 'Estimate diverged' }).getByText('Needs review').isVisible(), true);
    const card = page.getByRole('button', { name: 'Checkout created two orders' });
    await card.focus();
    await card.press('Enter');
    const title = page.getByRole('heading', { name: 'Checkout created two orders' });
    await title.waitFor();
    assert.equal(await title.evaluate(element => document.activeElement === element), true);
    assert.equal(await page.getByText('<script>throw 1</script>', { exact: true }).isVisible(), true);
    assert.equal(await page.getByText('<img src="https://invalid.example/remote.png">', { exact: true }).isVisible(), true);
    assert.equal(await page.getByText('Screenshot referenced in JSON. Image unavailable.').count(), 2);
    assert.equal(await page.getByText('POST /api/orders', { exact: false }).count() > 0, true);
    assert.equal(await page.getByText('Console evidence unavailable.').isVisible(), true);
    assert.equal(await page.getByText(/Regression export · Unavailable/).isVisible(), true);
    assert.deepEqual(offOrigin, []);
    assert.deepEqual(errors, []);
    await page.getByRole('button', { name: 'Back to scan report' }).click();
    await page.getByRole('heading', { name: 'Scan report' }).waitFor();
  });
});

test('downloads a confirmed scan-evidence regression and blocks unsupported findings', async () => {
  const evidence = JSON.parse(await readFile(new URL('./scan-evidence.json', import.meta.url), 'utf8')).findings;
  await withPage(async page => {
    await importFiles(page, [json('checkout.json', evidence.checkout)]);
    await page.getByRole('button', { name: evidence.checkout.summary }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download Playwright test' }).click();
    const artifact = await download;
    assert.match(artifact.suggestedFilename(), /^outoforder-checkout-.*\.spec\.ts$/);
    await page.getByText('Preview generated test').click();
    assert.match(await page.locator('details').filter({ hasText: 'Preview generated test' }).innerText(), /startingCount/);
    await page.getByRole('button', { name: 'Back to scan report' }).click();
    await page.getByRole('button', { name: 'Overview' }).click();
    await importFiles(page, [json('unsupported.json', evidence.unsupported)]);
    await page.getByRole('button', { name: evidence.unsupported.summary }).click();
    assert.equal(await page.getByRole('button', { name: 'Download Playwright test' }).count(), 0);
    assert.equal(await page.getByText(/Regression export · Unavailable/).isVisible(), true);
  });
});

test('keeps a live scan visible and polling when switching to Scan report', async () => {
  await withPage(async page => {
    let launches = 0;
    let polls = 0;
    let finish = false;
    await page.route('**/api/scans', route => {
      launches += 1;
      return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ id: 'mock-scan', state: 'queued' }) });
    });
    await page.route('**/api/scans/mock-scan', route => {
      polls += 1;
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ state: finish ? 'completed' : 'running', diagnostics: 'Executing browser journeys' }) });
    });
    await page.route('**/api/scans/mock-scan/report', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ files: [
      { name: 'detection-report.json', value: fullReport }, { name: 'scope.json', value: scope },
    ] }) }));
    await page.getByRole('checkbox', { name: /authorized to scan/i }).check();
    await page.getByRole('button', { name: 'Run Scan' }).click();
    await page.getByRole('button', { name: 'Scan report' }).click();
    await page.getByText('Scan status: running.').waitFor();
    assert.equal(await page.getByText('The scan report will open when this scan completes.').isVisible(), true);
    await page.getByRole('button', { name: 'Overview' }).click();
    assert.equal(await page.getByRole('button', { name: 'Run Scan' }).isDisabled(), true);
    await page.getByRole('button', { name: 'Scan report' }).click();
    finish = true;
    await page.getByText('Verified via local development host').waitFor();
    assert.match(await page.locator('.report-meta').innerText(), /Completed/);
    assert.equal(launches, 1);
    assert.ok(polls >= 2);
  });
});

test('reports malformed data, accepts an empty report by drop, and fits a narrow viewport', async () => {
  await withPage(async page => {
    await importFiles(page, [json('broken.json', malformed)]);
    assert.match(await page.getByRole('alert').innerText(), /broken.json.findings: expected an array/);
    const dataTransfer = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([JSON.stringify([])], 'empty.json', { type: 'application/json' }));
      return transfer;
    });
    await page.locator('.import').dispatchEvent('drop', { dataTransfer });
    await page.getByRole('heading', { name: 'Scan report' }).waitFor();
    assert.equal(await page.getByText('No confirmed findings in this import.').isVisible(), true);
    assert.equal(await page.getByText(/Scope verification unavailable/).isVisible(), true);
    assert.equal(await page.getByText('Completion unknown').isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByRole('button', { name: 'Overview' }).click();
    await importFiles(page, [json('empty.json', empty)]);
    await page.getByRole('heading', { name: 'Scan report' }).waitFor();
  }, { viewport: { width: 375, height: 812 } });
});

test('draws an inversion and displays only a matching imported screenshot', async () => {
  await withPage(async page => {
    const screenshot = 'runs/demo-run/screenshots/baseline.png';
    const item = {
      ...confirmed,
      screenshots: { baseline: screenshot },
      baselineTimeline: [
        { index: 0, method: 'GET', url: '/api/search?q=re', sentAt: 0, deliveredAt: 80, completed: true, status: 200 },
        { index: 1, method: 'GET', url: '/api/search?q=react', sentAt: 5, deliveredAt: 30, completed: true, status: 200 },
      ],
      requestTimeline: [{ index: 0, method: 'GET', url: '/api/search?q=react', sentAt: 0, deliveredAt: 100, completed: false, failedMode: 'timeout' }],
    };
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/dZkAAAAASUVORK5CYII=', 'base64');
    await importFiles(page, [json('report.json', [item]), { name: 'baseline.png', mimeType: 'image/png', buffer: png }]);
    await page.getByRole('button', { name: 'Checkout created two orders' }).click();
    assert.equal(await page.getByRole('img', { name: 'Baseline screenshot evidence' }).isVisible(), true);
    assert.equal(await page.getByRole('link', { name: 'Open baseline screenshot full size' }).getAttribute('href').then(value => value.startsWith('blob:')), true);
    assert.equal(await page.getByText('Delivery inversions').isVisible(), true);
    assert.equal(await page.getByText('GET /api/search?q=re was sent before GET /api/search?q=react, but delivered after it.').isVisible(), true);
    assert.equal(await page.getByText('delivery unavailable, duration unavailable').isVisible(), true);
    assert.equal(await page.getByText('Screenshot unavailable.').isVisible(), true);
  });
});

test('corrupted screenshot load degrades to unavailable evidence', async () => {
  await withPage(async page => {
    const reference = 'runs/demo-run/screenshots/broken.png';
    const bytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('broken')]);
    await importFiles(page, [json('report.json', [{ ...confirmed, screenshots: { baseline: reference } }]),
      { name: 'broken.png', mimeType: 'image/png', buffer: bytes }]);
    await page.getByRole('button', { name: 'Checkout created two orders' }).click();
    await page.getByText('Screenshot referenced in JSON. Image unavailable.').waitFor();
    assert.equal(await page.getByRole('link', { name: 'Open baseline screenshot full size' }).count(), 0);
  });
});

const realRun = process.env.OUTOFORDER_C2_REAL_RUN;
const checkoutRun = process.env.OUTOFORDER_C2_CHECKOUT_RUN;
const paths = (directory, ...names) => names.map(name => resolve(directory, name));

test('renders the saved React estimate scan bundle with real confirmed and suspected findings', { skip: !realRun }, async () => {
  await withPage(async page => {
    await importFiles(page, paths(realRun, 'detection-report.json', 'findings.json', 'scope.json', 'explore.json'));
    await page.getByRole('heading', { name: 'Confirmed bugs 2' }).waitFor();
    assert.match(await page.getByRole('list', { name: 'Severity counts' }).innerText(), /High\s+2/);
    assert.equal(await page.getByText('Verified via local development host').isVisible(), true);
    const suspected = page.getByText(/Suspected divergences\s+1/);
    await suspected.click();
    const card = page.getByRole('article').filter({ hasText: 'Needs review' });
    assert.equal(await card.getByText('3/3 reproduced').isVisible(), true);
    await card.getByRole('button').click();
    await page.getByRole('heading', { name: 'Minimal perturbation' }).waitFor();
    assert.equal(await page.getByText('Delivery order', { exact: true }).isVisible(), true);
    assert.equal(await page.getByText('1 → 0', { exact: true }).isVisible(), true);
  });
});

test('renders the real checkout findings array and then a legacy sample', { skip: !checkoutRun }, async () => {
  await withPage(async page => {
    const findingsPath = paths(checkoutRun, 'findings.json')[0];
    const findings = JSON.parse(await readFile(findingsPath, 'utf8'));
    const screenshotPath = resolve('..', findings[0].screenshots.baseline);
    await importFiles(page, [findingsPath, screenshotPath]);
    await page.getByRole('heading', { name: 'Confirmed bugs 1' }).waitFor();
    assert.equal(await page.getByText(findings[0].journey.pageUrl, { exact: true }).first().isVisible(), true);
    assert.equal(await page.getByText('Rules · mutation-idempotency-isolated-backend').isVisible(), true);
    await page.getByRole('button', { name: findings[0].summary }).click();
    assert.equal(await page.getByRole('img', { name: 'Baseline screenshot evidence' }).isVisible(), true);
    assert.equal(await page.getByRole('img', { name: /^Baseline: 1 requests on a 0 to/ }).isVisible(), true);
    await page.getByRole('button', { name: 'Overview' }).click();
    await importFiles(page, [resolve('../samples/finding-racy-search.json')]);
    await page.getByRole('heading', { name: 'Confirmed bugs 0' }).waitFor();
    await page.getByText(/Unclassified findings\s+1/).click();
    assert.equal(await page.getByText('Needs review').isVisible(), true);
  });
});

test('an empty report never implies the app is defect-free and legacy coverage is unknown', async () => {
  await withPage(async page => {
    await importFiles(page, [json('findings.json', empty)]);
    await page.getByRole('heading', { name: 'Scan report' }).waitFor();
    const meta = await page.locator('.report-meta').innerText();
    assert.match(meta, /Coverage not recorded \(older report\)/);
    assert.match(meta, /Assistance not recorded/);
    const empties = await page.locator('.empty').innerText();
    assert.match(empties, /does not show the application is defect-free/);
    assert.match(empties, /coverage was not recorded/);
  });
});

test('partial coverage and inconclusive experiments are shown beside an empty findings list', async () => {
  await withPage(async page => {
    await importFiles(page, [json('detection-report.json', {
      findings: [], confirmedFindings: [], suspectedFindings: [], flakyFindings: [], skippedUnsafeExperiments: [],
      inconclusiveExperiments: [{}, {}],
      coverage: { excludedActions: { 'failed-probe': 1, 'invalid-action': 0 }, journeys: [
        { journeyId: 'a', disposition: 'evaluated' },
        { journeyId: 'b', disposition: 'partial', stop: 'deadline', budgetSkipped: 3 },
      ] },
    })]);
    await page.getByRole('heading', { name: 'Scan report' }).waitFor();
    const meta = await page.locator('.report-meta').innerText();
    assert.match(meta, /1 of 2 journeys fully evaluated · 1 partial · 3 experiments skipped or unapplied · 1 actions excluded/);
    assert.match(await page.locator('.empty').innerText(), /coverage is partial and 2 experiments were inconclusive/);
  });
});
