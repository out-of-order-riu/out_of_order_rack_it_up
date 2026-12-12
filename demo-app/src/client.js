const fixed = document.documentElement.dataset.mode === 'fixed';
const byId = (id) => document.getElementById(id);

async function readJson(path, options) {
  const signal = fixed ? AbortSignal.timeout(2000) : undefined;
  const response = await fetch(path, { ...options, ...(signal ? { signal } : {}) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const search = byId('search');
if (search) {
  const results = byId('results');
  const marker = byId('rendered-query');
  const products = byId('products');
  let sequence = 0;
  let pending = 0;

  search.addEventListener('input', async () => {
    const query = search.value;
    const requestId = ++sequence;
    pending += 1;
    results.setAttribute('aria-busy', 'true');
    try {
      const data = await readJson(`/api/search?q=${encodeURIComponent(query)}`);
      if (fixed && requestId !== sequence) return;

      marker.dataset.query = data.query;
      marker.textContent = data.query ? `Results for “${data.query}”` : 'All products';
      const rows = data.products.map(({ name, price }) => {
        const row = document.createElement('li');
        const amount = document.createElement('span');
        amount.textContent = `$${price}`;
        row.append(name, amount);
        return row;
      });
      products.replaceChildren(...rows);
      if (!rows.length) products.textContent = 'No matching products.';
    } catch {
      if (requestId !== sequence) return;
      delete marker.dataset.query;
      marker.textContent = 'Could not load products.';
      products.replaceChildren();
    } finally {
      pending -= 1;
      results.setAttribute('aria-busy', String(pending > 0));
    }
  });
}

const createOrder = byId('pay');
if (createOrder) {
  const count = byId('order-count');
  const error = byId('checkout-error');
  let orderCount = Number(count.textContent);
  createOrder.addEventListener('click', async () => {
    if (createOrder.disabled) return;
    if (fixed) createOrder.disabled = true;
    error.hidden = true;
    try {
      const result = await readJson('/api/orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': createOrder.dataset.key },
      });
      orderCount = Math.max(orderCount, result.count);
      count.textContent = String(orderCount);
      createOrder.disabled = true;
      error.hidden = true;
    } catch {
      if (orderCount > 0) return;
      error.hidden = false;
      createOrder.disabled = false;
    }
  });
}

const loadOrders = byId('load-orders');
if (loadOrders) {
  const retry = byId('retry-orders');
  const spinner = byId('spinner');
  const error = byId('history-error');
  const empty = byId('history-empty');
  const orders = byId('order-history');

  async function loadHistory() {
    loadOrders.disabled = true;
    spinner.hidden = false;
    error.hidden = true;
    empty.hidden = true;
    retry.hidden = true;
    orders.replaceChildren();

    try {
      const data = await readJson('/api/orders/history');
      orders.replaceChildren(...data.orders.map(({ id, item, total }) => {
        const order = document.createElement('li');
        order.textContent = `Order ${id} · ${item} · $${total}`;
        return order;
      }));
      empty.hidden = data.orders.length > 0;
    } catch {
      if (!fixed) return;
      error.hidden = false;
      retry.hidden = false;
    }

    spinner.hidden = true;
    loadOrders.disabled = false;
  }

  loadOrders.addEventListener('click', loadHistory);
  retry.addEventListener('click', loadHistory);
}
