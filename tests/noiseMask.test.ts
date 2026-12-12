import { describe, expect, it } from 'vitest';
import type { RunResult } from '../src/contracts.js';
import {
  buildNoiseMask,
  maskDomHtml,
  maskJsonValue,
  maskVisibleText,
} from '../src/detect/noiseMask.js';

function makeRun(overrides: Partial<RunResult>): RunResult {
  return {
    journeyId: 'j-noise',
    perturbation: { kind: 'none' },
    finalUrl: 'http://localhost:3000/shop',
    visibleText: 'Default text',
    domHtml: '<html><body><p>Default text</p></body></html>',
    apiState: {},
    consoleErrors: [],
    requestTimeline: [],
    screenshotPath: 'runs/screenshots/test.png',
    durationMs: 100,
    ...overrides,
  };
}

describe('buildNoiseMask and masking functions', () => {
  it('masks dynamic ISO timestamps, clock times, UUIDs, animation classes, and volatile JSON paths', () => {
    const b1 = makeRun({
      visibleText:
        'Products: React Handbook Updated 12:15:10 PM req 550e8400-e29b-41d4-a716-000000000001 tick-1',
      domHtml:
        '<html><body><main class="card anim-pulse-0" data-req="550e8400-e29b-41d4-a716-000000000001"><p>React Handbook</p><span data-ts="2026-12-07T12:15:10.000Z">tick-1</span></main></body></html>',
      apiState: {
        items: ['React Handbook'],
        meta: {
          timestamp: '2026-12-07T12:15:10.000Z',
          requestId: '550e8400-e29b-41d4-a716-000000000001',
          renderTick: 1,
        },
      },
      consoleErrors: ['Warning: React DevTools at 12:15:10 PM'],
    });

    const b2 = makeRun({
      visibleText:
        'Products: React Handbook Updated 12:15:17 PM req 550e8400-e29b-41d4-a716-000000000002 tick-2',
      domHtml:
        '<html><body><main class="card anim-pulse-1" data-req="550e8400-e29b-41d4-a716-000000000002"><p>React Handbook</p><span data-ts="2026-12-07T12:15:17.000Z">tick-2</span></main></body></html>',
      apiState: {
        items: ['React Handbook'],
        meta: {
          timestamp: '2026-12-07T12:15:17.000Z',
          requestId: '550e8400-e29b-41d4-a716-000000000002',
          renderTick: 2,
        },
      },
      consoleErrors: ['Warning: React DevTools at 12:15:17 PM'],
    });

    const mask = buildNoiseMask([b1, b2]);

    // Masked versions of both baselines must be identical
    expect(maskVisibleText(b1.visibleText, mask)).toBe(maskVisibleText(b2.visibleText, mask));
    expect(maskDomHtml(b1.domHtml, mask)).toBe(maskDomHtml(b2.domHtml, mask));
    expect(maskJsonValue(b1.apiState, mask)).toEqual(maskJsonValue(b2.apiState, mask));

    // Real content regressions MUST NOT be masked away
    const buggy = makeRun({
      visibleText:
        'Products: Red Mug Updated 12:15:25 PM req 550e8400-e29b-41d4-a716-000000000003 tick-3',
      domHtml:
        '<html><body><main class="card anim-pulse-2" data-req="550e8400-e29b-41d4-a716-000000000003"><p>Red Mug</p><span data-ts="2026-12-07T12:15:25.000Z">tick-3</span></main></body></html>',
      apiState: {
        items: ['Red Mug', 'Retro Keyboard'],
        meta: {
          timestamp: '2026-12-07T12:15:25.000Z',
          requestId: '550e8400-e29b-41d4-a716-000000000003',
          renderTick: 3,
        },
      },
    });

    expect(maskVisibleText(buggy.visibleText, mask)).not.toBe(
      maskVisibleText(b1.visibleText, mask),
    );
    expect(maskDomHtml(buggy.domHtml, mask)).not.toBe(maskDomHtml(b1.domHtml, mask));
    expect(maskJsonValue(buggy.apiState, mask)).not.toEqual(maskJsonValue(b1.apiState, mask));
  });
});
