import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Minimal stand-in for C's demo shop: delayed search, POST checkout, failing-prone history. */
const PAGE = (body: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><title>Demo</title></head><body>${body}</body></html>`;

const HOME = PAGE(`
  <h1>Shop</h1>
  <a href="/shop">Shop</a> <a href="/checkout">Checkout</a> <a href="/orders">Orders</a>
  <a href="https://example.com/out">External</a>
  <button id="logout">Logout</button>`);

const pages = (fixed: boolean): Record<string, string> => ({
  '/': HOME,
  '/shop': PAGE(`
  <a href="/">Home</a>
  <input id="search" type="text" placeholder="Search products">
  <ul id="results"></ul>
  <button id="theme-toggle" onclick="document.body.classList.toggle('dark')">Toggle dark mode</button>
  <script>
    let seq = 0;
    document.getElementById('search').addEventListener('input', async (e) => {
      const mine = ++seq;
      ${fixed ? 'try {' : ''}
      const r = await fetch('/api/search?q=' + encodeURIComponent(e.target.value));
      const d = await r.json();
      ${fixed ? 'if (mine !== seq) return;' : ''}
      document.getElementById('results').textContent = d.results.join(',');
      ${fixed ? '} catch { document.getElementById("results").textContent = "Search failed"; }' : ''}
    });
  </script>`),
  '/checkout': PAGE(`
  <a href="/">Home</a>
  <button id="pay-btn">Pay now</button><div id="status"></div>
  <script>
    const btn = document.getElementById('pay-btn');
    btn.addEventListener('click', async () => {
      ${fixed ? 'if (btn.disabled) return; btn.disabled = true; try {' : ''}
      await fetch('/api/orders', { method: 'POST' });
      document.getElementById('status').textContent = 'paid';
      ${fixed ? '} catch { document.getElementById("status").textContent = "Payment failed"; btn.disabled = false; }' : ''}
    });
  </script>`),
  '/orders': PAGE(`
  <a href="/">Home</a>
  <button id="load-orders">Load orders</button><div id="spinner" class="spinner" hidden>Loading...</div><div id="list"></div>
  <script>
    document.getElementById('load-orders').addEventListener('click', async () => {
      document.getElementById('spinner').hidden = false;
      ${fixed ? 'try {' : ''}
      const r = await fetch('/api/orders/history'${fixed ? ', { signal: AbortSignal.timeout(1000) }' : ''});
      ${fixed ? 'if (!r.ok) throw new Error("bad status");' : ''}
      document.getElementById('list').textContent = JSON.stringify(await r.json());
      document.getElementById('spinner').hidden = true;
      ${fixed ? '} catch { document.getElementById("spinner").hidden = true; document.getElementById("list").textContent = "Could not load orders. Retry"; }' : ''}
    });
  </script>`),
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface DemoServerOptions {
  fixed?: boolean;
  /** Controls natural /api/search latency ordering for testing broken, clean, and flaky baselines. */
  searchDelayMode?: 'short-slower' | 'short-faster' | 'flaky-out-of-order';
  /** Optionally include a POST form on /checkout for testing read-only form-submission blocking. */
  includeForm?: boolean;
}

export interface DemoServer {
  url: string;
  orders: number;
  readonly postOrdersCount: number;
  readonly resetCount: number;
  readonly searchCount: number;
  readonly formPostCount: number;
  close(): Promise<void>;
}

export async function startDemoServer(options: DemoServerOptions = {}): Promise<DemoServer> {
  const fixed = options.fixed ?? false;
  const searchDelayMode = options.searchDelayMode ?? 'short-slower';
  const html = pages(fixed);
  if (options.includeForm) {
    html['/checkout'] = (html['/checkout'] ?? '').replace(
      '</body>',
      '<form id="unsafe-form" method="POST" action="/api/form-submit"><button id="form-submit-btn" type="submit">Submit form</button></form></body>',
    );
  }
  const state = {
    orders: 0,
    postOrdersCount: 0,
    resetCount: 0,
    searchCount: 0,
    formPostCount: 0,
    searchPairIndex: 0,
  };
  const server: Server = createServer((req, res) => {
    void (async () => {
      const u = new URL(req.url ?? '/', 'http://x');
      const json = (o: unknown): void => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(o));
      };
      if (u.pathname === '/__reset' && req.method === 'POST') {
        state.orders = 0;
        state.resetCount += 1;
        res.statusCode = 204;
        res.end();
      } else if (u.pathname === '/api/form-submit' && req.method === 'POST') {
        state.formPostCount += 1;
        res.statusCode = 200;
        res.end('submitted');
      } else if (u.pathname === '/api/search') {
        state.searchCount += 1;
        const q = u.searchParams.get('q') ?? '';
        let delayMs: number;
        if (searchDelayMode === 'short-faster') {
          delayMs = Math.min(600, 100 + q.length * 60);
        } else if (searchDelayMode === 'flaky-out-of-order') {
          const invert = Math.floor((state.searchCount - 1) / 2) % 2 === 0;
          delayMs = invert
            ? Math.max(100, 800 - q.length * 100)
            : Math.min(600, 100 + q.length * 60);
        } else {
          delayMs = Math.max(100, 800 - q.length * 100);
        }
        await sleep(delayMs);
        json({ results: [`result-for-${q}`] });
      } else if (u.pathname === '/api/orders' && req.method === 'POST') {
        await sleep(300);
        state.orders += 1;
        state.postOrdersCount += 1;
        json({ ok: true });
      } else if (u.pathname === '/api/orders') {
        json({ orders: Array.from({ length: state.orders }, (_, i) => ({ id: i + 1, item: 'Blue Widget', total: 19 })) });
      } else if (u.pathname === '/api/orders/history') {
        await sleep(200);
        json({ orders: state.orders });
      } else {
        const page = (html as Record<string, string | undefined>)[u.pathname];
        if (page === undefined) {
          res.statusCode = 404;
          res.end('not found');
        } else {
          res.setHeader('content-type', 'text/html');
          res.end(page);
        }
      }
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    get orders() {
      return state.orders;
    },
    get postOrdersCount() {
      return state.postOrdersCount;
    },
    get resetCount() {
      return state.resetCount;
    },
    get searchCount() {
      return state.searchCount;
    },
    get formPostCount() {
      return state.formPostCount;
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => {
          r();
        });
      }),
  };
}
