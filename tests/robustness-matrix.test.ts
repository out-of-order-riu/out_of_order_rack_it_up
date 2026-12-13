import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { close, launch } from '../src/engine/browser.js';
import { explore } from '../src/engine/explorer.js';
import { startMatrixServer, type MatrixServer } from './fixtures/matrixServer.js';

// Each case drives the real CLI against a synthetic fixture. The declared expectation states the user
// contract ("typing xy shows No matches"); it is never read back from the fixture implementation.
let server: MatrixServer;
let browser: Browser;
const out = resolve('runs', `robustness-${Date.now()}`);
const metrics: Record<string, unknown>[] = [];

beforeAll(async () => { mkdirSync(out, { recursive: true }); server = await startMatrixServer(); browser = await launch(); });
afterAll(async () => {
  await close(browser); await server.close();
  writeFileSync(resolve('runs', 'robustness-metrics.json'), JSON.stringify(metrics, null, 2));
});

type Mod = { status: string; reason?: string };
interface Report {
  findings: { type: string; reproductions: { passed: number } }[];
  modules: { workflow: Mod; reliability: Mod; accessibility: Mod };
  workflow: { observed: number; reliability: { status: string } };
  accessibility: { violations: { id: string }[] };
}

async function run(args: string[]) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/engine/cli.ts', ...args, '--authorized-local-qa'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; child.stdout.on('data', (c: Buffer) => { stdout += c.toString(); }); child.stderr.on('data', () => undefined);
  const code = await new Promise<number | null>((r) => { child.on('close', (c) => { r(c); }); });
  const dir = stdout.split(/\s+\{/)[0]?.trim().split('\n').at(-1) ?? '';
  let report: Report | undefined;
  try { report = JSON.parse(readFileSync(resolve(dir, 'detection-report.json'), 'utf8')) as Report; } catch { /* refused before a report */ }
  return { code, report: report as Report };
}

let n = 0;
async function guided(name: string, mode: 'healthy' | 'buggy', workflow: object, extra: string[] = []) {
  const file = resolve(out, `wf-${++n}.json`);
  writeFileSync(file, JSON.stringify(workflow));
  const r = await run(['guided', `${server.url}/${mode}/${name}`, '--workflow', file, ...extra]);
  const modules = r.report.modules;
  metrics.push({ pattern: name, mode, kind: 'guided', workflow: modules.workflow, reliability: modules.reliability,
    replayed: r.report.workflow.observed === 3, findings: r.report.findings.length });
  return r;
}

const wrongText = 'expected-visible-text-missing-or-different';
const flow = (steps: object[], expect: object, more: object = {}) => ({ steps, expect, readOnlySearchForm: true, ...more });

