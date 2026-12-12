import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ExploreResult, InputOutputBinding, Journey } from '../src/contracts.js';
import { createBehavioralExecutor } from '../src/mocks/behavioralExecutor.js';
import { registerExecutorConformanceSuite } from '../src/testing/executorConformance.js';

const explore = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '..', 'samples', 'explore.json'), 'utf8'),
) as ExploreResult;

const reorderJourney: Journey = {
  id: 'conformance-reorder-search',
  name: 'Conformance reorder search',
  pageUrl: 'http://localhost:3000/shop',
  template: 'rapid-reinput',
  priority: 100,
  steps: [
    { action: 'goto', url: 'http://localhost:3000/shop' },
    { action: 'input', selector: '#search', value: 're', actionId: 'act-search-input', httpMethod: 'GET' },
    { action: 'input', selector: '#search', value: 'react', delayMs: 40, actionId: 'act-search-input', httpMethod: 'GET' },
  ],
};

const singleRequestJourney: Journey = {
  id: 'conformance-single-orders',
  name: 'Conformance single orders',
  pageUrl: 'http://localhost:3000/orders',
  template: 'failure',
  priority: 70,
  steps: [
    { action: 'goto', url: 'http://localhost:3000/orders' },
    { action: 'click', selector: '#load-orders', actionId: 'act-load-orders', httpMethod: 'GET' },
  ],
};

const mutationJourney: Journey = {
  id: 'conformance-mutation-pay',
  name: 'Conformance mutation pay',
  pageUrl: 'http://localhost:3000/checkout',
  template: 'repeat-click',
  priority: 95,
  steps: [
    { action: 'goto', url: 'http://localhost:3000/checkout' },
    {
      action: 'click',
      selector: '#pay-btn',
      actionId: 'act-pay-submit',
      httpMethod: 'POST',
      mutationSemantics: 'idempotent',
    },
  ],
};

const searchBinding: InputOutputBinding = {
  id: 'conformance-search-binding',
  description: 'Maps #search query to apiState.query',
  appliesTo: (j) => j.steps.some((s) => s.selector === '#search'),
  extractRenderedValue: (run) =>
    typeof run.apiState['query'] === 'string' ? run.apiState['query'] : undefined,
};

registerExecutorConformanceSuite('BehavioralMockExecutor', {
  executorKind: 'behavioral-mock',
  createExecutor: () =>
    createBehavioralExecutor({
      mode: 'buggy',
      injectNoise: true,
      isolationStatus: 'isolated',
    }),
  createNegativeControlExecutor: () =>
    createBehavioralExecutor({
      mode: 'fixed',
      injectNoise: true,
      isolationStatus: 'isolated',
    }),
  explore,
  reorderJourney,
  singleRequestJourney,
  mutationJourney,
  expectedPositiveFindingType: 'race-reorder',
  inputOutputBindings: [searchBinding],
  supportsCancellation: true,
  verifyScreenshotFiles: false,
});
