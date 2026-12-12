import { describe, expect, it } from 'vitest';
import type { Journey, RequestEvent } from '../src/contracts.js';
import { buildDependencyGraph, isValidSchedule } from '../src/detect/dependencyGraph.js';
import {
  DEFAULT_RISK_SCORING_WEIGHTS,
  generateReorderSchedules,
  scoreInvertedPair,
} from '../src/detect/exploration.js';

const dashJourney: Journey = {
  id: 'j-dash',
  name: 'Dashboard search',
  pageUrl: 'http://bench.local/dashboard',
  template: 'rapid-reinput',
  priority: 100,
  steps: [
    { action: 'goto', url: 'http://bench.local/dashboard' },
    { action: 'input', selector: '#search', value: 'al', actionId: 'act-s', httpMethod: 'GET' },
    { action: 'input', selector: '#search', value: 'alpha', actionId: 'act-s', httpMethod: 'GET' },
  ],
};

const sixEvents: RequestEvent[] = [
  { index: 0, method: 'GET', url: 'http://bench.local/api/ads', sentAt: 50, deliveredAt: 420, completed: true, stepIndex: 0 },
  { index: 1, method: 'GET', url: 'http://bench.local/api/weather', sentAt: 60, deliveredAt: 430, completed: true, stepIndex: 0 },
  { index: 2, method: 'GET', url: 'http://bench.local/api/news', sentAt: 70, deliveredAt: 440, completed: true, stepIndex: 0 },
  { index: 3, method: 'GET', url: 'http://bench.local/api/flags', sentAt: 80, deliveredAt: 450, completed: true, stepIndex: 0 },
  { index: 4, method: 'GET', url: 'http://bench.local/api/search?q=al', sentAt: 100, deliveredAt: 320, completed: true, stepIndex: 1 },
  { index: 5, method: 'GET', url: 'http://bench.local/api/search?q=alpha', sentAt: 120, deliveredAt: 360, completed: true, stepIndex: 2 },
];

describe('Phase 3: Risk-guided, pairwise, and random schedule exploration', () => {
  it('scores same-endpoint differing-params + shared interaction higher than unrelated background GETs', () => {
    const ev0 = sixEvents[0];
    const ev1 = sixEvents[1];
    const ev4 = sixEvents[4];
    const ev5 = sixEvents[5];
    expect(ev0 && ev1 && ev4 && ev5).toBeTruthy();
    if (!ev0 || !ev1 || !ev4 || !ev5) return;

    const bgScore = scoreInvertedPair(ev0, ev1, dashJourney, DEFAULT_RISK_SCORING_WEIGHTS);
    const raceScore = scoreInvertedPair(ev4, ev5, dashJourney, DEFAULT_RISK_SCORING_WEIGHTS);

    expect(raceScore.score).toBeGreaterThan(bgScore.score);
    expect(raceScore.signals['sameEndpointDifferentParams']).toBe(
      DEFAULT_RISK_SCORING_WEIGHTS.sameEndpointDifferentParams,
    );
    expect(raceScore.signals['sharedInitiatingInteraction']).toBe(
      DEFAULT_RISK_SCORING_WEIGHTS.sharedInitiatingInteraction,
    );
  });

  it('risk-guided strategy prioritizes inverting pair (4,5) first under tight budget (maxReorder=3)', () => {
    const graph = buildDependencyGraph(sixEvents);

    const riskTop = generateReorderSchedules(dashJourney, graph, {
      strategy: 'risk-guided',
      maxReorderPerturbations: 3,
      randomSeed: 1337,
    });
    const pairwiseTop = generateReorderSchedules(dashJourney, graph, {
      strategy: 'pairwise',
      maxReorderPerturbations: 3,
      randomSeed: 1337,
    });
    const randomTop = generateReorderSchedules(dashJourney, graph, {
      strategy: 'random',
      maxReorderPerturbations: 3,
      randomSeed: 1337,
    });

    expect(riskTop).toHaveLength(3);
    expect(pairwiseTop).toHaveLength(3);
    expect(randomTop).toHaveLength(3);

    for (const s of [...riskTop, ...pairwiseTop, ...randomTop]) {
      expect(isValidSchedule(s.deliveryOrder, graph)).toBe(true);
    }

    // Risk-guided puts pair (4, 5) inversion at rank #1!
    const firstRisk = riskTop[0];
    expect(firstRisk?.deliveryOrder.indexOf(5)).toBeLessThan(
      firstRisk?.deliveryOrder.indexOf(4) ?? -1,
    );
  });

  it('is strictly deterministic for identical seeds', () => {
    const graph = buildDependencyGraph(sixEvents);
    const runA = generateReorderSchedules(dashJourney, graph, {
      strategy: 'risk-guided',
      maxReorderPerturbations: 6,
      randomSeed: 42,
    });
    const runB = generateReorderSchedules(dashJourney, graph, {
      strategy: 'risk-guided',
      maxReorderPerturbations: 6,
      randomSeed: 42,
    });
    expect(runA.map((x) => x.deliveryOrder)).toEqual(runB.map((x) => x.deliveryOrder));
  });
});
