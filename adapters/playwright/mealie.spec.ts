import { test, expect } from './index.js';

const baseURL = 'http://127.0.0.1:19931';
const search = (search: string) => ({ method: 'GET' as const, path: '/api/recipes', query: { search } });
test.use({
  baseURL,
  oooCase: {
    operations: [{ id: 'search-a', ...search('apple') }, { id: 'search-b', ...search('banana') }],
    pair: { earlier: 'search-a', later: 'search-b' },
  },
});

test('latest recipe query', async ({ page, ooo }) => {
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
  await field.fill('apple');
  await ooo.pending('search-a');
  await field.fill('banana');
  await ooo.pending('search-b');
  await ooo.settled();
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

