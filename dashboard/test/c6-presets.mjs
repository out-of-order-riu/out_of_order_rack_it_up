import assert from 'node:assert/strict';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { startDemo } from '../../demo-app/src/server.mjs';
import { createBridge, scannerEnvironment } from '../server/bridge.mjs';

const dashboardDir = fileURLToPath(new URL('..', import.meta.url));
Object.assign(process.env, scannerEnvironment());
const bridge = createBridge();
const cases = [
  { path: '/shop', preset: 'demo-assisted', rule: 'input-output-binding:demo-shop-search-results', suffix: 'search', kind: 'reorder' },
  { path: '/checkout', preset: 'demo-disposable', rule: 'mutation-idempotency-isolated-backend', suffix: 'checkout', kind: 'duplicate' },
  { path: '/orders', preset: 'demo-assisted', rule: 'ui-recovery-on-http-failure', suffix: 'history', kind: 'fail' },
];
function execute(file, origin) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['node_modules/playwright/cli.js', 'test', 'test/' + file.split(/[\\/]/).at(-1),
      '--reporter=line', '--workers=1'], { cwd: dashboardDir, env: { ...scannerEnvironment(), TARGET_URL: origin }, shell: false });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
  });
}
let ui, browser;
try {
  await bridge.listen();
  ui = await preview({ root: dashboardDir, preview: { host: '127.0.0.1', port: 5174, strictPort: true } });
  browser = await chromium.launch();
  for (let pass = 1; pass <= 2; pass++) {
    for (const scenario of cases) {
      const buggy = await startDemo({ port: 0, fixed: false, enableReset: scenario.preset === 'demo-disposable' });
      const fixed = await startDemo({ port: 0, fixed: true, enableReset: scenario.preset === 'demo-disposable' });
      const file = join(dashboardDir, 'test', 'c6-' + scenario.suffix + '-' + pass + '.generated.spec.ts');
      try {
        for (const [mode, demo] of [['buggy', buggy], ['fixed', fixed]]) {
          const page = await browser.newPage();
          try {
            await page.goto('http://127.0.0.1:5174/');
            await page.getByRole('combobox', { name: 'Automatic preset' }).selectOption(scenario.preset);
            await page.getByRole('textbox', { name: /target/i }).fill(demo.origin + scenario.path);
            await page.getByRole('checkbox', { name: /authorized to scan/i }).check();
            if (scenario.preset === 'demo-disposable') {
              assert.equal(await page.getByRole('button', { name: 'Run Scan' }).isDisabled(), true);
              await page.getByRole('checkbox', { name: /dedicated disposable demo/i }).check();
            }
            await page.getByRole('button', { name: 'Run Scan' }).click();
            await page.locator('.report-meta').getByText(/Run status · Completed/i).waitFor({ timeout: 10 * 60_000 });
            const job = [...bridge.jobs.values()].at(-1);
            assert.equal(job.state, 'completed');
            assert.equal(job.preset, scenario.preset);
            const report = JSON.parse(await readFile(join(job.directory, 'detection-report.json'), 'utf8'));
            assert.ok(report.stats.totalRunsExecuted > 0, 'scan must actually execute');
            const found = report.findings.find(f => f.violatedInvariants?.includes(scenario.rule) &&
              f.failingOrder.kind === scenario.kind && (scenario.kind !== 'fail' || ['500', 'abort'].includes(f.failingOrder.mode)));
            if (mode === 'fixed') {
              assert.equal(report.findings.length, 0, 'fixed targeted scan confirmed findings');
              assert.equal(report.suspectedFindings.length, 0, 'fixed targeted scan suspected findings');
            } else {
              assert.ok(found, 'required exportable rule-backed finding missing');
              assert.deepEqual(found.reproductions, { passed: 3, total: 3 });
              await page.locator('.finding').filter({ hasText: found.summary }).getByRole('button').click();
              await page.getByRole('heading', { name: 'Request timeline' }).waitFor();
              for (const side of ['baseline', 'failing']) {
                const img = page.getByRole('img', { name: side + ' screenshot evidence' });
                await img.waitFor();
                await img.evaluate(el => el.decode());
              }
              const download = page.waitForEvent('download');
              await page.getByRole('button', { name: 'Download Playwright test' }).click();
              await (await download).saveAs(file);
            }
            console.log(JSON.stringify({ pass, mode, preset: scenario.preset, path: scenario.path,
              confirmed: report.findings.length, suspected: report.suspectedFindings.length,
              inconclusive: report.inconclusiveExperiments.length, stats: report.stats }));
          } finally { await page.close(); }
        }
        const red = await execute(file, buggy.origin);
        assert.notEqual(red.code, 0, 'buggy regression must fail');
        const expected = scenario.suffix === 'checkout' ? /UI must prevent a duplicate network POST|same idempotency key must return the first order/
          : scenario.suffix === 'search' ? /toHaveAttribute|toEqual/ : /toBeHidden|toBeVisible/;
        assert.match(red.output, expected, 'failure must reach intended assertion');
        const green = await execute(file, fixed.origin);
        assert.equal(green.code, 0, green.output);
      } finally {
        await rm(file, { force: true });
        await buggy.close();
        await fixed.close();
      }
    }
  }
} finally {
  await browser?.close();
  await ui?.close();
  await bridge.close();
}
