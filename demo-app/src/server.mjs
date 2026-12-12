import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const products = [
  { name: 'Redwood Desk Tray', price: 19 },
  { name: 'Reed Pen Cup', price: 14 },
  { name: 'React Notebook', price: 12 },
];
const cartItem = products[0];
const shop = `
  <h1>Shop desk essentials</h1>
  <label for="search">Search products</label>
  <input id="search" type="search" autocomplete="off" aria-controls="results">
  <section id="results" aria-live="polite" aria-busy="false">
    <p id="rendered-query" data-query="">All products</p>
    <ul id="products">${products.map(({ name, price }) => `<li>${name} <span>$${price}</span></li>`).join('')}</ul>
  </section>`;
const history = `
  <h1>Order history</h1>
  <button id="load-orders" type="button">Load orders</button>
  <p id="spinner" role="status" hidden>Loading…</p>
  <p id="history-error" role="alert" hidden>Could not load orders.</p>
  <button id="retry-orders" type="button" hidden>Retry</button>
  <p id="history-empty" hidden>No orders yet.</p>
  <ul id="order-history" aria-live="polite"></ul>`;

function checkout({ key, orders }) {
  return `
    <h1>Checkout</h1>
    <p>${cartItem.name} <strong>$${cartItem.price}.00</strong></p>
    <p>Orders on this page are mock records stored in memory.</p>
    <button id="pay" type="button" data-key="${key}" ${orders.length ? 'disabled' : ''}>Create demo order</button>
    <p role="status">Demo orders: <output id="order-count">${orders.length}</output></p>
    <p id="checkout-error" role="alert" hidden>Could not create the demo order. Try again.</p>`;
}

function page(content, fixed) {
  return `<!doctype html>
<html lang="en" data-mode="${fixed ? 'fixed' : 'buggy'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Paper &amp; Grain Shop</title>
  <link rel="stylesheet" href="/shop.css">
  <script type="module" src="/shop.js"></script>
</head>
<body>
  <header><nav aria-label="Main">
    <a href="/shop">Paper &amp; Grain</a>
    <a href="/checkout">Checkout</a>
    <a href="/orders">Orders</a>
  </nav></header>
  <main>${content}</main>
</body>
</html>`;
}

function send(response, status, body = '', type = 'text/plain; charset=utf-8') {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  response.end(body);
}

function json(response, status, data) {
  send(response, status, JSON.stringify(data), 'application/json; charset=utf-8');
}

