import { test, expect } from '@playwright/test';
test('dashboard repo search shows the latest query', async ({ page }) => {
  await page.goto('/user/login');
  await page.locator('#user_name').fill('tester'); await page.locator('#password').fill('Synthetic-1234');
  await page.keyboard.press('Enter'); await page.waitForURL(/\/$/);
  const box = page.getByPlaceholder(/search repos/i);
  await box.fill('apple'); await page.waitForRequest(/q=apple/);
  await box.fill('banana');
  const list = page.locator('#dashboard-repo-list');
  await expect(list.getByText('tester/banana-bread')).toBeVisible();
  await expect(list.getByText('tester/apple-pie')).toHaveCount(0);
});
