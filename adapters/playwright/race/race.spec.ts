// Ordinary Playwright tests with no OutOfOrder code: `outoforder race` must judge them unchanged.
import { createServer } from 'node:http';
import { test, expect, type Page } from '@playwright/test';

const RECIPES = ['Apple Pie', 'Banana Bread'];
const PAGE = `<!doctype html><meta charset="utf-8"><input aria-label="Search"><p id="error"></p><ul></ul><script>
  const mode = location.search.slice(1); let latest = 0, controller;
  document.querySelector('input').addEventListener('input', async event => {
    const id = ++latest;
    if (mode === 'abort') { controller?.abort(); controller = new AbortController(); }
    const started = performance.now(); let items;
    try { items = await (await fetch('/api/search?q=' + event.target.value, { signal: controller?.signal })).json(); } catch { return; }
    if (mode === 'impatient' && performance.now() - started > 80) document.querySelector('#error').textContent = 'Timed out';
    if (mode !== 'buggy' && id !== latest) return;
    document.querySelector('ul').replaceChildren(...items.map(t => Object.assign(document.createElement('li'), { textContent: t })));
  });
</script>`;
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname !== '/api/search') { res.setHeader('content-type', 'text/html'); res.end(PAGE); return; }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(RECIPES.filter(r => r.toLowerCase().includes(url.searchParams.get('q') ?? ''))));
});
test.beforeAll(() => new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); }));
test.afterAll(() => { server.closeAllConnections(); server.close(); });

async function open(page: Page, mode: string) {
  const { port } = server.address() as { port: number };
  await page.goto(`http://127.0.0.1:${port}/?${mode}`);
}
async function search(page: Page) {
  await page.getByLabel('Search').fill('apple');
  await page.getByLabel('Search').fill('banana');
}
const results = (page: Page) => page.getByRole('listitem');

for (const mode of ['buggy', 'fixed', 'abort']) {
  test(`${mode} search shows the latest query`, async ({ page }) => {
    await open(page, mode);
    await search(page);
    await expect(results(page)).toHaveText(['Banana Bread']);
  });
}
test('mocked buggy search', async ({ page }) => {
  await open(page, 'buggy');
  await page.route('**/api/search*', route => route.fulfill({ json: [new URL(route.request().url()).searchParams.get('q')] }));
  await search(page);
  await expect(results(page)).toHaveText(['banana']);
});
test('impatient search has no error', async ({ page }) => {
  await open(page, 'impatient');
  await search(page);
  await expect(page.locator('#error')).toBeEmpty();
});
test('waits for the first result', async ({ page }) => {
  await open(page, 'buggy');
  await page.getByLabel('Search').fill('apple');
  await expect(results(page)).toHaveText(['Apple Pie']);
  await page.getByLabel('Search').fill('banana');
  await expect(results(page)).toHaveText(['Banana Bread']);
});
test('checks nothing', async ({ page }) => {
  await open(page, 'buggy');
  await search(page);
  await page.waitForTimeout(1_000);
});