export async function startDemo({
  port = 5173, fixed = false, token = '', enableReset = false, searchDelay = '', frontend,
} = {}) {
  if (token && !/^[a-f\d]{32}$/i.test(token)) {
    throw new Error('OUTOFORDER_TOKEN must be a 32-character hexadecimal token');
  }
  if (searchDelay && searchDelay !== 'short-slower') {
    throw new Error('SEARCH_DELAY must be empty or short-slower');
  }

  const sessions = new Map();
  const maxSessions = 1000;
  const allowedOrigins = new Set();
  const script = await readFile(new URL('./client.js', import.meta.url));
  const styles = await readFile(new URL('./shop.css', import.meta.url));

  async function handle(request, response) {
    const { method } = request;
    const url = new URL(request.url, origin);
    const path = url.pathname;
    const cookie = /(?:^|;\s*)shop_session=([a-f\d-]+)(?:;|$)/.exec(request.headers.cookie ?? '')?.[1];
    const session = sessions.get(cookie);

    if (method === 'POST' && request.headers.origin && !allowedOrigins.has(request.headers.origin)) {
      return send(response, 403);
    }
    // Echo the loopback spelling the client used so localhost and 127.0.0.1 both work.
    const requestOrigin = allowedOrigins.has(`http://${request.headers.host}`) ? `http://${request.headers.host}` : origin;

    if (method === 'POST' && path === '/__reset' && enableReset) {
      sessions.clear();
      return send(response, 204);
    }

    if (method === 'POST' && path === '/api/orders') {
      if (!session || request.headers['idempotency-key'] !== session.key) {
        return json(response, 409, { error: 'Open checkout to start an order.' });
      }
      const [existingOrder] = session.orders;
      if (fixed && existingOrder) {
        return json(response, 200, { order: existingOrder, count: session.orders.length });
      }
      const order = { id: session.orders.length + 1, item: cartItem.name, total: cartItem.price };
      const count = session.orders.push(order);
      // Keep the response pending long enough to demonstrate two rapid clicks.
      await delay(500);
      return json(response, 201, { order, count });
    }

    if (method !== 'GET') return send(response, 404);

    if (frontend?.routes.has(path) || path === '/checkout') {
      let checkoutSession = session;
      if (path === '/checkout' && !checkoutSession) {
        const id = randomUUID();
        checkoutSession = { key: randomUUID(), orders: [] };
        sessions.set(id, checkoutSession);
        // Bound memory: drop the oldest sessions beyond the cap.
        while (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value);
        response.setHeader('Set-Cookie', `shop_session=${id}; Path=/; HttpOnly; SameSite=Strict`);
      }
      const html = frontend
        ? await frontend.render(path, {
          fixed,
          products,
          checkout: path === '/checkout' ? {
            key: checkoutSession.key, count: checkoutSession.orders.length, item: cartItem,
          } : null,
        })
        : page(checkout(checkoutSession), fixed);
      return send(response, 200, html, 'text/html; charset=utf-8');
    }

    switch (path) {
      case '/':
      case '/shop':
        return send(response, 200, page(shop, fixed), 'text/html; charset=utf-8');
      case '/orders':
        return send(response, 200, page(history, fixed), 'text/html; charset=utf-8');
      case '/healthz':
        return json(response, 200, { status: 'ready', mode: fixed ? 'fixed' : 'buggy' });
      case '/__outoforder/manifest':
        return json(response, 200, { application: 'paper-and-grain', version: 1, origin: requestOrigin,
          mode: fixed ? 'fixed' : 'buggy', resetEnabled: enableReset === true });
      case '/.well-known/outoforder.txt':
        return token ? send(response, 200, `${token}\n`) : send(response, 404);
      case '/shop.js':
        return send(response, 200, script, 'text/javascript; charset=utf-8');
      case '/shop.css':
        return send(response, 200, styles, 'text/css; charset=utf-8');
      case '/api/search': {
        const query = url.searchParams.get('q') ?? '';
        const search = query.trim().toLowerCase();
        await delay(searchDelay === 'short-slower' && search === 're' ? 1600 : 80 + 25 * Math.min(search.length, 8));
        return json(response, 200, { query, products: products.filter(({ name }) => name.toLowerCase().includes(search)) });
      }
      case '/api/orders':
      case '/api/orders/history':
        return json(response, 200, { orders: session?.orders ?? [] });
      default:
        if (frontend) return frontend.serveAsset(request, response, path);
        return send(response, 404);
    }
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      console.error(error);
      send(response, 500);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const boundPort = server.address().port;
  const origin = `http://127.0.0.1:${boundPort}`;
  allowedOrigins.add(origin).add(`http://localhost:${boundPort}`);
  return {
    origin,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

function parsePort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer from 0 to 65535');
  return port;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { FIXED, PORT, OUTOFORDER_TOKEN, DEMO_RESET, SEARCH_DELAY } = process.env;
  const demo = await startDemo({
    port: PORT === undefined ? 5173 : parsePort(PORT),
    fixed: FIXED === '1',
    token: OUTOFORDER_TOKEN,
    enableReset: DEMO_RESET === '1',
    searchDelay: SEARCH_DELAY,
  });
  console.log(`Paper & Grain listening at ${demo.origin} (${FIXED === '1' ? 'fixed' : 'buggy'})`);
}
