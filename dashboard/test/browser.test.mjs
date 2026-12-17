import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { basename, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { confirmed, empty, malformed, scope, fullReport } from './fixtures.mjs';

let server, browser, url;
before(async () => {
  server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  url = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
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
    assert.equal(await page.getByText(/Repeating the same action should not create duplicate persisted records/).isVisible(), true);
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

test('advisor runs on demand and clears advice when replacing a report with the same filename', async () => {
  await withPage(async page => {
    let calls = 0;
    await page.route('**/api/adaption/coverage', route => {
      calls++;
      assert.doesNotMatch(route.request().postData(), /checkout|http|private/i);
      return route.fulfill({ json: {
        assessment: 'Evaluation completeness unknown', limitations: ['Limited scope'],
        recommendations: [{ check: 'Review retry behavior', expectation: 'One outcome', reference: 'testing.counts' }],
        uncertainty: 'Other journeys are unknown',
      } });
    });
    await importFiles(page, [json('report.json', fullReport)]);
    const button = page.getByRole('button', { name: 'Analyze Coverage' });
    await button.waitFor();
    assert.equal(calls, 0);
    await button.click();
    const advice = page.getByText('Review retry behavior');
    await advice.waitFor();
    await page.getByRole('button', { name: 'Overview' }).click();
    await importFiles(page, [json('report.json', empty)]);
    await button.waitFor();
    assert.equal(await advice.count(), 0);
    assert.equal(calls, 1);
  });
});

test('leaving a report aborts pending coverage analysis', async () => {
  await withPage(async page => {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/api/adaption/coverage', async route => {
      await pending;
      await route.fulfill({ status: 503, json: { error: 'Previous analysis failed' } });
    });
    await importFiles(page, [json('report.json', fullReport)]);
    const failed = page.waitForEvent('requestfailed', req => req.url().endsWith('/api/adaption/coverage'));
    const requested = page.waitForRequest('**/api/adaption/coverage');
    await page.getByRole('button', { name: 'Analyze Coverage' }).click();
    await requested;
    await page.getByRole('button', { name: 'Overview' }).click();
    release();
    await failed;
    await importFiles(page, [json('report.json', empty)]);
    await page.getByRole('button', { name: 'Analyze Coverage' }).waitFor();
    assert.equal(await page.getByText('Previous analysis failed').count(), 0);
  });
});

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
    await page.getByRole('img', { name: 'Baseline screenshot evidence' }).waitFor();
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
    const screenshotPath = resolve(checkoutRun, 'screenshots', basename(findings[0].screenshots.baseline));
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
    assert.equal(await page.getByRole('heading', { name: 'Export for Coding Agent' }).isVisible(), true);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download JSON' }).click();
    const data = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    assert.equal(data.testing.coverage.known, false);
    assert.equal(data.testing.detectionRecorded, true);
    assert.ok(data.testing.coverage.limitations.some(value => /legacy report/i.test(value)));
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

test('a refused scan start reads as not started, never as queued', async () => {
  await withPage(async page => {
    await page.route('**/api/scans', route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'A scan is already running.' }) }));
    await page.getByRole('checkbox', { name: /authorized to scan/i }).check();
    await page.getByRole('button', { name: 'Run Scan' }).click();
    await page.getByRole('alert').filter({ hasText: 'A scan is already running.' }).waitFor();
    assert.equal(await page.getByText('Scan status: not started.').isVisible(), true);
    assert.equal(await page.getByText('Scan status: queued.').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Run Scan' }).isEnabled(), true);
  });
});

