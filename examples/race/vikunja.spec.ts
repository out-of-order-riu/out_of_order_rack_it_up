import { test, expect } from '@playwright/test';
test.beforeEach(async ({ page }) => {
  await page.goto('/login');
  await page.locator('#username').fill('tester'); await page.locator('#password').fill('Synthetic-1234');
  await page.keyboard.press('Enter'); await page.waitForURL(u => !u.pathname.includes('login'));
});
test('switching projects shows the tasks of the open project', async ({ page }) => {
  const menu = page.locator('.menu-container, aside').first();
  await menu.getByText('Garden').click(); await page.waitForRequest(/\/projects\/3\/views\/\d+\/tasks/);
  await menu.getByText('Kitchen').click();
  await expect(page.getByText('Apple pie').first()).toBeVisible();
  await expect(page.getByText('Mow lawn')).toHaveCount(0);
});
test('quick search shows the latest query', async ({ page }) => {
  await page.goto('/projects/2');
  await expect(page.getByText('Apple pie').first()).toBeVisible();
  await page.keyboard.press('Control+k');
  const box = page.getByPlaceholder(/type a command or search/i);
  await Promise.all([page.waitForRequest(/tasks\?q=apple/), box.pressSequentially('apple')]);
  await box.press('Control+a'); await box.pressSequentially('banana');
  const dialog = page.locator('.quick-actions');
  await expect(dialog.getByText('Banana bread').first()).toBeVisible();
  await expect(dialog.getByText('Apple pie')).toHaveCount(0);
});
