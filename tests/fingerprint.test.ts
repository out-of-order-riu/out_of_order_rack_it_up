import { describe, expect, it } from 'vitest';
import type { RunResult } from '../src/contracts.js';
import { classify, compareRun } from '../src/detect/compare.js';
import { computeFailureFingerprint } from '../src/detect/fingerprint.js';
import { buildNoiseMask } from '../src/detect/noiseMask.js';

function makeRun(overrides: Partial<RunResult>): RunResult {
  return {
    journeyId: 'j-fp',
    perturbation: { kind: 'none' },
    finalUrl: 'http://localhost:3000/shop',
    visibleText: 'Showing "react" 12:00:01 PM',
    domHtml: '<html><body><p>Showing "react"</p><footer>12:00:01 PM</footer></body></html>',
    apiState: { query: 'react', ts: '2026-12-07T12:00:01.000Z' },
    consoleErrors: [],
    requestTimeline: [],
    screenshotPath: 'runs/screenshots/fp.png',
    durationMs: 100,
    ...overrides,
  };
}

describe('computeFailureFingerprint', () => {
  it('produces identical fingerprints for the same failure despite different noise/timestamps', () => {
    const b1 = makeRun({
      visibleText: 'Showing "react" 12:00:01 PM',
      domHtml: '<html><body><p>Showing "react"</p><footer>12:00:01 PM</footer></body></html>',
      apiState: { query: 'react', ts: '2026-12-07T12:00:01.000Z' },
    });
    const b2 = makeRun({
      visibleText: 'Showing "react" 12:00:09 PM',
      domHtml: '<html><body><p>Showing "react"</p><footer>12:00:09 PM</footer></body></html>',
      apiState: { query: 'react', ts: '2026-12-07T12:00:09.000Z' },
    });
    const mask = buildNoiseMask([b1, b2]);

    const fail1 = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
      visibleText: 'Showing "re" 12:01:01 PM',
      domHtml: '<html><body><p>Showing "re"</p><footer>12:01:01 PM</footer></body></html>',
      apiState: { query: 're', ts: '2026-12-07T12:01:01.000Z' },
    });
    const fail2 = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [2, 1, 0] },
      visibleText: 'Showing "re" 12:05:44 PM',
      domHtml: '<html><body><p>Showing "re"</p><footer>12:05:44 PM</footer></body></html>',
      apiState: { query: 're', ts: '2026-12-07T12:05:44.000Z' },
    });

    const comp1 = compareRun(b1, fail1, mask);
    const comp2 = compareRun(b1, fail2, mask);
    const cls1 = classify(comp1, fail1.perturbation);
    const cls2 = classify(comp2, fail2.perturbation);

    expect(cls1).not.toBeNull();
    expect(cls2).not.toBeNull();
    if (!cls1 || !cls2) return;

    expect(computeFailureFingerprint(cls1, comp1)).toBe(
      computeFailureFingerprint(cls2, comp2),
    );
  });

  it('produces distinct fingerprints for genuinely different failures', () => {
    const base = makeRun({});
    const mask = buildNoiseMask([base, base]);

    const failA = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
      visibleText: 'Showing "re" 12:01:01 PM',
      domHtml: '<html><body><p>Showing "re"</p><footer>12:01:01 PM</footer></body></html>',
      apiState: { query: 're' },
    });
    const failB = makeRun({
      perturbation: { kind: 'reorder', deliveryOrder: [2, 0, 1] },
      visibleText: 'Showing "r" 12:01:01 PM',
      domHtml: '<html><body><p>Showing "r"</p><footer>12:01:01 PM</footer></body></html>',
      apiState: { query: 'r' },
    });

    const compA = compareRun(base, failA, mask);
    const compB = compareRun(base, failB, mask);
    const clsA = classify(compA, failA.perturbation);
    const clsB = classify(compB, failB.perturbation);

    expect(clsA).not.toBeNull();
    expect(clsB).not.toBeNull();
    if (!clsA || !clsB) return;

    expect(computeFailureFingerprint(clsA, compA)).not.toBe(
      computeFailureFingerprint(clsB, compB),
    );
  });
});
