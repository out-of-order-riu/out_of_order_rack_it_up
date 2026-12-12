import type { Finding } from './report';

export type ExportResult = { source: string; filename: string } | { reason: string };

const literal = (value: string) => JSON.stringify(value).replace(/[\u2028\u2029]/g, character =>
  character === '\u2028' ? '\\u2028' : '\\u2029');

function rejection(reason: string): ExportResult { return { reason }; }

/** Only the local Paper & Grain contract has a serialized, reviewed oracle. */
export function exportRegression(finding: Finding): ExportResult {
  if (finding.classification !== 'confirmed') return rejection('Only rule-backed confirmed findings can be exported.');
  const journey = finding.journey;
  const perturbation = finding.perturbation;
  if (!journey?.pageUrl || !journey.steps?.length || !perturbation) return rejection('Journey or perturbation evidence is missing.');
  const url = new URL(journey.pageUrl);
  if (perturbation.kind === 'duplicate' && perturbation.delayMs !== undefined &&
      (typeof perturbation.delayMs !== 'number' || !Number.isFinite(perturbation.delayMs))) return rejection('Duplicate delay evidence is invalid.');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.protocol !== 'http:') {
    return rejection('This oracle is available only for the local Paper & Grain demo.');
  }
  if (journey.steps[0]?.action !== 'goto' || journey.steps[0].url !== journey.pageUrl) {
    return rejection('The recorded starting step is unsupported.');
  }
  const steps = journey.steps.slice(1);
  const requests = finding.failingRequests ?? [];
  const api = (path: string, method: string) => requests.filter(event => {
    try {
      const requestUrl = new URL(event.url);
      return requestUrl.origin === url.origin && requestUrl.pathname === path && event.method === method;
    } catch { return false; }
  });
  const testName = literal(`correct behavior after ${finding.id}`);
  const prelude = `// Generated from a confirmed OutOfOrder finding. Run only against an authorized, isolated Paper & Grain test environment.\n` +
    `// Set TARGET_URL to the buggy or fixed demo origin. Each test uses a fresh browser context.\n` +
    `import { test, expect } from 'playwright/test';\n` +
    `const target = process.env.TARGET_URL ?? ${literal(url.origin)};\n` +
    `test.setTimeout(15_000);\n`;
  let body: string;
  let suffix: string;

  if (finding.rules.includes('mutation-idempotency-isolated-backend') && finding.type === 'double-submit') {
    if (url.pathname !== '/checkout' || perturbation.kind !== 'duplicate' || perturbation.stepIndex !== 1 ||
        steps.length !== 1 || steps[0].action !== 'click' || steps[0].selector !== '#pay' ||
        steps[0].mutationSemantics !== 'idempotent' || steps[0].httpMethod !== 'POST' ||
        perturbation.delayMs === undefined || perturbation.delayMs > 1000 ||
        api('/api/orders', 'POST').length < 2 ||
        api('/api/orders', 'POST').slice(0, 2).some((event, index) =>
          event.index !== index || event.stepIndex !== 1 || event.occurrence !== index || !event.identityKey)) {
      return rejection('Checkout demo contract or duplicate request evidence is incomplete.');
    }
    suffix = 'checkout';
    body = `  await page.goto(target + '/checkout');\n` +
      `  const button = page.locator(${literal(steps[0].selector)});\n` +
      `  const before = await page.request.get(target + '/api/orders');\n` +
      `  expect(before.ok()).toBeTruthy();\n` +
      `  const startingCount = (await before.json()).orders.length;\n` +
      `  const submissions: string[] = [];\n` +
      `  const posted: import('playwright').Request[] = [];\n` +
      `  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).origin === new URL(target).origin && new URL(request.url()).pathname === '/api/orders') { submissions.push(request.headers()['idempotency-key'] ?? ''); posted.push(request); } });\n` +
      `  await button.click();\n` +
      `  await page.waitForTimeout(${perturbation.delayMs}); // Recorded duplicate-step delay.\n` +
      `  await button.evaluate(element => (element as HTMLButtonElement).click());\n` +
      `  await expect.poll(async () => (await (await page.request.get(target + '/api/orders')).json()).orders.length).toBeGreaterThan(startingCount);\n` +
      `  await Promise.all(posted.map(request => request.response()));\n` +
      `  expect(submissions, 'UI must prevent a duplicate network POST').toHaveLength(1);\n` +
      `  expect(submissions[0]).toBe(await button.getAttribute('data-key'));\n` +
      `  const after = await page.request.get(target + '/api/orders');\n` +
      `  expect(after.ok()).toBeTruthy();\n` +
      `  expect((await after.json()).orders.length - startingCount).toBe(1);\n`;
    body += `});\n` +
      `test(${literal(`backend idempotency after ${finding.id}`)}, async ({ page }) => {\n` +
      `  await page.goto(target + '/checkout');\n` +
      `  const key = await page.locator('#pay').getAttribute('data-key');\n` +
      `  expect(key).toBeTruthy();\n` +
      `  const before = await page.request.get(target + '/api/orders');\n` +
      `  expect(before.ok()).toBeTruthy();\n` +
      `  const startingCount = (await before.json()).orders.length;\n` +
      `  const options = { headers: { 'Idempotency-Key': key! } };\n` +
      `  const first = await page.request.post(target + '/api/orders', options);\n` +
      `  const second = await page.request.post(target + '/api/orders', options);\n` +
      `  expect(first.ok()).toBeTruthy(); expect(second.ok()).toBeTruthy();\n` +
      `  const firstOrder = (await first.json()).order;\n` +
      `  const secondOrder = (await second.json()).order;\n` +
      `  expect(secondOrder.id, 'same idempotency key must return the first order').toBe(firstOrder.id);\n` +
      `  const after = await page.request.get(target + '/api/orders');\n` +
      `  expect(after.ok()).toBeTruthy();\n` +
      `  expect((await after.json()).orders.length - startingCount).toBe(1);\n`;
  } else if (finding.rules.includes('ui-recovery-on-http-failure') && finding.type === 'unhandled-failure') {
    if (url.pathname !== '/orders' || perturbation.kind !== 'fail' || !['500', 'abort'].includes(perturbation.mode) ||
        steps.length !== 1 || steps[0].action !== 'click' || steps[0].selector !== '#load-orders' ||
        steps[0].httpMethod !== 'GET' || api('/api/orders/history', 'GET').length !== 1 ||
        perturbation.requestIndex !== api('/api/orders/history', 'GET')[0].index ||
        api('/api/orders/history', 'GET')[0].occurrence !== 0 ||
        !perturbation.requestIdentityKey ||
        perturbation.requestIdentityKey !== api('/api/orders/history', 'GET')[0].identityKey) {
      return rejection('History demo contract or targeted failure evidence is incomplete.');
    }
    suffix = 'history';
    const mode = perturbation.mode;
    body = `  let injected = 0;\n` +
      `  await page.route('**/api/orders/history', async route => {\n` +
      `    const requestUrl = new URL(route.request().url());\n` +
      `    if (requestUrl.origin !== new URL(target).origin || route.request().method() !== 'GET' || injected++) return route.continue();\n` +
      (mode === '500' ? `    await route.fulfill({ status: 500, body: 'Forced error' });\n` : `    await route.abort();\n`) +
      `  });\n` +
      `  await page.goto(target + '/orders');\n` +
      `  const failed = ${mode === '500' ? `page.waitForResponse(response => response.status() === 500 && new URL(response.url()).pathname === '/api/orders/history')` : `page.waitForEvent('requestfailed', request => new URL(request.url()).pathname === '/api/orders/history')`};\n` +
      `  await page.locator(${literal(steps[0].selector)}).click();\n` +
      `  await failed;\n` +
      `  expect(injected).toBe(1);\n` +
      `  await expect(page.locator('#spinner')).toBeHidden();\n` +
      `  await expect(page.getByRole('alert')).toBeVisible();\n` +
      `  await page.getByRole('button', { name: 'Retry' }).click();\n` +
      `  await expect(page.getByText('No orders yet.')).toBeVisible();\n`;
  } else if (finding.rules.some(rule => rule === 'input-output-binding:demo-shop-search-results' || rule === 'demo-search-latest-query')) {
    const search = api('/api/search', 'GET');
    const values = steps.filter(step => step.action === 'input').map(step => step.value);
    if (!['/', '/shop'].includes(url.pathname) || url.search || url.hash || perturbation.kind !== 'reorder' ||
        perturbation.deliveryOrder.join(',') !== '1,0' || steps.length !== 2 ||
        steps.some(step => step.action !== 'input' || step.selector !== '#search') ||
        values.some(value => !value) || values[0] === values[1] || search.length !== 2 ||
        search[0].index !== 0 || search[1].index !== 1 ||
        search.some(event => !event.identityKey || event.occurrence !== 0) ||
        (perturbation.deliveryIdentities &&
          perturbation.deliveryIdentities.join(',') !== [search[1].identityKey, search[0].identityKey].join(',')) ||
        new URL(search[0].url).searchParams.get('q') !== values[0] ||
        new URL(search[1].url).searchParams.get('q') !== values[1]) {
      return rejection('Search demo contract or reordered request evidence is incomplete.');
    }
    suffix = 'search';
    body = `  let held = 0; let released = 0;\n` +
      `  let releaseOlder!: () => void;\n` +
      `  const gate = new Promise<void>(resolve => { releaseOlder = resolve; });\n` +
      `  await page.route('**/api/search?*', async route => {\n` +
      `    const requestUrl = new URL(route.request().url());\n` +
      `    if (requestUrl.origin !== new URL(target).origin || route.request().method() !== 'GET' || requestUrl.searchParams.get('q') !== ${literal(values[0]!)} || held++) return route.continue();\n` +
      `    const response = await route.fetch();\n` +
      `    await gate; released++; await route.fulfill({ response });\n` +
      `  });\n` +
      `  try {\n` +
      `    await page.goto(target + ${literal(url.pathname)});\n` +
      `    const input = page.locator('#search');\n` +
      `    const older = page.waitForRequest(request => new URL(request.url()).pathname === '/api/search' && new URL(request.url()).searchParams.get('q') === ${literal(values[0]!)});\n` +
      `    await input.fill(${literal(values[0]!)}); await older;\n` +
      (steps[1].delayMs !== undefined ? `    await page.waitForTimeout(${Math.min(Number(steps[1].delayMs), 1000)}); // Recorded spacing between inputs.\n` : '') +
      `    const newer = page.waitForResponse(response => new URL(response.url()).pathname === '/api/search' && new URL(response.url()).searchParams.get('q') === ${literal(values[1]!)});\n` +
      `    await input.fill(${literal(values[1]!)}); const newest = await newer; expect(newest.status()).toBe(200);\n` +
      `    const expectedProducts = (await newest.json()).products.map((product: { name: string; price: number }) => product.name + '$' + product.price);\n` +
      `    await expect(page.locator('#rendered-query')).toHaveAttribute('data-query', ${literal(values[1]!)});\n` +
      `    const oldResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/search' && new URL(response.url()).searchParams.get('q') === ${literal(values[0]!)});\n` +
      `    releaseOlder(); expect((await oldResponse).status()).toBe(200);\n` +
      `    expect(held).toBe(1); expect(released).toBe(1);\n` +
      `    await expect(page.locator('#results')).toHaveAttribute('aria-busy', 'false');\n` +
      `    await expect(input).toHaveValue(${literal(values[1]!)});\n` +
      `    await expect.poll(async () => page.locator('#products li').evaluateAll(rows => rows.map(row => row.textContent?.replace(/\\s+/g, '') ?? ''))).toEqual(expectedProducts.map((product: string) => product.replace(/\\s+/g, '')));\n` +
      `    await expect(page.locator('#rendered-query')).toHaveAttribute('data-query', ${literal(values[1]!)});\n` +
      `  } finally { releaseOlder(); }\n`;
  } else return rejection('No reviewed correct-outcome oracle exists for this rule and perturbation.');

  const filename = `outoforder-${suffix}-${finding.id.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60)}.spec.ts`;
  const contract = `  const health = await page.request.get(target + '/healthz');\n` +
    `  expect(health.ok()).toBeTruthy();\n` +
    `  const identity = await health.json();\n` +
    `  expect(identity.status).toBe('ready');\n` +
    `  expect(['buggy', 'fixed']).toContain(identity.mode);\n`;
  return { filename, source: prelude + `test(${testName}, async ({ page }) => {\n` + contract + body + `});\n` };
}
