export const confirmed = {
  id: 'checkout', type: 'double-submit', verdict: 'CONFIRMED', severity: 'Critical',
  summary: 'Checkout created two orders', violatedInvariants: ['mutation-idempotency-isolated-backend'],
  reproductions: { passed: 3, total: 3 },
  journey: {
    name: 'Checkout retry', pageUrl: 'http://127.0.0.1:5173/checkout',
    steps: [{ action: 'goto', url: 'http://127.0.0.1:5173/checkout' }, { action: 'click', selector: '#pay' }],
  },
  failingOrder: { kind: 'duplicate', stepIndex: 1, delayMs: 0 },
  evidence: { diff: [{ field: 'dom', baseline: '<img src="https://invalid.example/remote.png">', perturbed: '<script>throw 1</script>' }] },
  screenshots: { baseline: 'C:/private/scan.png', failing: 'https://invalid.example/screenshot.png' },
  requestTimeline: [{ index: 0, method: 'POST', url: '/api/orders', sentAt: 0, deliveredAt: 50, status: 201, completed: true }],
  baselineTimeline: [],
};
export const suspected = {
  id: 'estimate', type: 'race-reorder', severity: 'Critical', summary: 'Estimate diverged',
  verdict: 'SUSPECTED', violatedInvariants: [], reproductions: { passed: 3, total: 3 },
};
export const unknown = {
  id: 'legacy', type: 'hung-request', severity: 'High', summary: 'Legacy history behavior',
  reproductions: { passed: 3, total: 3 },
};
export const empty = [];
export const malformed = { findings: null };
export const scope = {
  target: 'http://127.0.0.1:5173/checkout', origin: 'http://127.0.0.1:5173',
  method: 'localhost', verifiedAt: '2026-12-08T08:26:33.678Z',
  limits: { maxExtraPerSecond: 5, maxDuplicatesPerAction: 1, allowDestructive: false },
};
export const explore = {
  baseUrl: scope.origin, exploredAt: '2026-12-08T08:26:36.183Z',
  actions: [{ async: false }, { async: true }],
};
export const fullReport = {
  findings: [confirmed],
  confirmedFindings: [confirmed],
  suspectedFindings: [suspected, unknown],
  stats: { totalRunsExecuted: 17, durationMs: 1545, confirmedFindings: 42 },
  flakyFindings: [],
  inconclusiveExperiments: [{}],
  skippedUnsafeExperiments: [{}, {}],
};