test('runs a guided preset with understandable validation and renders its report', async () => {
  await withPage(async page => {
    const check = { reason: 'observed', replay: true, status: 'ok', requestCount: 1, step: 1, changed: true, requestStatus: 200, requestStep: 0 };
    const guidedReport = {
      findings: [],
      stats: { totalRunsExecuted: 3, durationMs: 42 },
      workflow: {
        source: 'developer-supplied', discovered: 0, attempted: 3, replays: 3, observed: 3,
        evaluation: 'completed', reason: 'observed', checks: [check, check, check],
      },
    };
    let posts = 0;
    let reject = true;
    let finish = false;
    await page.route('**/api/guided-runs', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      posts += 1;
      if (reject) {
        reject = false;
        return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'The Orders baseline preset expects /orders on the local demo.' }) });
      }
      const body = route.request().postDataJSON();
      assert.equal(body.authorized, true);
      assert.equal(body.preset, 'orders-baseline');
      assert.equal(body.target, 'http://127.0.0.1:5173/orders');
      return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ id: 'mock-guided', state: 'queued' }) });
    });
    await page.route('**/api/guided-runs/mock-guided', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ state: finish ? 'completed' : 'running', diagnostics: 'Replaying fixed workflow' }),
    }));
    await page.route('**/api/guided-runs/mock-guided/report', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ files: [
        { name: 'detection-report.json', value: guidedReport },
        { name: 'scope.json', value: scope },
      ] }),
    }));

    assert.equal(await page.getByRole('heading', { name: 'Automatic testing' }).isVisible(), true);
    assert.equal(await page.getByRole('heading', { name: 'Guided QA' }).isVisible(), true);
    assert.equal(await page.getByText(/Selects Load orders three times/).isVisible(), true);
    assert.equal(await page.getByRole('button', { name: 'Run Guided QA' }).isDisabled(), true);
    await page.getByRole('checkbox', { name: /authorized to run guided QA/i }).check();
    await page.getByRole('button', { name: 'Run Guided QA' }).click();
    await page.getByRole('alert').filter({ hasText: 'expects /orders' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Run Guided QA' }).isEnabled(), true);
    assert.equal(await page.getByText('Guided QA status: not started.').isVisible(), true);

    await page.getByRole('button', { name: 'Run Guided QA' }).click();
    await page.getByText('Guided QA status: running.').waitFor();
    await page.getByRole('button', { name: 'Scan report' }).click();
    assert.equal(await page.getByText('The guided report will open when this run completes.').isVisible(), true);
    await page.getByRole('button', { name: 'Overview' }).click();
    finish = true;
    await page.getByText('Verified via local development host').waitFor();
    const meta = await page.locator('.report-meta').innerText();
    assert.match(meta, /Testing mode · Guided QA - fixed local workflow/);
    assert.match(meta, /Guided baseline/);
    assert.match(meta, /Evaluation completed/);
    assert.match(meta, /3 replays completed/);
    assert.equal(posts, 2);
  });
});

