import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { searchProducts } from './api';

export function Estimate({ fixed }: { fixed: boolean }) {
  const [subtotal, setSubtotal] = useState(0);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState(false);

  async function addProduct(query: string) {
    setPending(count => count + 1);
    setError(false);
    try {
      const { products: [product] } = await searchProducts(query, fixed ? AbortSignal.timeout(2000) : undefined);
      if (!product) throw new Error('Missing product');
      // Both handlers can capture the same subtotal before either request returns.
      if (fixed) setSubtotal(current => current + product.price);
      else setSubtotal(subtotal + product.price);
    } catch {
      setError(true);
    } finally {
      setPending(count => count - 1);
    }
  }

  return <>
    <h1>Desk supplies estimate</h1>
    <button id="add-tray" type="button" onClick={() => void addProduct('re')}>Add desk tray to estimate</button>{' '}
    <button id="add-notebook" type="button" onClick={() => void addProduct('react')}>Add notebook to estimate</button>
    <p role="status" aria-busy={pending > 0}>Subtotal: <output id="subtotal">${subtotal}</output></p>
    {error && <p role="alert">Could not add an item to the estimate.</p>}
  </>;
}

export function Availability({ fixed }: { fixed: boolean }) {
  const [watching, setWatching] = useState(false);
  const [snapshot, setSnapshot] = useState('No availability snapshot.');

  useEffect(() => {
    if (!watching) return;
    const controller = new AbortController();
    void searchProducts('re', controller.signal).then(({ products }) => {
      if (!controller.signal.aborted) setSnapshot(`Available: ${products[0]?.name ?? 'No matching items'}`);
    }).catch(() => {
      if (!controller.signal.aborted) setSnapshot('Could not check availability.');
    });
    if (fixed) return () => controller.abort();
  }, [fixed, watching]);

  return <>
    <h1>Product availability</h1>
    <button id="start-availability" type="button" disabled={watching}
      onClick={() => setWatching(true)}>Start availability check</button>{' '}
    <button id="stop-availability" type="button" disabled={!watching}
      onClick={() => setWatching(false)}>Stop availability check</button>
    <p id="availability-state">{watching ? 'Availability check enabled.' : 'Availability check paused.'}</p>
    <p id="availability-snapshot" role="status">{snapshot}</p>
  </>;
}

export function Delivery({ fixed }: { fixed: boolean }) {
  const [path, setPath] = useState(window.location.pathname);
  const [notice, setNotice] = useState('');
  const view = useRef(0);

  function changeView() {
    view.current += 1;
    setNotice('');
    setPath(window.location.pathname);
  }

  useEffect(() => {
    window.addEventListener('popstate', changeView);
    return () => window.removeEventListener('popstate', changeView);
  }, []);

  function navigate(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    window.history.pushState(null, '', event.currentTarget.href);
    changeView();
  }

  async function loadDetails() {
    const startedOn = view.current;
    setNotice('Loading delivery details…');
    try {
      const { products } = await searchProducts('re', fixed ? AbortSignal.timeout(2000) : undefined);
      if (!fixed || startedOn === view.current) {
        setNotice(`Delivery details for ${products[0]?.name ?? 'the selected item'}`);
      }
    } catch {
      if (!fixed || startedOn === view.current) setNotice('Could not load delivery details.');
    }
  }

  const summary = path === '/delivery-summary';
  return <>
    <h1>{summary ? 'Delivery summary' : 'Delivery options'}</h1>
    {summary
      ? <p>Your delivery selection is ready to review.</p>
      : <button id="load-delivery" type="button" onClick={loadDetails}>Load delivery details</button>}
    <p><a href={summary ? '/delivery' : '/delivery-summary'} onClick={navigate}>
      {summary ? 'Back to delivery options' : 'Review delivery summary'}
    </a></p>
    <p id="delivery-notice" role="status">{notice}</p>
  </>;
}
