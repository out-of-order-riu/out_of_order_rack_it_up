import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { startDemo } from '../src/server.mjs';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function setup(t, fixed) {
  const demo = await startDemo({ port: 0, fixed });
  let context;
  t.after(async () => {
    try {
      await context?.close();
    } finally {
      await demo.close();
    }
  });
  context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  return { page, origin: demo.origin };
}

function matchesQuery(query) {
  return (message) => {
    const url = new URL(message.url());
    return url.pathname === '/api/search' && url.searchParams.get('q') === query;
  };
}

function settledSearch(page) {
  return page.waitForFunction(() => document.querySelector('#results').getAttribute('aria-busy') === 'false');
}

async function readRenderedQuery(page) {
  return page.locator('#rendered-query').getAttribute('data-query');
}

for (const fixed of [false, true]) {
  const mode = fixed ? 'fixed' : 'buggy';
  const expectedOrders = fixed ? 1 : 2;

  test(`${mode}: two immediate checkout clicks create ${expectedOrders} demo order(s)`, async (t) => {
    const { page, origin } = await setup(t, fixed);
    const ordersUrl = `${origin}/api/orders`;
    const submissionKeys = [];
    page.on('request', (request) => {
      if (request.url() === ordersUrl && request.method() === 'POST') {
        submissionKeys.push(request.headers()['idempotency-key']);
      }
    });

    await page.goto(`${origin}/checkout`);
    assert.equal(await page.locator('#order-count').textContent(), '0');
    const createOrder = page.getByRole('button', { name: 'Create demo order' });
    assert.equal(await createOrder.isEnabled(), true);
    // Both clicks run in one browser task, before either response can be processed.
    await createOrder.evaluate((button) => {
      button.click();
      button.click();
    });

    await page.waitForFunction((count) => document.querySelector('#order-count').textContent === count, String(expectedOrders));
    const response = await page.request.get(ordersUrl);
    assert.equal(response.status(), 200);
    const { orders } = await response.json();
    assert.deepEqual(orders.map(({ id }) => id), fixed ? [1] : [1, 2]);
    assert.ok(orders.every(({ item, total }) => item === orders[0].item && total === orders[0].total));
    const checkoutKey = await createOrder.getAttribute('data-key');
    assert.ok(checkoutKey);
    assert.deepEqual(submissionKeys, Array(expectedOrders).fill(checkoutKey));
  });

  test(`${mode}: search baseline delivers re then react and renders the latest query`, async (t) => {
    const { page, origin } = await setup(t, fixed);
    await page.goto(`${origin}/shop`);
    const search = page.getByRole('searchbox', { name: 'Search products' });
    const delivered = [];
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.pathname === '/api/search') delivered.push(url.searchParams.get('q'));
    });
    const older = page.waitForResponse(matchesQuery('re'));
    await search.fill('re');
    assert.equal((await older).status(), 200);
    await page.waitForFunction(() => document.querySelector('#rendered-query').dataset.query === 're');
    await settledSearch(page);
    await search.fill('react');
    await settledSearch(page);
    assert.deepEqual(delivered, ['re', 'react']);
    assert.equal(await readRenderedQuery(page), 'react');
    assert.deepEqual(await page.locator('#products li').allTextContents(), ['React Notebook$12']);
  });

  test(`${mode}: both searches overlap and react arrives before re`, async (t) => {
    const { page, origin } = await setup(t, fixed);
    const releaseOlder = Promise.withResolvers();
    await page.route('**/api/search?*', async (route) => {
      if (new URL(route.request().url()).searchParams.get('q') !== 're') return route.continue();
      const response = await route.fetch();
      await releaseOlder.promise;
      await route.fulfill({ response });
    });

    await page.goto(`${origin}/shop`);
    const search = page.getByRole('searchbox', { name: 'Search products' });
    try {
      const olderStarted = page.waitForRequest(matchesQuery('re'));
      await search.fill('re');
      await olderStarted;
      const newer = page.waitForResponse(matchesQuery('react'));
      await search.fill('react');
      assert.equal((await newer).status(), 200);
      await page.waitForFunction(() => document.querySelector('#rendered-query').dataset.query === 'react');
      assert.equal(await page.locator('#results').getAttribute('aria-busy'), 'true');

      const older = page.waitForResponse(matchesQuery('re'));
      releaseOlder.resolve();
      assert.equal((await older).status(), 200);
      await settledSearch(page);
      assert.equal(await search.inputValue(), 'react');
      assert.equal(await readRenderedQuery(page), fixed ? 'react' : 're');
      assert.equal(await page.getByText('Redwood Desk Tray').isVisible(), !fixed);
    } finally {
      releaseOlder.resolve();
    }
  });

  test(`${mode}: one checkout click shows one demo order after the response and on reload`, async (t) => {
    const { page, origin } = await setup(t, fixed);
    const posted = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route('**/api/orders', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      posted.resolve(response.status());
      await release.promise;
      await route.fulfill({ response });
    });

    await page.goto(`${origin}/checkout`);
    const createOrder = page.getByRole('button', { name: 'Create demo order' });
    try {
      await createOrder.click();
      assert.equal(await posted.promise, 201);
      assert.equal(await createOrder.isDisabled(), fixed);
      assert.equal(await page.locator('#order-count').textContent(), '0');
    } finally {
      release.resolve();
    }
    await page.waitForFunction(() => document.querySelector('#order-count').textContent === '1');
    const api = await page.request.get(`${origin}/api/orders`);
    assert.equal((await api.json()).orders.length, 1);
    await page.reload();
    assert.equal(await page.locator('#order-count').textContent(), '1');
    assert.equal(await createOrder.isDisabled(), true);
  });

  test(`${mode}: unperturbed order history clears the spinner`, async (t) => {
    const { page, origin } = await setup(t, fixed);
    await page.goto(`${origin}/orders`);
    await page.getByRole('button', { name: 'Load orders' }).click();
    await page.getByText('No orders yet.').waitFor();
    assert.equal(await page.locator('#spinner').isVisible(), false);
  });

  for (const failure of ['HTTP 500', 'network rejection']) {
    test(`${mode}: history under ${failure}`, async (t) => {
      const { page, origin } = await setup(t, fixed);
      // Wait for a browser task after fetch settles so the UI has processed the failure.
      await page.addInitScript(() => {
        const originalFetch = window.fetch;
        window.fetch = (url, options) => originalFetch(url, options).finally(() => {
          if (url === '/api/orders/history') setTimeout(() => { window.historyFetchSettled = true; }, 0);
        });
      });
      let requests = 0;
      await page.route('**/api/orders/history', (route) => {
        requests += 1;
        if (requests > 1) return route.continue();
        return failure === 'HTTP 500' ? route.fulfill({ status: 500, body: 'Forced error' }) : route.abort();
      });

      await page.goto(`${origin}/orders`);
      const failed = failure === 'HTTP 500'
        ? page.waitForResponse((response) => response.url().endsWith('/api/orders/history') && response.status() === 500)
        : page.waitForEvent('requestfailed', (request) => request.url().endsWith('/api/orders/history'));
      await page.getByRole('button', { name: 'Load orders' }).click();
      await failed;
      await page.waitForFunction(() => window.historyFetchSettled);
      assert.equal(await page.locator('#spinner').isVisible(), !fixed);
      assert.equal(await page.getByRole('alert').isVisible(), fixed);
      const retry = page.getByRole('button', { name: 'Retry' });
      assert.equal(await retry.isVisible(), fixed);

      if (fixed) {
        await retry.click();
        await page.getByText('No orders yet.').waitFor();
        assert.equal(await page.locator('#spinner').isVisible(), false);
        assert.equal(await page.getByRole('alert').isVisible(), false);
      }
      assert.equal(requests, fixed ? 2 : 1);
    });
  }
}

