import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scannerEnvironment } from '../server/bridge.mjs';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { startDemo } from '../../demo-app/src/server.mjs';
import { createBridge } from '../server/bridge.mjs';

Object.assign(process.env, scannerEnvironment());
const bridge = createBridge();
let ui;
let browser;
try {
  await bridge.listen();
  ui = await preview({ preview: { host: '127.0.0.1', port: 5174, strictPort: true } });
  browser = await chromium.launch();
  const fixedOnly = process.argv[2] === 'fixed';
  for (let pass = 1; pass <= (fixedOnly ? 1 : 2); pass++) {
    for (const fixed of fixedOnly ? [true] : [false, true]) {
      const demo = await startDemo({ port: 0, fixed });
      const page = await browser.newPage();
      try {
        await page.goto('http://127.0.0.1:5174/');
        await page.getByRole('textbox', { name: /target/i }).fill(`${demo.origin}/orders`);
        await page.getByRole('checkbox', { name: /authorized to scan/i }).check();
        await page.getByRole('button', { name: 'Run Scan' }).click();
        await page.getByRole('button', { name: 'Scan report' }).click();
        await page.locator('.report-meta').getByText(/Completed/i).waitFor({ timeout: 10 * 60_000 });
        const job = [...bridge.jobs.values()].at(-1);
        assert.equal(job.state, 'completed');
        const report = JSON.parse(await readFile(join(job.directory, 'detection-report.json'), 'utf8'));
        const scope = JSON.parse(await readFile(join(job.directory, 'scope.json'), 'utf8'));
        assert.equal(scope.method, 'localhost');
        console.log(JSON.stringify({ pass, mode: fixed ? 'fixed' : 'buggy', id: job.id,
          report: job.directory, stats: report.stats, confirmed: report.findings.map(f => ({
            rules: f.violatedInvariants, reproductions: f.reproductions,
            screenshots: f.screenshots, timeline: f.requestTimeline,
          })), suspected: report.suspectedFindings?.length ?? 0 }));
        if (fixed) assert.equal(report.findings.length, 0, 'fixed demo has confirmed findings');
        if (report.findings.length) {
          await page.locator('.finding button').first().click();
          await page.getByRole('heading', { name: 'Request timeline' }).waitFor();
          await page.getByRole('img', { name: 'baseline screenshot evidence' }).waitFor();
          await page.getByRole('img', { name: 'failing screenshot evidence' }).waitFor();
          assert.ok(await page.getByRole('button', { name: 'Download Playwright test' }).isVisible() ||
            await page.getByText(/Regression export · Unavailable/).isVisible());
        }
        await page.reload();
        const referenced = [...new Set(report.findings.flatMap(f => [f.screenshots?.baseline, f.screenshots?.failing])
          .filter(Boolean))].map(path => join(job.directory, 'screenshots', path.split('/').at(-1)));
        await page.locator('input[type=file]').setInputFiles([
          ...['detection-report.json', 'scope.json', 'explore.json'].map(name => join(job.directory, name)),
          ...referenced,
        ]);
        await page.locator('.report-meta').waitFor();
        if (report.findings.length) {
          await page.locator('.finding button').first().click();
          await page.getByRole('img', { name: 'baseline screenshot evidence' }).waitFor();
        }
        console.log(`pass ${pass} ${fixed ? 'fixed' : 'buggy'} reload/import: ok`);
      } finally { await page.close(); await demo.close(); }
    }
  }
} finally {
  await browser?.close();
  await ui?.close();
  await bridge.close();
}