describe('unfamiliar-app fixture matrix', () => {
  it('1 local filtering without any request', async () => {
    const w = flow([{ action: 'input', id: 'q', value: 'xy' }], { visibleOnly: true, text: 'No matches' });
    const ok = await guided('filter', 'healthy', w);
    expect(ok.report.modules.workflow.status).toBe('completed');
    expect(ok.report.workflow.observed).toBe(3);
    const bad = await guided('filter', 'buggy', w);
    expect(bad.report.modules.workflow).toMatchObject({ status: 'inconclusive', reason: wrongText });
  }, 120_000);

  it('2 debounced GET search', async () => {
    const w = flow([{ action: 'input', id: 'q', value: 'abcdef' }], { path: '/api/s', id: 'out', text: 'Found abcdef' });
    expect((await guided('debounce', 'healthy', w)).report.modules.workflow.status).toBe('completed');
    expect((await guided('debounce', 'buggy', w)).report.modules.workflow.status).not.toBe('completed');
  }, 120_000);

  it('3 overlapping GET searches: stale result confirmed only on the buggy page', async () => {
    const w = { steps: [{ action: 'input', id: 'q', value: 'red' }, { action: 'input', id: 'q', value: 'blue' }],
      previousText: 'Ruby', expect: { path: '/items', id: 'answer', text: 'Ocean' } };
    const flags = ['--evaluate', '--latest-query', 'term', '--repeatable-date'];
    const bad = await guided('overlap', 'buggy', w, flags);
    expect(bad.report.workflow.reliability.status).toBe('evaluated');
    expect(bad.report.findings).toHaveLength(1);
    expect(bad.report.findings[0]?.reproductions.passed).toBe(3);
    const ok = await guided('overlap', 'healthy', w, flags);
    expect(ok.report.workflow.reliability.status).toBe('evaluated');
    expect(ok.report.findings).toHaveLength(0);
  }, 240_000);

  it('4 element replaced after first render', async () => {
    const w = flow([{ action: 'input', id: 'q', value: 'ab' }], { path: '/api/s', id: 'out', text: 'Found ab' });
    expect((await guided('replace', 'healthy', w)).report.modules.workflow.status).toBe('completed');
    expect((await guided('replace', 'buggy', w)).report.modules.workflow.status).not.toBe('completed');
  }, 120_000);

  it('5 loading indicator then result: a page that never recovers from a failed request is confirmed 3/3', async () => {
    const w = { steps: [{ action: 'click', id: 'go' }], expect: { path: '/api/l', id: 'out', text: 'Loaded 3 items', failureNotText: 'Loading' } };
    const ok = await guided('loading', 'healthy', w, ['--evaluate']);
    expect(ok.report.workflow.reliability).toMatchObject({ failureCheck: { status: 'passed' } });
    expect(ok.report.modules.workflow.status).toBe('completed');
    expect(ok.report.workflow.reliability.status).toBe('evaluated');
    expect(ok.report.findings).toHaveLength(0);
    const bad = await guided('loading', 'buggy', w, ['--evaluate']);
    expect(bad.report.workflow.reliability).toMatchObject({ failureCheck: { status: 'violated' } });
    expect(bad.report.modules.workflow.status).toBe('completed'); // the functional module stays valid
    expect(bad.report.findings).toHaveLength(1);
    expect(bad.report.findings[0]).toMatchObject({ type: 'unhandled-failure' });
    expect(bad.report.findings[0]?.reproductions.passed).toBe(3);
  }, 240_000);

  it('6 read-only GET form is supported; a POST form stays unsupported', async () => {
    const w = flow([{ action: 'input', id: 'q', value: 'ab' }], { path: '/api/s', id: 'out', text: 'Found ab' });
    expect((await guided('form', 'healthy', w)).report.modules.workflow.status).toBe('completed');
    const post = await guided('form', 'buggy', w);
    expect(post.report.modules.workflow.status).toBe('unsupported');
    expect(server.requests.filter((r) => r.startsWith('POST') || r.includes('/submit'))).toEqual([]);
  }, 120_000);

  it('7 accessibility is reported independently of the workflow', async () => {
    const audit = async (mode: 'healthy' | 'buggy') => {
      const r = await run(['a11y', `${server.url}/${mode}/a11y`, '--out', out]);
      metrics.push({ pattern: 'a11y', mode, kind: 'a11y', accessibility: r.report.modules.accessibility, violated: r.report.accessibility.violations.map((v) => v.id) });
      return r.report;
    };
    const ok = await audit('healthy');
    expect(ok.modules.accessibility.status).toBe('completed');
    expect(ok.accessibility.violations).toEqual([]);
    expect(ok.modules.workflow.status).toBe('not-requested');
    const bad = await audit('buggy');
    expect(bad.accessibility.violations.map((v) => v.id)).toEqual(expect.arrayContaining(['label', 'button-name', 'image-alt']));
  }, 120_000);

  it('8 navigation-heavy page: the one meaningful control is discovered and attributed', async () => {
    const r = await explore(browser, `${server.url}/healthy/nav`, { maxDepth: 0, maxActions: 5 });
    const search = r.actions.filter((a) => a.selector === '#q');
    expect(search).toHaveLength(1);
    expect(search[0]).toMatchObject({ kind: 'input', async: true, httpMethod: 'GET', requestUrlPattern: '/api/s' });
    metrics.push({ pattern: 'nav', mode: 'healthy', kind: 'discovery', actions: r.actions.length, links: r.actions.filter((a) => a.kind === 'link').length, asyncActions: r.actions.filter((a) => a.async).length });
  }, 120_000);

  it('9 inert buttons before the meaningful control do not exhaust a small discovery budget', async () => {
    const r = await explore(browser, `${server.url}/healthy/buttons`, { maxDepth: 0, maxActions: 5 });
    expect(r.actions.find((a) => a.selector === '#q')).toMatchObject({ kind: 'input', async: true, requestUrlPattern: '/api/s' });
    metrics.push({ pattern: 'buttons', mode: 'healthy', kind: 'discovery', actions: r.actions.length, asyncActions: r.actions.filter((a) => a.async).length });
  }, 120_000);

  it('10 a control that renders several seconds after load is still checked', async () => {
    const w = flow([{ action: 'input', id: 'q', value: 'ab' }], { path: '/api/s', id: 'out', text: 'Found ab' });
    expect((await guided('slowroute', 'healthy', w)).report.modules.workflow.status).toBe('completed');
  }, 120_000);

  it('11 modules stay independent: a failed workflow still yields an accessibility result, and vice versa', async () => {
    const w = flow([{ action: 'input', id: 'q', value: 'xy' }], { visibleOnly: true, text: 'No matches' });
    const bad = await guided('filter', 'buggy', w, ['--axe']);
    expect(bad.report.modules.workflow.status).toBe('inconclusive');
    expect(bad.report.modules.reliability.status).toBe('not-requested');
    expect(bad.report.modules.accessibility.status).toBe('completed');
    const ok = await guided('filter', 'healthy', w, ['--axe']);
    expect(ok.report.modules).toMatchObject({ workflow: { status: 'completed' }, reliability: { status: 'not-requested' }, accessibility: { status: 'completed' } });
  }, 240_000);
});
