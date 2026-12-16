// Independent check of the Mealie HOME-PAGE search (/g/home), the flow adapters/playwright/mealie.spec.ts uses.
// Plain Playwright, no OutOfOrder code. Needs a seeded instance on 127.0.0.1:19931 (Apple Tart, Banana Bread).
// usage: node harness/v2-ground-truth/mealie-home-search.mjs
import { chromium } from 'playwright';
const base = 'http://127.0.0.1:19931';
const version = (await (await fetch(`${base}/api/app/about`)).json()).version;
const browser = await chromium.launch();
for (const schedule of ['forward', 'reverse']) for (let n = 1; n <= 3; n++) {
  const ctx = await browser.newContext();
  await ctx.request.post(`${base}/api/auth/token`, { form: { username: 'changeme@example.com', password: 'MyPassword' } });
  const page = await ctx.newPage();
  const gate = {}, arrived = {}, delivered = {};
  for (const q of ['apple', 'banana']) { gate[q] = Promise.withResolvers(); arrived[q] = Promise.withResolvers(); delivered[q] = Promise.withResolvers(); }
  await page.route(u => u.pathname === '/api/recipes' && ['apple', 'banana'].includes(u.searchParams.get('search')), async route => {
    const q = new URL(route.request().url()).searchParams.get('search');
    const response = await route.fetch(); arrived[q].resolve(); await gate[q].promise; await route.fulfill({ response });
  });
  page.on('requestfinished', r => { const q = new URL(r.url()).searchParams.get('search'); if (delivered[q]) delivered[q].resolve(); });
  await page.goto(`${base}/g/home`);
  const field = page.getByPlaceholder('Search...', { exact: true });
  await page.getByText('Apple Tart', { exact: true }).first().waitFor();
  await field.fill('apple'); await arrived.apple.promise;
  await field.fill('banana'); await arrived.banana.promise;
  const [first, second] = schedule === 'forward' ? ['apple', 'banana'] : ['banana', 'apple'];
  gate[first].resolve(); await delivered[first].promise;
  let rendered = null;
  if (schedule === 'reverse') rendered = await page.getByText('Banana Bread', { exact: true }).first().waitFor({ timeout: 5000 }).then(() => true, () => false);
  else await page.waitForTimeout(300);
  gate[second].resolve(); await delivered[second].promise; await page.waitForTimeout(1500);
  const apple = await page.getByText('Apple Tart', { exact: true }).count();
  const banana = await page.getByText('Banana Bread', { exact: true }).count();
  console.log(JSON.stringify({ version, schedule, n, bananaRenderedBeforeApple: rendered, input: await field.inputValue(), appleTart: apple, bananaBread: banana }));
  await ctx.close();
}
await browser.close();
