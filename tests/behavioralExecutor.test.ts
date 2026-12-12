import { describe, expect, it } from 'vitest';
import type { Journey } from '../src/contracts.js';
import { createBehavioralExecutor } from '../src/mocks/behavioralExecutor.js';

const searchJourney: Journey = {
  id: 'j-search',
  name: 'Search race',
  pageUrl: 'http://localhost:3000/shop',
  template: 'rapid-reinput',
  priority: 100,
  steps: [
    { action: 'goto', url: 'http://localhost:3000/shop' },
    { action: 'input', selector: '#search', value: 're', httpMethod: 'GET' },
    { action: 'input', selector: '#search', value: 'react', delayMs: 40, httpMethod: 'GET' },
  ],
};

const checkoutJourney: Journey = {
  id: 'j-pay',
  name: 'Repeat pay',
  pageUrl: 'http://localhost:3000/checkout',
  template: 'repeat-click',
  priority: 95,
  steps: [
    { action: 'goto', url: 'http://localhost:3000/checkout' },
    { action: 'click', selector: '#pay-btn', httpMethod: 'POST' },
  ],
};

const ordersJourney: Journey = {
  id: 'j-orders',
  name: 'Orders fail',
  pageUrl: 'http://localhost:3000/orders',
  template: 'failure',
  priority: 70,
  steps: [
    { action: 'goto', url: 'http://localhost:3000/orders' },
    { action: 'click', selector: '#load-orders', httpMethod: 'GET' },
  ],
};

describe('Behavioral mock executor', () => {
  it('simulates racy search in buggy mode and fixes it in fixed mode', async () => {
    const buggy = createBehavioralExecutor({ mode: 'buggy', injectNoise: false });
    const fixed = createBehavioralExecutor({ mode: 'fixed', injectNoise: false });

    const base = await buggy(searchJourney, { kind: 'none' });
    const swappedBuggy = await buggy(searchJourney, { kind: 'reorder', deliveryOrder: [1, 0] });
    const swappedFixed = await fixed(searchJourney, { kind: 'reorder', deliveryOrder: [1, 0] });

    expect(base.visibleText).toContain('results for "react"');
    expect(swappedBuggy.visibleText).toContain('results for "re"');
    expect(swappedFixed.visibleText).toContain('results for "react"');
  });

  it('simulates double-submit in buggy mode and idempotency in fixed mode', async () => {
    const buggy = createBehavioralExecutor({ mode: 'buggy', injectNoise: false });
    const fixed = createBehavioralExecutor({ mode: 'fixed', injectNoise: false });

    const base = await buggy(checkoutJourney, { kind: 'none' });
    const dupBuggy = await buggy(checkoutJourney, { kind: 'duplicate', stepIndex: 1, delayMs: 30 });
    const dupFixed = await fixed(checkoutJourney, { kind: 'duplicate', stepIndex: 1, delayMs: 30 });

    expect(base.apiState['orderCount']).toBe(1);
    expect(dupBuggy.apiState['orderCount']).toBe(2);
    expect(dupFixed.apiState['orderCount']).toBe(1);
  });

  it('simulates endless spinner on /api/orders 500 in buggy mode and recovery in fixed mode', async () => {
    const buggy = createBehavioralExecutor({ mode: 'buggy', injectNoise: false });
    const fixed = createBehavioralExecutor({ mode: 'fixed', injectNoise: false });

    const failBuggy = await buggy(ordersJourney, { kind: 'fail', requestIndex: 0, mode: '500' });
    const failFixed = await fixed(ordersJourney, { kind: 'fail', requestIndex: 0, mode: '500' });

    expect(failBuggy.domHtml).toContain('aria-busy="true"');
    expect(failBuggy.domHtml).toContain('class="spinner"');
    expect(failBuggy.consoleErrors.length).toBeGreaterThan(0);

    expect(failFixed.domHtml).toContain('aria-busy="false"');
    expect(failFixed.domHtml).not.toContain('class="spinner"');
    expect(failFixed.consoleErrors).toHaveLength(0);
  });

  it('injects dynamic baseline noise across runs when injectNoise is enabled', async () => {
    const exec = createBehavioralExecutor({ mode: 'fixed', injectNoise: true });
    const run1 = await exec(searchJourney, { kind: 'none' });
    const run2 = await exec(searchJourney, { kind: 'none' });

    expect(run1.visibleText).not.toBe(run2.visibleText);
    expect(run1.domHtml).not.toBe(run2.domHtml);
    expect(run1.apiState['meta']).not.toEqual(run2.apiState['meta']);
  });
});
