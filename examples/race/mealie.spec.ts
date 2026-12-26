import { test, expect } from '@playwright/test';
test.beforeEach(async ({ page }) => {
  const r = await page.request.post('/api/auth/token', { form: { username: 'changeme@example.com', password: 'MyPassword' } });
  expect(r.ok()).toBe(true);
});
test('search dialog shows the latest query', async ({ page }) => {
  await page.goto('/user/profile');
  await page.locator('#input-v-0-4').or(page.getByPlaceholder(/search/i)).first().click();
  const box = page.locator('#arrow-search');
  await box.fill('apple'); await page.waitForRequest(/search=apple/);
  await box.fill('banana');
  await expect(page.locator('[role=dialog] .v-list-item-title:visible')).toHaveText(['Banana Bread']);
});
test('home search shows the latest query', async ({ page }) => {
  await page.goto('/g/home');
  await page.getByText('Apple Pie', { exact: true }).first().waitFor();
  const box = page.getByPlaceholder('Search...', { exact: true });
  await box.fill('apple'); await page.waitForRequest(/search=apple/);
  await box.fill('banana');
  await expect(page.getByText('Banana Bread', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Apple Pie', { exact: true })).toHaveCount(0);
});
