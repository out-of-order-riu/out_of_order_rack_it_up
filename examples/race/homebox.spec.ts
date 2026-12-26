import { test, expect } from '@playwright/test';
test('item search shows the latest query', async ({ page }) => {
  await page.goto('/');
  await page.locator('input').first().fill('t@example.com'); await page.locator('input[type=password]').first().fill('Synthetic-1234');
  await page.keyboard.press('Enter'); await page.waitForURL(/home/);
  await page.goto('/search');
  const box = page.getByPlaceholder('Search').last();
  await expect(page.getByText('Apple peeler').first()).toBeVisible();
  await Promise.all([page.waitForRequest(/q=apple/), box.fill('apple')]);
  await box.fill('banana');
  await expect(page.getByText('Banana slicer').first()).toBeVisible();
  await expect(page.getByText('Apple peeler')).toHaveCount(0);
});
