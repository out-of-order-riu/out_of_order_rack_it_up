import { useEffect, useRef, useState } from 'react';
import { readJson, searchProducts, type CheckoutData, type Order, type Product } from './api';

export function Shop({ fixed, products }: { fixed: boolean; products: Product[] }) {
  const [result, setResult] = useState({ query: '', products });
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(0);
  const sequence = useRef(0);
  const controllers = useRef(new Set<AbortController>());
  useEffect(() => () => {
    sequence.current += 1;
    for (const controller of controllers.current) controller.abort();
    controllers.current.clear();
  }, []);

  async function search(query: string) {
    const requestId = ++sequence.current;
    setPending(count => count + 1);
    const controller = fixed ? new AbortController() : undefined;
    if (controller) controllers.current.add(controller);
    const deadline = controller && setTimeout(() => controller.abort(), 2000);
    try {
      const data = await searchProducts(query, controller?.signal);
      if (fixed && requestId !== sequence.current) return;
      setResult(data);
      setError(false);
    } catch {
      if (requestId === sequence.current) setError(true);
    } finally {
      clearTimeout(deadline);
      if (controller) controllers.current.delete(controller);
      setPending(count => count - 1);
    }
  }

  return <>
    <h1>Shop desk essentials</h1>
    <label htmlFor="search">Search products</label>
    <input id="search" type="search" autoComplete="off" aria-controls="results"
      onChange={event => void search(event.currentTarget.value)} />
    <section id="results" aria-live="polite" aria-busy={pending > 0}>
      <p id="rendered-query" data-query={error ? undefined : result.query}>
        {error ? 'Could not load products.' : result.query ? `Results for “${result.query}”` : 'All products'}
      </p>
      {!error && (result.products.length
        ? <ul id="products">{result.products.map(product =>
          <li key={product.name}>{product.name}<span>${product.price}</span></li>)}</ul>
        : <p>No matching products.</p>)}
    </section>
  </>;
}

export function Checkout({ fixed, checkout }: { fixed: boolean; checkout: CheckoutData }) {
  const [count, setCount] = useState(checkout.count);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const locked = useRef(checkout.count > 0);

  async function createOrder() {
    if (locked.current) return;
    if (fixed) {
      locked.current = true;
      setBusy(true);
    }
    setError(false);
    try {
      const result = await readJson<{ order: Order; count: number }>('/api/orders', {
        method: 'POST', headers: { 'Idempotency-Key': checkout.key },
        ...(fixed ? { signal: AbortSignal.timeout(2000) } : {}),
      });
      locked.current = true;
      setCount(current => Math.max(current, result.count));
      setError(false);
    } catch {
      if (fixed) locked.current = false;
      if (!locked.current) setError(true);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <h1>Checkout</h1>
    <p>{checkout.item.name} <strong>${checkout.item.price}.00</strong></p>
    <p>Orders on this page are mock records stored in memory.</p>
    <button id="pay" type="button" data-key={checkout.key} disabled={busy || count > 0}
      onClick={() => void createOrder()}>Create demo order</button>
    <p role="status">Demo orders: <output id="order-count">{count}</output></p>
    <p id="checkout-error" role="alert" hidden={!error}>Could not create the demo order. Try again.</p>
  </>;
}

export function History({ fixed }: { fixed: boolean }) {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  async function loadHistory() {
    setLoading(true);
    setError(false);
    setOrders(null);
    const controller = fixed ? new AbortController() : undefined;
    const deadline = controller && setTimeout(() => controller.abort(), 2000);
    try {
      const data = await readJson<{ orders: Order[] }>('/api/orders/history', { signal: controller?.signal });
      setOrders(data.orders);
    } catch {
      if (!fixed) return;
      setError(true);
    } finally {
      clearTimeout(deadline);
    }
    setLoading(false);
  }

  return <>
    <h1>Order history</h1>
    <button id="load-orders" type="button" disabled={loading} onClick={loadHistory}>Load orders</button>
    <p id="spinner" className="loading" role="status" hidden={!loading}>Loading…</p>
    <p id="history-error" role="alert" hidden={!error}>Could not load orders.</p>
    <button id="retry-orders" type="button" hidden={!error} onClick={loadHistory}>Retry</button>
    <p id="history-empty" hidden={orders?.length !== 0}>No orders yet.</p>
    <ul id="order-history" aria-live="polite">{orders?.map(({ id, item, total }) =>
      <li key={id}>Order {id} · {item} · ${total}</li>)}</ul>
  </>;
}
