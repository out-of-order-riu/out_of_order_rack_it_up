// Mealie global search dialog: type "apple", then "banana". The dialog must end up showing banana's results.
// Mealie v3.31.0 renders whichever reply arrives last (positive); v3.32.0 ignores stale replies (negative).
// The home-page search (/g/home) is stale on both versions, so it is not a buggy/fixed pair.
import { test, expect } from './index.js';

const search = (q: string) => ({ method: 'GET' as const, path: '/api/recipes', query: { search: q } });
test.use({
  baseURL: process.env.OUTOFORDER_ORIGIN ?? 'http://127.0.0.1:19931',
  oooCase: {
    operations: [{ id: 'search-a', ...search('apple') }, { id: 'search-b', ...search('banana') }],
    pair: { earlier: 'search-a', later: 'search-b' },
    renderSignal: 'later-rendered',
  },
});

test('search dialog shows the latest query', async ({ page, ooo }) => {
  const login = await page.request.post('/api/auth/token', { form: { username: 'changeme@example.com', password: 'MyPassword' } });
  expect(login.ok()).toBe(true);
  await page.goto('/user/profile');
  await page.locator('#input-v-0-4').click();
  const box = page.locator('#arrow-search');
  await expect(box).toBeVisible();
  await box.fill('apple');
  await ooo.pending('search-a');
  await box.fill('banana');
  await ooo.pending('search-b');
  const titles = page.locator('[role=dialog] .v-list-item-title:visible');
  await expect(titles.filter({ hasText: 'Banana Bread' }).first()).toBeVisible({ timeout: 15_000 });
  await ooo.rendered();
  await ooo.settled();
  await page.waitForTimeout(1_500); // let a late reply render before judging
  await test.step('ooo:assert:results-show-latest', async () => {
    await expect(box).toHaveValue('banana');
    await expect(titles).toHaveText(['Banana Bread'], { timeout: 1_000 });
  });
});
