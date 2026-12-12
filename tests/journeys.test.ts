import { describe, expect, it } from 'vitest';
import type { ExploredAction } from '../src/contracts.js';
import { generateJourneys } from '../src/detect/journeys.js';

it('excludes failed probes while keeping adjacent legacy actions eligible', () => {
  const [legacy] = sampleActions;
  if (!legacy) throw new Error('Missing discovery fixture');
  const failed: ExploredAction = { ...legacy, id: 'failed', probeStatus: 'failed' };
  const invalid: ExploredAction = { ...legacy, id: 'invalid', selector: '' };
  const journeys = generateJourneys([failed, invalid, legacy]);
  expect(journeys).toEqual(generateJourneys([legacy]));
  expect(journeys.length).toBeGreaterThan(0);
});

const sampleActions: ExploredAction[] = [
  {
    id: 'act-search',
    pageUrl: 'http://localhost:3000/shop',
    selector: '#search',
    label: 'Search products',
    kind: 'input',
    async: true,
    overlapping: true,
    httpMethod: 'GET',
    sampleValues: ['re', 'react'],
  },
  {
    id: 'act-filter',
    pageUrl: 'http://localhost:3000/shop',
    selector: '#filter-in-stock',
    label: 'Filter in stock',
    kind: 'click',
    async: true,
    overlapping: true,
    httpMethod: 'GET',
  },
  {
    id: 'act-theme',
    pageUrl: 'http://localhost:3000/shop',
    selector: '#theme',
    label: 'Toggle theme',
    kind: 'click',
    async: false,
  },
  {
    id: 'act-pay',
    pageUrl: 'http://localhost:3000/checkout',
    selector: '#pay-btn',
    label: 'Pay now',
    kind: 'submit',
    async: true,
    overlapping: true,
    httpMethod: 'POST',
  },
  {
    id: 'act-orders',
    pageUrl: 'http://localhost:3000/orders',
    selector: '#load-orders',
    label: 'Load orders',
    kind: 'click',
    async: true,
    overlapping: false,
    httpMethod: 'GET',
  },
  {
    id: 'act-home-link',
    pageUrl: 'http://localhost:3000/orders',
    selector: "a[href='/home']",
    label: 'Home',
    kind: 'link',
    async: false,
    targetUrl: 'http://localhost:3000/home',
  },
];

describe('generateJourneys', () => {
  it('generates all 5 required journey templates with 2 to 4 steps', () => {
    const journeys = generateJourneys(sampleActions);
    const templates = new Set(journeys.map((j) => j.template));

    expect(templates).toContain('rapid-reinput');
    expect(templates).toContain('repeat-click');
    expect(templates).toContain('parallel-actions');
    expect(templates).toContain('click-then-navigate');
    expect(templates).toContain('failure');

    for (const j of journeys) {
      expect(j.steps.length).toBeGreaterThanOrEqual(2);
      expect(j.steps.length).toBeLessThanOrEqual(4);
      expect(j.steps[0]?.action).toBe('goto');
    }
  });

  it('ignores non-async actions as primary triggers', () => {
    const journeys = generateJourneys(sampleActions);
    const themeMentions = journeys.filter((j) =>
      j.steps.some((s) => s.actionId === 'act-theme'),
    );
    expect(themeMentions).toHaveLength(0);
  });

  it('prioritizes overlapping actions over non-overlapping ones', () => {
    const actions: ExploredAction[] = [
      {
        id: 'act-slow',
        pageUrl: 'http://localhost:3000/p',
        selector: '#slow',
        label: 'Slow non-overlap',
        kind: 'input',
        async: true,
        overlapping: false,
      },
      {
        id: 'act-fast',
        pageUrl: 'http://localhost:3000/p',
        selector: '#fast',
        label: 'Fast overlap',
        kind: 'input',
        async: true,
        overlapping: true,
      },
    ];

    const journeys = generateJourneys(actions);
    const rapidJourneys = journeys.filter((j) => j.template === 'rapid-reinput');
    expect(rapidJourneys[0]?.id).toContain('act-fast');
    expect((rapidJourneys[0]?.priority ?? 0)).toBeGreaterThan(rapidJourneys[1]?.priority ?? 0);
  });

  it('enforces max journeys per page cap (default 10)', () => {
    const manyActions: ExploredAction[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `act-${idx}`,
      pageUrl: 'http://localhost:3000/busy',
      selector: `#btn-${idx}`,
      label: `Action ${idx}`,
      kind: 'click',
      async: true,
      overlapping: idx % 2 === 0,
      httpMethod: idx % 3 === 0 ? 'POST' : 'GET',
    }));

    const defaultCapped = generateJourneys(manyActions);
    expect(defaultCapped.length).toBe(10);

    const customCapped = generateJourneys(manyActions, { maxPerPage: 4 });
    expect(customCapped.length).toBe(4);
  });

  it('returns empty array when no async actions exist', () => {
    const syncOnly: ExploredAction[] = [
      {
        id: 'sync-1',
        pageUrl: 'http://localhost:3000/',
        selector: '#toggle',
        label: 'Toggle',
        kind: 'click',
        async: false,
      },
    ];
    expect(generateJourneys(syncOnly)).toEqual([]);
  });
});
