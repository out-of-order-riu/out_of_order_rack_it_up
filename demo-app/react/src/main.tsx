import { createRoot } from 'react-dom/client';
import type { Bootstrap } from './api';
import { Availability, Delivery, Estimate } from './experiments';
import { Checkout, History, Shop } from './shop';

const { fixed, products, checkout }: Bootstrap = JSON.parse(document.querySelector('#demo-bootstrap')!.textContent!);
document.documentElement.dataset.mode = fixed ? 'fixed' : 'buggy';

function Page() {
  switch (window.location.pathname) {
    case '/checkout':
      return <Checkout fixed={fixed} checkout={checkout!} />;
    case '/orders':
      return <History fixed={fixed} />;
    case '/estimate':
      return <Estimate fixed={fixed} />;
    case '/availability':
      return <Availability fixed={fixed} />;
    case '/delivery':
    case '/delivery-summary':
      return <Delivery fixed={fixed} />;
    default:
      return <Shop fixed={fixed} products={products} />;
  }
}

createRoot(document.querySelector('#root')!).render(<>
  <header><nav aria-label="Main">
    <a href="/shop">Paper &amp; Grain</a>
    <a href="/checkout">Checkout</a>
    <a href="/orders">Orders</a>
    <a href="/estimate">Estimate</a>
    <a href="/availability">Availability</a>
    <a href="/delivery">Delivery</a>
  </nav></header>
  <main><Page /></main>
</>);
