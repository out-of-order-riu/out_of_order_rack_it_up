import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { groupOf, type HookEvent } from '../../src/race/hook.js';
import { assess, decide, exitCode, findPairs, race, show, type RaceReport } from '../../src/race/race.js';

const t = { project: '', file: 'a.spec.ts', line: 1, title: 'x' };
const event = (e: Record<string, unknown>) => ({ test: t, repeat: 0, ...e }) as HookEvent;
const request = (n: number, url: string) => event({ type: 'request', page: '0.0', group: groupOf(url), n, url });
const pass = { outcome: 'passed' } as const;
const fail = (line: number) => ({ outcome: 'failed', failure: { message: 'm', file: 'f', line } }) as const;

describe('race rules', () => {
  it('pairs neighbouring reads of one endpoint only when their URLs differ', () => {
    const u = 'http://127.0.0.1:1/api';
    expect(findPairs([request(0, `${u}/items/1`), request(0, `${u}/other`), request(1, `${u}/items/2`), request(2, `${u}/items/2`)]))
      .toMatchObject([{ earlier: 0, urls: [`${u}/items/1`, `${u}/items/2`] }]);
  });
  it('shows only what differs and hides secrets', () => {
    expect(show('http://127.0.0.1/s?page=1&q=re&token=abcdef1234567890', 'http://127.0.0.1/s?page=1&q=react&token=zzzdef1234567890')).toMatch(/^\/s\?q=re&token=(?!abc)/);
  });
  it('accepts a replay only if the intended order was delivered and judged', () => {
    const events = ['overlap', 'delivered-later', 'delivered-earlier', 'judged'].map(type => event({ type }));
    expect(assess('reverse', events, { passed: true })).toEqual(pass);
    expect(assess('sham', events, { passed: true }).outcome).toBe('invalid');
    expect(assess('reverse', events.slice(0, 3), { passed: true }).outcome).toBe('invalid');
    expect(assess('reverse', events, undefined).outcome).toBe('invalid');
  });
  it('confirms only a repeatable failure that an equal delay does not cause', () => {
    const sham = [pass, pass, pass];
    expect(decide([fail(1), fail(1), fail(1), fail(1)], sham).verdict).toBe('confirmed');
    expect(decide([fail(1), fail(1), pass, fail(1)], sham).verdict).toBe('intermittent');
    expect(decide([fail(1), fail(1), fail(2), fail(1)], sham).verdict).toBe('intermittent');
    expect(decide([fail(1), fail(1), fail(1), fail(1)], [pass, fail(1), pass]).verdict).toBe('timing-sensitive');
    expect(decide([fail(1)], []).verdict).toBe('not-tested');
    expect(decide([pass], []).verdict).toBe('held');
  });
  it('never reports success when nothing was judged', () => {
    const report: RaceReport = { schemaVersion: 1, baseline: { tests: 1, passed: 1 }, pairs: 0, skippedPairs: 0, remotePairs: 0, results: [] };
    expect(exitCode(report)).toBe(2);
  });
});

const cwd = path.resolve('adapters/playwright');
describe.skipIf(!existsSync(path.join(cwd, 'node_modules', '@playwright', 'test')))('race on unmodified Playwright tests', () => {
  it('confirms the real and the mocked race and nothing else', async () => {
    const report = await race({ cwd, files: ['race/race.spec.ts'], maxPairs: 20 });
    expect(Object.fromEntries(report.results.map(r => [r.test.title, r.verdict]))).toEqual({
      'buggy search shows the latest query': 'confirmed',
      'fixed search shows the latest query': 'held',
      'abort search shows the latest query': 'not-tested',
      'mocked buggy search': 'confirmed',
      'impatient search has no error': 'timing-sensitive',
      'waits for the first result': 'not-tested',
      'checks nothing': 'not-tested',
    });
    expect(report.results[0]?.failure?.message).toContain('Apple Pie');
    expect(exitCode(report)).toBe(1);
  }, 180_000);
});
