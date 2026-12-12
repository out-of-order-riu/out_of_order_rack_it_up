import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';

test('dashboard launches a real local scan and displays its report', { timeout: 11 * 60_000 }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:5174/');
    await page.getByRole('checkbox', { name: /authorized to scan/i }).check();
    await page.getByRole('button', { name: 'Run Scan' }).click();
    await page.getByRole('heading', { name: 'Scan report' }).waitFor({ timeout: 10 * 60_000 });
    assert.equal(await page.getByText('http://127.0.0.1:5173/', { exact: false }).count() > 0, true);
    assert.equal(await page.getByText('Verified via local development host').isVisible(), true);
    const status = await page.locator('.report-meta').innerText();
    assert.match(status, /Completed/i);
    await page.close();
  } finally { await browser.close(); }
});
