import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ExploreResult, Finding } from '../src/contracts.js';

const SAMPLES_DIR = resolve(import.meta.dirname, '..', 'samples');

function loadJson(filename: string): unknown {
  const raw = readFileSync(resolve(SAMPLES_DIR, filename), 'utf8');
  return JSON.parse(raw) as unknown;
}

describe('Hour 0-3 sample deliverables', () => {
  const sampleFiles = [
    'finding-racy-search.json',
    'finding-double-submit.json',
    'finding-endless-spinner.json',
  ];

  it.each(sampleFiles)('validates %s against the Finding contract', (file) => {
    const finding = loadJson(file) as Finding;

    expect(typeof finding.id).toBe('string');
    expect(finding.id.length).toBeGreaterThan(0);
    expect([
      'race-reorder',
      'unhandled-failure',
      'double-submit',
      'console-error',
      'hung-request',
      'navigate-away',
    ]).toContain(finding.type);
    expect(Array.isArray(finding.evidence.diff)).toBe(true);
    expect(finding.evidence.diff.length).toBeGreaterThan(0);
    expect(finding.journey.steps.length).toBeGreaterThanOrEqual(2);
    expect(finding.journey.steps.length).toBeLessThanOrEqual(4);
    expect(finding.requestTimeline.length).toBeGreaterThan(0);
    expect(finding.baselineTimeline.length).toBeGreaterThan(0);
    expect(finding.screenshots.baseline).toContain('.png');
    expect(finding.screenshots.failing).toContain('.png');
    expect(finding.reproductions).toEqual({ passed: 3, total: 3 });
    expect(finding.summary.length).toBeGreaterThan(10);
  });

  it('validates samples/explore.json against ExploreResult', () => {
    const explore = loadJson('explore.json') as ExploreResult;
    expect(explore.baseUrl).toBe('http://localhost:3000');
    expect(explore.actions.length).toBeGreaterThanOrEqual(4);
    expect(explore.actions.some((a) => a.async && a.overlapping)).toBe(true);
    expect(explore.actions.some((a) => a.httpMethod === 'POST')).toBe(true);
    expect(explore.actions.some((a) => !a.async)).toBe(true);
  });
});
