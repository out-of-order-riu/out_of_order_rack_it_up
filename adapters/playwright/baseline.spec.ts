import { test, expect } from '@playwright/test';

const baseURL = 'http://127.0.0.1:19931';

test.use({ baseURL });

test('latest recipe query', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByText(/first time logging in/)).toBeVisible();
  await page.locator('input[type=text]').first().fill('changeme@example.com');
  await page.locator('input[type=password]').fill('MyPassword');
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/(admin\/setup|g\/home)/);
  await page.goto('/g/home');
  const field = page.getByPlaceholder('Search...', { exact: true });
  await expect(page.getByText('Apple Tart', { exact: true }).first()).toBeVisible();
  const start = performance.now();
  const a = page.waitForRequest(/search=apple/);
  const b = page.waitForRequest(/search=banana/);
  await field.fill('apple');
  await a;
  await field.fill('banana');
  await b;
  await Promise.all([a, b].map(async r => (await (await r).response())!.finished()));
  console.log('search ms', Math.round(performance.now() - start), await page.evaluate(async () => ({
    workers: (await navigator.serviceWorker.getRegistrations()).length,
    cached: performance.getEntriesByType('resource').filter(e =>
      e instanceof PerformanceResourceTiming && !e.transferSize && e.decodedBodySize).length,
  })));
  await test.step('ooo:assert:results-show-latest', async () => {
    await expect(page.getByText('Banana Bread', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Apple Tart', { exact: true })).toHaveCount(0);
  });
});

