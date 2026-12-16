import { createServer } from 'node:http';
import { test, expect } from './index.js';

const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.end(req.url);
});
const op = (q: string) => ({ id: q, method: 'GET' as const, path: '/search', query: { q } });
test.use({
  baseURL: async ({}, use) => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('No listener');
    await use('http://127.0.0.1:' + address.port);
    server.close();
  },
  // Manifest order is deliberately different from the declared pair.
  oooCase: { operations: [op('b'), op('a')], pair: { earlier: 'a', later: 'b' } },
});

test('only declared requests participate', async ({ page, ooo }) => {
  await page.goto('/');
  await expect(ooo.pending('undeclared')).rejects.toThrow('Unknown operation');
  const order: string[] = [];
  page.on('requestfinished', r => order.push(new URL(r.url()).search));
  const fetchQuery = (q: string) => page.evaluate(async key =>
    (await fetch('/search?q=' + key)).text(), q);
  const a = fetchQuery('a');
  await ooo.pending('a');
  expect(await fetchQuery('other')).toBe('/search?q=other');
  const b = fetchQuery('b');
  await ooo.pending('b');
  await ooo.settled();
  await test.step('ooo:assert:contents', async () => {
    expect(await Promise.all([a, b])).toEqual(['/search?q=a', '/search?q=b']);
    if (['forward', 'reverse'].includes(process.env.OUTOFORDER_SCHEDULE ?? '')) {
      expect(order.filter(q => q === '?q=a' || q === '?q=b')).toEqual(
        process.env.OUTOFORDER_SCHEDULE === 'reverse' ? ['?q=b', '?q=a'] : ['?q=a', '?q=b']);
    } else {
      await fetchQuery('other');
      expect(await page.evaluate(() => performance.getEntriesByType('resource')
        .filter(e => e.name.endsWith('?q=other')).map(e => (e as PerformanceResourceTiming).transferSize)
        .at(-1))).toBe(0);
    }
  });
});