test('exports compact agent evidence offline with copy, download and token accounting', async () => {
  await withPage(async page => {
    await importFiles(page, [json('detection-report.json', fullReport), json('scope.json', scope)]);
    await page.getByRole('heading', { name: 'Scan report' }).waitFor();
    const panel = page.locator('.agent-export');
    assert.equal(await page.getByRole('heading', { name: 'Export for Coding Agent' }).isVisible(), true);
    const summary = await panel.innerText();
    const fullText = await panel.textContent();
    assert.match(summary, /Original imported JSON\s+about [\d,]+ estimated input tokens/);
    assert.match(summary, /Compact Markdown\s+about [\d,]+ estimated input tokens/);
    assert.match(summary, /Compact JSON\s+about [\d,]+ estimated input tokens/);
    assert.match(summary, /not a measured coding-agent token, cost or time saving/);
    assert.match(fullText, /artifact:detection-report\.json/);
    assert.match(fullText, /It does not include filesystem paths, headers, cookies, input values, selectors or request query strings\./);

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Copy Markdown' }).click();
    await page.getByText('Compact Markdown copied.').waitFor();
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(clipboard, /^# OutOfOrder agent evidence/);
    assert.match(clipboard, /Classification: confirmed/);
    assert.match(clipboard, /- Reproduction: 3\/3/);
    assert.match(clipboard, /artifact:detection-report\.json/);

    const markdownDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download Markdown' }).click();
    const markdown = await markdownDownload;
    assert.equal(markdown.suggestedFilename(), 'outoforder-agent-evidence.md');
    const markdownText = await readFile(await markdown.path(), 'utf8');
    assert.match(markdownText, /^# OutOfOrder agent evidence/);
    assert.match(markdownText, /## Confirmed findings \(1\)/);
    assert.match(markdownText, /## Suspected divergences \(1\)/);
    assert.match(markdownText, /## Unclassified findings \(1\)/);

    const jsonDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download JSON' }).click();
    const artifact = await jsonDownload;
    assert.equal(artifact.suggestedFilename(), 'outoforder-agent-evidence.json');
    const data = JSON.parse(await readFile(await artifact.path(), 'utf8'));
    assert.equal(data.format, 'outoforder.agent-evidence.v1');
    assert.equal(data.findings.length, 3);
    assert.equal(data.findings[0].reference, 'finding:checkout');
    assert.deepEqual(data.findings[0].reproductions, { passed: 3, total: 3 });
    assert.ok(data.omitted.some(value => /Screenshot image bytes/.test(value)));
  });
});

const milestone = process.env.OUTOFORDER_MILESTONE;
for (const [folder, bugs] of [['01-mealie-31',1], ['02-mealie-32',0], ['03-ineligible',0], ['04-missing',0], ['05-orders-buggy',1], ['06-orders-fixed',0]]) {
  test('imports milestone ' + folder, { skip: !milestone }, async () => {
    const { readdir } = await import('node:fs/promises');
    const directory = resolve(milestone,folder);
    await withPage(async page => {
      await importFiles(page, paths(directory, ...await readdir(directory)));
      await page.getByRole('heading', { name: 'Confirmed bugs ' + bugs }).waitFor();
      if (bugs) await page.getByText('3/3 reproduced').first().waitFor();
      if (folder.includes('mealie')) {
        await page.getByText('Query delivery evidence').click();
        await page.locator('.delivery-evidence').getByText('Reversed').first().waitFor();
        await page.getByText('Workflow screenshots').click();
        await page.waitForFunction(() => document.querySelector('.workflow-shots img')?.naturalWidth > 0);
        assert.match(await page.locator('.delivery-evidence').innerText(), bugs ? /Apple Pie/ : /Banana Bread/);
      }
      if (folder.startsWith('03') || folder.startsWith('04')) assert.match(await page.locator('body').innerText(), /inconclusive/i);
    });
  });
}

test('planner isolates local IDs, previews consent, exports review and calls once per click', async () => {
  await withPage(async page => {
    page.setDefaultTimeout(6000);
    await page.context().grantPermissions(['clipboard-read','clipboard-write']);
    const requests = [];
    const context = 'Show only tracks matching the latest query.';
    await page.route('**/api/adaption/coverage', route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({json:{
        provider:'Adaption', model:'fixture', latencyMs:321, usage:{total_tokens:99},
        recommendations:[{ category:'expected-behavior', reference:'J1', basis:'no-correctness-checks',
          check:'Compare two song searches.', expectation:'Only matches for the latest query should remain.',
          prerequisite:'Choose two distinct tracks.', uncertainty:'Matching rules are unknown.' }],
      }});
    });
    const journeys = [{journeyId:'private-journey',disposition:'no-correctness-checks'},
      {journeyId:'other',disposition:'evaluated'}];
    await importFiles(page,[json('report.json',{findings:[],coverage:{journeys}})]);
    const panel = page.getByRole('region',{name:'Adaptive QA Planner'});
    await panel.getByText(/1 of 2 recorded journeys fully evaluated.*50%/).waitFor();
    await panel.locator('textarea').fill(context);
    const preview = panel.locator('pre');
    assert.doesNotMatch(await preview.textContent(),/private-journey|latest query/);
    await panel.getByLabel(/Include context/).check();
    assert.match(await preview.textContent(),/latest query/);
    const analyze = panel.getByRole('button',{name:'Analyze Coverage'});
    await analyze.click();
    assert.equal(await panel.getByText('Local priorities').isVisible(), true);
    await panel.getByLabel('Reviewed').check();
    assert.equal(await panel.getByText(/1 of 1 reviewed/).isVisible(), true);
    await panel.getByText('Copy QA Plan').click();
    await panel.getByText('QA plan copied.').waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied,/Deterministic observations[\s\S]*Developer context[\s\S]*latest query[\s\S]*AI proposals[\s\S]*Reviewed[\s\S]*Outstanding work/);
    assert.doesNotMatch(copied,/private-journey/);
    assert.doesNotMatch(copied.split('AI proposals')[0], /Compare two song searches|Only matches for the latest/);
    assert.match(copied, /AI proposals[\s\S]*Evidence · J1 · no-correctness-checks[\s\S]*Proposed check · Compare two song searches/);
    const download = page.waitForEvent('download');
    await panel.getByText('Download QA Plan').click();
    assert.equal(await readFile(await (await download).path(),'utf8'),copied.replaceAll('\r\n','\n'));
    assert.equal(requests.length,1);
    assert.equal(requests[0].context,context);
    assert.doesNotMatch(JSON.stringify(requests),/private-journey/);
    await panel.locator('textarea').fill('Another example');
    await analyze.click();
    await panel.getByText('Compare two song searches.').waitFor();
    assert.equal(await panel.getByLabel('Reviewed').isChecked(),false);
    assert.equal(requests.length,2);
    assert.equal(requests[1].context,undefined);
  });
});

test('planner separates accessibility only from unknown legacy coverage', async () => {
  await withPage(async page => {
    page.setDefaultTimeout(5000);
    await importFiles(page,[json('report.json',{findings:[],modules:{
      workflow:{status:'not-requested'},reliability:{status:'not-requested'},accessibility:{status:'completed'},
    }})]);
    const panel = page.getByRole('region',{name:'Adaptive QA Planner'});
    await panel.getByText('Reliability evaluation not requested').waitFor();
    assert.doesNotMatch(await panel.innerText(), /%|baseline/i);
    await page.getByRole('button',{name:'Overview'}).click();
    await importFiles(page,[json('report.json',empty)]);
    await panel.getByText('Recorded journey coverage unknown').waitFor();
  });
});

test('planner offers local recovery without inventing an AI plan for zero journeys', async () => {
  await withPage(async page => {
    await page.route('**/api/adaption/coverage', route => route.fulfill({ status:502, json:{ error:'Invalid advice (shape)' } }));
    await importFiles(page, [json('detection-report.json', { findings:[], coverage:{ journeys:[] } })]);
    const panel = page.locator('.planner');
    await panel.getByText('Analyze Coverage').click();
    await panel.getByText(/deterministic fallback/).waitFor({ timeout:5000 });
    assert.equal(await panel.getByText('Download QA Plan').count(), 0);
    assert.equal(await page.getByRole('button',{name:'Download JSON'}).count(), 1);
  });
});

test('planner keeps request-specific manual guidance when AI advice is rejected', async () => {
  await withPage(async page => {
    await page.route('**/api/adaption/coverage', route => route.fulfill({
      status:502, json:{ error:'Invalid advice (request relevance)' },
    }));
    const journeys = ['no-request-pair','nonrecurring-request'].map((eligibilityIssue,i) => ({
      journeyId:'local-'+i, disposition:'no-correctness-checks', eligibilityIssue, completedComparisons:0,
    }));
    await importFiles(page,[json('detection-report.json',{findings:[],coverage:{journeys}})]);
    const panel = page.locator('.planner');
    await panel.getByText('Analyze Coverage').click();
    await panel.getByText(/deterministic fallback/).waitFor({timeout:5000});
    assert.match(await panel.innerText(), /J1 · no-request-pair.*two comparable requests/);
    assert.match(await panel.innerText(), /J2 · nonrecurring-request.*same requests recur/);
    assert.equal(await panel.getByText('Download QA Plan').count(), 0);
  });
});

test('judge sample exposes the local gap before consent without sending evidence', async () => {
  await withPage(async page => {
    let sent = 0;
    await page.route('**/api/adaption/coverage', route => { sent++; return route.abort(); });
    const sample = await readFile(new URL('../../samples/qa-coverage-gap.json', import.meta.url));
    await importFiles(page, [{ name: 'qa-coverage-gap.json', mimeType: 'application/json', buffer: sample }]);
    const panel = page.locator('.planner');
    await panel.getByText('Define the expected result').waitFor({ timeout: 5000 });
    assert.match(await panel.innerText(), /J1 · no-correctness-checks/);
    assert.equal(sent, 0);
  });
});

test('Adaption unavailable keeps a labelled offline example and manual review', async () => {
  await withPage(async page => {
    await page.route('**/api/adaption/coverage', route => route.fulfill({ status:503, json:{ error:'Unavailable' } }));
    await importFiles(page, [json('report.json', fullReport)]);
    const panel = page.locator('.planner');
    await panel.getByText('Analyze Coverage').click();
    await panel.getByText(/Adaption unavailable/).waitFor({ timeout:5000 });
    await panel.getByText(/Example check/).click();
    assert(await panel.getByText(/two overlapping searches/).isVisible());
    assert.equal(await panel.getByText('Download QA Plan').count(), 0);
  });
});