test('Vanilla fixed search recovers from a stalled response and accepts a new query', async (t) => {
  const { page, origin } = await setup(t, true);
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/search?q=re', async route => {
    held.resolve(); await release.promise; await route.abort().catch(() => undefined);
  }, { times: 1 });
  try {
    await page.goto(origin + '/shop');
    await page.locator('#search').fill('re');
    await held.promise;
    await page.waitForFunction(() => document.querySelector('#results').getAttribute('aria-busy') === 'false' &&
      document.querySelector('#rendered-query').textContent.includes('Could not load products'), undefined, { timeout: 2900 });
    assert.equal(await page.locator('#rendered-query').getAttribute('data-query'), null);
    await page.locator('#search').fill('react');
    await page.waitForFunction(() => document.querySelector('#rendered-query').getAttribute('data-query') === 'react');
  } finally { release.resolve(); }
});

test('Vanilla fixed search ignores an older stalled request after a newer result arrives', async (t) => {
  const { page, origin } = await setup(t, true);
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/search?q=re', async route => {
    held.resolve(); await release.promise; await route.abort().catch(() => undefined);
  }, { times: 1 });
  try {
    await page.goto(origin + '/shop');
    await page.locator('#search').fill('re');
    await held.promise;
    await page.locator('#search').fill('react');
    await page.waitForFunction(() => document.querySelector('#rendered-query').getAttribute('data-query') === 'react');
    await page.waitForFunction(() => document.querySelector('#results').getAttribute('aria-busy') === 'false', undefined, { timeout: 2900 });
    assert.equal(await page.locator('#rendered-query').getAttribute('data-query'), 'react');
  } finally { release.resolve(); }
});

test('Vanilla fixed history clears a stalled request and retries', async (t) => {
  const { page, origin } = await setup(t, true);
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/orders/history', async route => {
    held.resolve(); await release.promise; await route.abort().catch(() => undefined);
  }, { times: 1 });
  try {
    await page.goto(origin + '/orders');
    await page.locator('#load-orders').click();
    await held.promise;
    await page.locator('#history-error').waitFor({ state: 'visible', timeout: 2900 });
    assert.equal(await page.locator('#spinner').isVisible(), false);
    await page.locator('#retry-orders').click();
    await page.locator('#history-empty').waitFor({ state: 'visible' });
  } finally { release.resolve(); }
});
