import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startDemo } from '../src/server.mjs';

async function openCheckout(origin) {
  const page = await fetch(`${origin}/checkout`);
  assert.equal(page.status, 200);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const key = (await page.text()).match(/data-key="([^"]+)"/)[1];
  return { cookie, 'Idempotency-Key': key };
}

for (const fixed of [false, true]) {
  const mode = fixed ? 'fixed' : 'buggy';

  test(`${mode}: checkout API handles repeated submissions and isolates sessions across reset`, async (t) => {
    const { origin, close } = await startDemo({ port: 0, fixed, enableReset: true });
    t.after(close);
    const first = await openCheckout(origin);
    const second = await openCheckout(origin);
    const submit = (headers) => fetch(`${origin}/api/orders`, { method: 'POST', headers });
    const read = async (headers, suffix = '') => {
      const response = await fetch(`${origin}/api/orders${suffix}`, { headers });
      assert.equal(response.status, 200);
      return response.json();
    };

    const wrongKey = await submit({ ...first, 'Idempotency-Key': second['Idempotency-Key'] });
    assert.equal(wrongKey.status, 409);
    assert.deepEqual(await read(first), { orders: [] });

    const responses = await Promise.all([submit(first), submit(first)]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), fixed ? [200, 201] : [201, 201]);
    const results = await Promise.all(responses.map((response) => response.json()));
    results.sort((a, b) => a.count - b.count);
    assert.deepEqual(results.map(({ count }) => count), fixed ? [1, 1] : [1, 2]);
    const { orders } = await read(first);
    if (fixed) {
      assert.deepEqual(results[0], results[1]);
      assert.deepEqual(orders, [results[0].order]);
    } else {
      assert.deepEqual(orders.map(({ id }) => id), [1, 2]);
      assert.deepEqual(orders, results.map(({ order }) => order));
    }
    assert.deepEqual(await read(first, '/history'), { orders });
    assert.deepEqual(await read(second), { orders: [] });
    assert.deepEqual(await read(), { orders: [] });

    assert.equal((await fetch(`${origin}/__reset`, { method: 'POST' })).status, 204);
    assert.deepEqual(await read(first), { orders: [] });
    assert.equal((await submit(first)).status, 409);
    const fresh = await openCheckout(origin);
    assert.deepEqual(await read(fresh), { orders: [] });
    assert.equal((await submit(fresh)).status, 201);
  });

  test(`${mode}: health, verification token, and opt-in reset`, async (t) => {
    const token = '0123456789abcdef0123456789abcdef';
    const configured = await startDemo({ port: 0, fixed, token });
    t.after(configured.close);
    const unconfigured = await startDemo({ port: 0, fixed });
    t.after(unconfigured.close);

    const health = await fetch(`${configured.origin}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ready', mode });
    const verification = await fetch(`${configured.origin}/.well-known/outoforder.txt`);
    assert.equal(verification.status, 200);
    assert.match(verification.headers.get('content-type'), /^text\/plain/);
    assert.equal((await verification.text()).trim(), token);
    assert.equal((await fetch(`${unconfigured.origin}/.well-known/outoforder.txt`)).status, 404);
    assert.equal((await fetch(`${configured.origin}/__reset`, { method: 'POST' })).status, 404);
    await assert.rejects(startDemo({ port: 0, fixed, token: 'invalid' }), /hexadecimal token/);
  });
}

test('accepts the localhost spelling of the loopback origin and rejects foreign origins', async (t) => {
  const { origin, close } = await startDemo({ port: 0 });
  t.after(close);
  const port = new URL(origin).port;
  const local = `http://localhost:${port}`;
  const page = await fetch(`${origin}/checkout`);
  const headers = { cookie: page.headers.get('set-cookie').split(';')[0], 'Idempotency-Key': (await page.text()).match(/data-key="([^"]+)"/)[1] };
  const manifest = await (await fetch(`${local}/__outoforder/manifest`)).json();
  assert.equal(manifest.origin, local);
  assert.equal((await fetch(`${origin}/api/orders`, { method: 'POST', headers: { ...headers, origin: local } })).status, 201);
  assert.equal((await fetch(`${origin}/api/orders`, { method: 'POST', headers: { ...headers, origin: 'http://evil.example' } })).status, 403);
});
