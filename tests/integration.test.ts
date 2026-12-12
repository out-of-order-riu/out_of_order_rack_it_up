import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ExploreResult, Finding } from '../src/contracts.js';
import { runDetectionEngine } from '../src/detect/engine.js';
import { createBehavioralExecutor } from '../src/mocks/behavioralExecutor.js';

const EXPLORE_PATH = resolve(import.meta.dirname, '..', 'samples', 'explore.json');
const exploreData = JSON.parse(readFileSync(EXPLORE_PATH, 'utf8')) as ExploreResult;

const DEMO_SEARCH_BINDING = {
  id: 'demo-search-query',
  description: 'Maps #search query to apiState.query',
  appliesTo: (j: { steps: Array<{ selector?: string }> }) =>
    j.steps.some((s) => s.selector === '#search'),
  extractRenderedValue: (r: { apiState: Record<string, unknown> }) =>
    typeof r.apiState['query'] === 'string' ? r.apiState['query'] : undefined,
};

const MOCK_SAFETY_POLICY = {
  allowMutations: true,
  environment: 'mock-synthetic' as const,
  isolationVerified: true,
};

describe('End-to-end Detection Engine integration', () => {
  it('finds exactly 3 core demo bugs (3/3 each) on buggy demo app with dynamic noise enabled', async () => {
    const outPath = resolve(import.meta.dirname, '..', 'runs', 'test-findings-buggy.json');
    if (existsSync(outPath)) {
      rmSync(outPath);
    }

    const executor = createBehavioralExecutor({
      mode: 'buggy',
      enableStretchBugs: false,
      injectNoise: true,
    });

    const report = await runDetectionEngine(exploreData, executor, {
      baselineCount: 3,
      confirmRuns: 3,
      includeStretch: false,
      outputPath: outPath,
      safetyPolicy: MOCK_SAFETY_POLICY,
      inputOutputBindings: [DEMO_SEARCH_BINDING],
    });

    expect(report.findings).toHaveLength(3);
    expect(report.flakyFindings).toHaveLength(0);

    const types = report.findings.map((f) => f.type).sort();
    expect(types).toEqual(['double-submit', 'race-reorder', 'unhandled-failure']);

    for (const finding of report.findings) {
      expect(finding.reproductions).toEqual({ passed: 3, total: 3 });
      expect(finding.requestTimeline.length).toBeGreaterThan(0);
      expect(finding.baselineTimeline.length).toBeGreaterThan(0);
      expect(finding.screenshots.baseline).toContain('.png');
      expect(finding.screenshots.failing).toContain('.png');
      expect(finding.summary.length).toBeGreaterThan(15);
      expect(finding.evidence.diff.length).toBeGreaterThan(0);
    }

    const raceFinding = report.findings.find((f) => f.type === 'race-reorder');
    expect(raceFinding?.failingOrder).toMatchObject({
      kind: 'reorder',
      deliveryOrder: [1, 0],
      swaps: [[0, 1]],
      deliveryIdentities: [expect.any(String), expect.any(String)],
    });

    const doubleFinding = report.findings.find((f) => f.type === 'double-submit');
    expect(doubleFinding?.evidence.dataDuplicated).toBe(true);
    expect(doubleFinding?.failingOrder.kind).toBe('duplicate');

    const failFinding = report.findings.find((f) => f.type === 'unhandled-failure');
    expect(failFinding?.evidence.uiStuck).toBe(true);
    expect(failFinding?.failingOrder.kind).toBe('fail');

    // Verify runs/findings.json was written cleanly
    expect(existsSync(outPath)).toBe(true);
    const written = JSON.parse(readFileSync(outPath, 'utf8')) as Finding[];
    expect(written).toHaveLength(3);
    rmSync(outPath);
  });

  it('produces 0 findings (zero false positives) on fixed demo app with dynamic noise enabled', async () => {
    const executor = createBehavioralExecutor({
      mode: 'fixed',
      enableStretchBugs: false,
      injectNoise: true,
    });

    const report = await runDetectionEngine(exploreData, executor, {
      baselineCount: 3,
      confirmRuns: 3,
      includeStretch: true,
      safetyPolicy: MOCK_SAFETY_POLICY,
      inputOutputBindings: [DEMO_SEARCH_BINDING],
    });

    expect(report.findings).toHaveLength(0);
    expect(report.flakyFindings).toHaveLength(0);
  });

  it('detects stretch bugs (hung-request and navigate-away) when enabled on buggy app', async () => {
    const executor = createBehavioralExecutor({
      mode: 'buggy',
      enableStretchBugs: true,
      injectNoise: true,
    });

    const report = await runDetectionEngine(exploreData, executor, {
      baselineCount: 3,
      confirmRuns: 3,
      includeStretch: true,
      safetyPolicy: MOCK_SAFETY_POLICY,
      inputOutputBindings: [DEMO_SEARCH_BINDING],
    });

    const types = new Set(report.findings.map((f) => f.type));
    expect(types).toContain('race-reorder');
    expect(types).toContain('double-submit');
    expect(types).toContain('unhandled-failure');
    expect(types).toContain('hung-request');
    expect(types).toContain('navigate-away');

    const hung = report.findings.find((f) => f.type === 'hung-request');
    expect(hung?.severity).toBe('High');
    expect(hung?.reproductions).toEqual({ passed: 3, total: 3 });

    const navAway = report.findings.find((f) => f.type === 'navigate-away');
    expect(navAway?.severity).toBe('Medium');
    expect(navAway?.evidence.wrongPageEffect).toBe(true);
    expect(navAway?.reproductions).toEqual({ passed: 3, total: 3 });
  });

  it('drops flaky findings (< 3/3) and logs them separately without reporting', async () => {
    const flakyExplore: ExploreResult = {
      baseUrl: 'http://localhost:3000',
      exploredAt: '2026-12-07T00:00:00.000Z',
      actions: [
        {
          id: 'act-flaky',
          pageUrl: 'http://localhost:3000/flaky',
          selector: '#flaky-btn',
          label: 'Flaky action',
          kind: 'click',
          async: true,
          httpMethod: 'GET',
        },
      ],
    };

    // Fails 1st detection + 2 confirmation runs (3 total) -> 2/3 on confirmation -> dropped as flaky!
    const executor = createBehavioralExecutor({
      mode: 'fixed',
      injectNoise: true,
      flakyFailures: {
        'journey-failure-act-flaky': 3,
      },
    });

    const report = await runDetectionEngine(flakyExplore, executor, {
      baselineCount: 3,
      confirmRuns: 3,
    });

    expect(report.findings).toHaveLength(0);
    expect(report.flakyFindings.length).toBeGreaterThanOrEqual(1);
    expect(report.flakyFindings[0]?.passed).toBeLessThan(3);
  });
});
