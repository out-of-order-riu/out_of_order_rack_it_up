import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { normalizeReport } from '../src/features/report/report.ts';
import { exportRegression } from '../src/features/report/export.ts';

async function actualFinding(name) {
  const file = new URL('./scan-evidence.json', import.meta.url);
  const raw = JSON.parse(await readFile(file, 'utf8')).findings[name];
  return normalizeReport([{ name: 'finding.json', value: raw }]).confirmed[0];
}

test('actual confirmed checkout and history evidence generates standalone Playwright source', async () => {
  const checkout = await actualFinding('checkout');
  const history = await actualFinding('history');
  for (const item of [checkout, history]) {
    assert.ok(item);
    const output = exportRegression(item);
    assert.ok('source' in output, output.reason);
    assert.match(output.source, /import \{ test, expect \} from 'playwright\/test'/);
    assert.match(output.filename, /^outoforder-[a-z0-9-]+\.spec\.ts$/);
  }
});

test('actual bound search finding exports while unrelated confirmed timeout does not', async () => {
  const search = await actualFinding('search');
  const timeout = await actualFinding('unsupported');
  assert.ok(search && timeout);
  assert.ok('source' in exportRegression(search));
  assert.ok('reason' in exportRegression(timeout));
});

test('checkout export checks observed UI POSTs separately from backend idempotency', async () => {
  const output = exportRegression(await actualFinding('checkout'));
  assert.ok('source' in output, output.reason);
  assert.match(output.source, /expect\(submissions, 'UI must prevent a duplicate network POST'\)\.toHaveLength\(1\)/);
  assert.match(output.source, /test\("backend idempotency after /);
  assert.match(output.source, /page\.request\.post\(target \+ '\/api\/orders', options\)/);
  assert.match(output.source, /same idempotency key must return the first order/);
  assert.doesNotMatch(output.source, /return 2;/);
});

test('search export compares rendered products with the latest response after older delivery', async () => {
  const output = exportRegression(await actualFinding('search'));
  assert.ok('source' in output, output.reason);
  const source = output.source;
  assert.match(source, /const expectedProducts = \(await newest\.json\(\)\)\.products/);
  assert.match(source, /page\.locator\('#products li'\)\.evaluateAll/);
  assert.ok(source.indexOf("releaseOlder(); expect((await oldResponse)") < source.lastIndexOf("page.locator('#products li')"));
  assert.ok(source.lastIndexOf("page.locator('#products li')") < source.lastIndexOf("page.locator('#rendered-query')"));
});

test('suspected, unknown, missing oracle, unsupported failure and unrelated targets stay unavailable', async () => {
  const original = await actualFinding('history');
  assert.ok(original);
  for (const changed of [
    { ...original, classification: 'suspected' },
    { ...original, classification: 'unclassified' },
    { ...original, rules: [] },
    { ...original, perturbation: { ...original.perturbation, mode: 'malformed' } },
    { ...original, journey: { ...original.journey, pageUrl: 'https://example.com/orders' } },
    { ...original, journey: { ...original.journey, pageUrl: 'http://127.0.0.1:63913/orders?next=%60%24%7Bunsafe%7D' } },
    { ...original, journey: { ...original.journey, steps: [original.journey.steps[0], { ...original.journey.steps[1], selector: '#load-orders` ${unsafe}' }] } },
    { ...original, failingRequests: [] },
  ]) assert.ok('reason' in exportRegression(changed));
});

test('safe literal serialization preserves special characters', () => {
  const special = 'a`b${c}\u2028';
  const finding = {
    id: special, type: 'race-reorder', classification: 'confirmed',
    rules: ['input-output-binding:demo-shop-search-results'],
    journey: { pageUrl: 'http://127.0.0.1:5173/shop', steps: [
      { action: 'goto', url: 'http://127.0.0.1:5173/shop' },
      { action: 'input', selector: '#search', value: special },
      { action: 'input', selector: '#search', value: 'react' },
    ] },
    perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
    failingRequests: [
      { index: 0, method: 'GET', url: `http://127.0.0.1:5173/api/search?q=${encodeURIComponent(special)}`, stepIndex: 2, identityKey: 'older', occurrence: 0 },
      { index: 1, method: 'GET', url: 'http://127.0.0.1:5173/api/search?q=react', stepIndex: 2, identityKey: 'newer', occurrence: 0 },
    ],
  };
  const output = exportRegression(finding);
  assert.ok('source' in output, output.reason);
  assert.ok(output.source.includes('\\u2028'));
  assert.ok(output.source.includes('${c}'));
  assert.match(output.filename, /^outoforder-search-[a-z0-9-]+\.spec\.ts$/);
});

test('bound root-route search exports its recorded route', async () => {
  const original = await actualFinding('search');
  const pageUrl = new URL('/', original.journey.pageUrl).href;
  const changed = { ...original, journey: { ...original.journey, pageUrl,
    steps: [{ ...original.journey.steps[0], url: pageUrl }, ...original.journey.steps.slice(1)] } };
  const output = exportRegression(changed);
  assert.ok('source' in output, output.reason);
  assert.ok(output.source.includes('page.goto(target + "/");'));
});
