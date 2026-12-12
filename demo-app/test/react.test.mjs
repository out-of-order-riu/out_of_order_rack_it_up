import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { startReactDemo } from '../react/server.mjs';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function setup(t, options) {
  const demo = await startReactDemo({ ...options, port: 0 });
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

const queryIs = (query) => (message) => {
  const url = new URL(message.url());
  return url.pathname === '/api/search' && url.searchParams.get('q') === query;
};

async function holdProductResponse(page) {
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/search?q=re', async (route) => {
    const response = await route.fetch();
    held.resolve(response.status());
    if (await release.promise) await route.fulfill({ response });
  }, { times: 1 });
  return { held: held.promise, release: () => release.resolve(true), discard: () => release.resolve(false) };
}

// Give the application a render opportunity after the network response and its continuations.
async function afterRender(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function waitForText(page, selector, text) {
  await page.waitForFunction(
    ({ selector, text }) => document.querySelector(selector)?.textContent === text,
    { selector, text },
  );
}

for (const fixed of [false, true]) {
  const mode = fixed ? 'fixed' : 'buggy';

  test(`React ${mode}: ordered interactions work across all six scenarios`, async (t) => {
    const { page, origin } = await setup(t, { fixed });
    await page.goto(`${origin}/shop`);
    const search = page.getByRole('searchbox', { name: 'Search products' });
    for (const query of ['re', 'react']) {
      await search.fill(query);
      await page.locator(`#results[aria-busy="false"] #rendered-query[data-query="${query}"]`).waitFor();
    }
    assert.deepEqual(await page.locator('#products li').allTextContents(), ['React Notebook$12']);

    await page.getByRole('link', { name: 'Checkout' }).click();
    await page.getByRole('button', { name: 'Create demo order' }).click();
    await waitForText(page, '#order-count', '1');
    await page.reload();
    assert.equal(await page.locator('#order-count').textContent(), '1');
    assert.equal(await page.locator('#pay').isDisabled(), true);
    await page.getByRole('link', { name: 'Orders' }).click();
    await page.getByRole('button', { name: 'Load orders' }).click();
    await page.getByText('Order 1 · Redwood Desk Tray · $19').waitFor();
    assert.equal(await page.locator('#spinner').isVisible(), false);

    await page.getByRole('link', { name: 'Estimate' }).click();
    await page.locator('#add-tray').click();
    await waitForText(page, '#subtotal', '$19');
    await page.locator('#add-notebook').click();
    await waitForText(page, '#subtotal', '$31');

    await page.getByRole('link', { name: 'Availability' }).click();
    await page.getByRole('button', { name: 'Start availability check' }).click();
    await waitForText(page, '#availability-snapshot', 'Available: Redwood Desk Tray');

    await page.getByRole('link', { name: 'Delivery' }).click();
    await page.getByRole('button', { name: 'Load delivery details' }).click();
    await waitForText(page, '#delivery-notice', 'Delivery details for Redwood Desk Tray');
    await page.getByRole('link', { name: 'Review delivery summary' }).click();
    await page.getByRole('heading', { name: 'Delivery summary' }).waitFor();
    assert.equal(await page.locator('#delivery-notice').textContent(), '');
  });

  test(`React ${mode}: stale search after an older response is delivered last`, async (t) => {
    const { page, origin } = await setup(t, { fixed });
    const response = await holdProductResponse(page);
    await page.goto(`${origin}/shop`);
    try {
      const search = page.getByRole('searchbox', { name: 'Search products' });
      await search.fill('re');
      assert.equal(await response.held, 200);
      await search.fill('react');
      await page.locator('#rendered-query[data-query="react"]').waitFor();
      assert.equal(await page.locator('#results').getAttribute('aria-busy'), 'true');

      const older = page.waitForResponse(queryIs('re'));
      response.release();
      assert.equal((await older).status(), 200);
      await page.locator('#results[aria-busy="false"]').waitFor();
      assert.equal(await search.inputValue(), 'react');
      assert.equal(await page.locator('#rendered-query').getAttribute('data-query'), fixed ? 'react' : 're');
      assert.equal(await page.getByText('Redwood Desk Tray').isVisible(), !fixed);
    } finally {
      response.discard();
    }
  });

  test(`React ${mode}: rapid checkout clicks persist the observable order count`, async (t) => {
    const { page, origin } = await setup(t, { fixed });
    const keys = [];
    page.on('request', (request) => {
      if (request.url() === `${origin}/api/orders` && request.method() === 'POST') {
        keys.push(request.headers()['idempotency-key']);
      }
    });

    await page.goto(`${origin}/checkout`);
    const button = page.getByRole('button', { name: 'Create demo order' });
    await button.evaluate(control => {
      control.click();
      control.click();
    });
    await waitForText(page, '#order-count', fixed ? '1' : '2');
    assert.deepEqual(keys, Array(fixed ? 1 : 2).fill(await button.getAttribute('data-key')));
    const api = await page.request.get(`${origin}/api/orders`);
    assert.deepEqual((await api.json()).orders, (fixed ? [1] : [1, 2]).map(id => ({
      id, item: 'Redwood Desk Tray', total: 19,
    })));
    const fresh = await browser.newContext();
    try {
      const isolated = await fresh.request.get(`${origin}/api/orders`);
      assert.deepEqual(await isolated.json(), { orders: [] });
    } finally {
      await fresh.close();
    }
  });

  for (const failure of ['HTTP 500', 'network rejection']) {
    test(`React ${mode}: order history under ${failure}`, async (t) => {
      const { page, origin } = await setup(t, { fixed });
      await page.route('**/api/orders/history', route => failure === 'HTTP 500'
        ? route.fulfill({ status: 500, body: 'Forced error' }) : route.abort(), { times: 1 });
      await page.goto(`${origin}/orders`);
      const path = (message) => message.url().endsWith('/api/orders/history');
      const delivered = failure === 'HTTP 500'
        ? page.waitForResponse(response => path(response) && response.status() === 500)
        : page.waitForEvent('requestfailed', path);
      await page.getByRole('button', { name: 'Load orders' }).click();
      await delivered;
      const spinner = page.locator('#spinner');
      const retry = page.getByRole('button', { name: 'Retry' });
      if (fixed) {
        await retry.waitFor();
        assert.equal(await spinner.isVisible(), false);
        await retry.click();
        await page.getByText('No orders yet.').waitFor();
        assert.equal(await page.getByRole('alert').isVisible(), false);
      } else {
        await afterRender(page);
        assert.equal(await spinner.isVisible(), true);
        assert.equal(await retry.isVisible(), false);
      }
    });
  }

  test(`React ${mode}: order history with a response stalled past the deadline`, async (t) => {
    const { page, origin } = await setup(t, { fixed });
    await page.clock.install();
    const held = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route('**/api/orders/history', async route => {
      held.resolve();
      await release.promise;
      await route.abort().catch(() => {});
    }, { times: 1 });
    await page.goto(`${origin}/orders`);
    try {
      const button = page.getByRole('button', { name: 'Load orders' });
      await button.click();
      await held.promise;
      await page.clock.runFor(2000);
      const spinner = page.locator('#spinner');
      const retry = page.getByRole('button', { name: 'Retry' });
      if (fixed) {
        await retry.waitFor();
        assert.equal(await spinner.isVisible(), false);
        await retry.click();
        await page.getByText('No orders yet.').waitFor();
      } else {
        assert.equal(await spinner.isVisible(), true);
        assert.equal(await retry.isVisible(), false);
        assert.equal(await button.isDisabled(), true);
      }
    } finally {
      release.resolve();
    }
  });

  test(`React ${mode}: overlapping estimate requests retain both additions`, async (t) => {
    const { page, origin } = await setup(t, { fixed });
    const response = await holdProductResponse(page);
    await page.goto(`${origin}/estimate`);
    try {
      await page.getByRole('button', { name: 'Add desk tray to estimate' }).click();
      assert.equal(await response.held, 200);
      await page.getByRole('button', { name: 'Add notebook to estimate' }).click();
      await waitForText(page, '#subtotal', '$12');
      assert.equal(await page.locator('#subtotal').locator('..').getAttribute('aria-busy'), 'true');
      response.release();
      await page.locator('[aria-busy="false"] #subtotal').waitFor();
      assert.equal(await page.locator('#subtotal').textContent(), fixed ? '$31' : '$19');
    } finally {
      response.discard();
    }
  });

  test(`React ${mode}: stopping availability suppresses updates from the pending effect`, async (t) => {
    const { page, origin } = await setup(t, { fixed });
    const response = await holdProductResponse(page);
    await page.goto(`${origin}/availability`);
    try {
      await page.getByRole('button', { name: 'Start availability check' }).click();
      assert.equal(await response.held, 200);
      const completion = fixed ? page.waitForEvent('requestfailed', queryIs('re')) : page.waitForResponse(queryIs('re'));
      await page.getByRole('button', { name: 'Stop availability check' }).click();
      await waitForText(page, '#availability-state', 'Availability check paused.');
      if (fixed) {
        assert.match((await completion).failure()?.errorText, /ABORTED/);
        response.discard();
        assert.equal(await page.locator('#availability-snapshot').textContent(), 'No availability snapshot.');
      } else {
        response.release();
        assert.equal((await completion).status(), 200);
        await waitForText(page, '#availability-snapshot', 'Available: Redwood Desk Tray');
      }
    } finally {
      response.discard();
    }
  });

  test(`React ${mode}: a delayed delivery result is scoped to the initiating view`, async (t) => {
    const { page, origin } = await setup(t, { fixed });
    const response = await holdProductResponse(page);
    await page.goto(`${origin}/delivery`);
    try {
      await page.getByRole('button', { name: 'Load delivery details' }).click();
      assert.equal(await response.held, 200);
      await page.getByRole('link', { name: 'Review delivery summary' }).click();
      await page.getByRole('heading', { name: 'Delivery summary' }).waitFor();
      assert.equal(new URL(page.url()).pathname, '/delivery-summary');
      assert.equal(await page.locator('#delivery-notice').textContent(), '');
      const delivered = page.waitForResponse(queryIs('re'));
      response.release();
      const result = await delivered;
      assert.equal(result.status(), 200);
      assert.equal(await result.finished(), null);
      if (fixed) {
        await afterRender(page);
        assert.equal(await page.locator('#delivery-notice').textContent(), '');
      } else {
        await waitForText(page, '#delivery-notice', 'Delivery details for Redwood Desk Tray');
      }
      assert.equal(new URL(page.url()).pathname, '/delivery-summary');
    } finally {
      response.discard();
    }
  });
}

test('React Vite dev server shares health, verification and reset with the core backend', async (t) => {
  const token = '0123456789abcdef'.repeat(2);
  const { page, origin } = await setup(t, { dev: true, fixed: true, token, enableReset: true });
  await page.goto(`${origin}/shop`);
  await page.getByRole('searchbox', { name: 'Search products' }).waitFor();
  assert.deepEqual(await (await page.request.get(`${origin}/healthz`)).json(), { status: 'ready', mode: 'fixed' });
  assert.equal((await (await page.request.get(`${origin}/.well-known/outoforder.txt`)).text()).trim(), token);
  assert.equal((await page.request.post(`${origin}/__reset`)).status(), 204);
});

test('React fixed search recovers from a stalled response and accepts a new query', async (t) => {
  const { page, origin } = await setup(t, { fixed: true });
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

test('React fixed search ignores an older stalled request after a newer result arrives', async (t) => {
  const { page, origin } = await setup(t, { fixed: true });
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
