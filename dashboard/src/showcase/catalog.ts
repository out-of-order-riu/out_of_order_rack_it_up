/// <reference types="vite/client" />
import { openReport } from '../features/report/report';
import search from './samples/search.json';
import checkout from './samples/checkout.json';
import spinner from './samples/spinner.json';
import results from './samples/results.json';

import searchbaseline from '../../../docs/sample-report/journey-rapid-reinput-act-1-search-baseline-1.png?inline';
import searchfailing from '../../../docs/sample-report/journey-rapid-reinput-act-1-search-reorder-1-0-7.png?inline';
import spinnerbaseline from '../../../docs/sample-report/journey-failure-act-1-search-baseline-8.png?inline';
import spinnerfailing from '../../../docs/sample-report/journey-failure-act-1-search-fail-0-timeout-16.png?inline';
import checkoutbaseline from '../../../dashboard/offline-demo/screenshots/journey-repeat-click-act-4-create-demo-order-baseline-1.png?inline';
import checkoutfailing from '../../../dashboard/offline-demo/screenshots/journey-repeat-click-act-4-create-demo-order-dup-1-7.png?inline';

const bundles = {
  search: { ...search, images: { 'search-baseline.png': searchbaseline, 'search-failing.png': searchfailing } },
  spinner: { ...spinner, images: { 'spinner-baseline.png': spinnerbaseline, 'spinner-failing.png': spinnerfailing } },
  checkout: { ...checkout, images: { 'checkout-baseline.png': checkoutbaseline, 'checkout-failing.png': checkoutfailing } },
};
const names = ['detection-report.json', 'scope.json'];
export const catalog = {
  schemaVersion: 1,
  scenarios: [
    { id: 'stale-search', interactive: true, v1: 'search', v2: 'calibration' },
    { id: 'duplicate-checkout', interactive: false, v1: 'checkout', v2: null },
    { id: 'stuck-spinner', interactive: false, v1: 'spinner', v2: null },
  ],
  samples: [
    ...Object.entries(bundles).map(([id, data]) => ({
      id, kind: 'v1', source: 'demo', revision: null, recordedAt: null, scopeCheckedAt: data.scope.verifiedAt,
      files: [...names, ...Object.keys(data.images)],
    })),
    { id: 'calibration', kind: 'v2', source: 'calibration', revision: '402b2858b96aaa4c39863e2fa1fa03ebb5bddfb4',
      recordedAt: '2026-12-16T16:04:33.164Z', files: ['results.json'] },
  ],
} as const;

export async function loadSample(id: string) {
  const data = Object.entries(bundles).find(([key]) => key === id)?.[1];
  if (!data) throw new Error('Unknown recording');
  const files = [data.report, data.scope].map((value, i) => new File([JSON.stringify(value)], names[i]));
  for (const [name, bytes] of Object.entries(data.images)) {
    files.push(new File([Uint8Array.from(atob(bytes.split(',')[1]), c => c.charCodeAt(0))], name, { type: 'image/png' }));
  }
  if (files.reduce((n, file) => n + file.size, 0) > 5 * 1024 ** 2) throw new Error('Oversized sample');
  return openReport(files);
}

export { results };
