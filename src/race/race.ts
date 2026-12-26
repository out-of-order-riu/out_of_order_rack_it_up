/**
 * `outoforder race`: run a project's existing Playwright tests, find reads whose replies can arrive in either
 * order, deliver each pair in reverse and see whether the project's own assertions still hold.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Command } from 'commander';
import { sanitizeText } from '../detect/sanitize.js';
import { isLocalHost } from '../engine/scope.js';
import { cleanEnv } from '../v2/coordinator/playwright.js';
import { runProcess } from '../v2/coordinator/process.js';
import type { HookConfig, HookEvent, Replay, TestKey } from './hook.js';

export type Verdict = 'confirmed' | 'intermittent' | 'timing-sensitive' | 'held' | 'not-tested';
export interface RaceResult {
  test: TestKey;
  earlier: string;
  later: string;
  verdict: Verdict;
  reason: string;
  /** The project's own assertion that broke under the reversed order. */
  failure?: { message: string; file: string; line: number };
}
interface Pair { test: TestKey; page: string; group: string; earlier: number; urls: [string, string] }
interface TestRun { key: string; title: string; repeat: number; passed: boolean; failure?: NonNullable<RaceResult['failure']> }

interface JsonError { message?: string; location?: { file: string; line: number } }
interface JsonSuite {
  specs?: { title: string; file: string; line: number; tests: { projectName: string; results: { status: string; errors?: JsonError[] }[] }[] }[];
  suites?: JsonSuite[];
}

const CONFIRMATIONS = 3;
const RUN_TIMEOUT_MS = 30 * 60_000;
const keyOf = (t: { project: string; file: string; line: number }) => JSON.stringify([t.project, path.resolve(t.file), t.line]);

function readTests(file: string): TestRun[] {
  const report = JSON.parse(readFileSync(file, 'utf8')) as { config: { rootDir: string }; suites?: JsonSuite[]; errors?: JsonError[] };
  const specs = (suites: JsonSuite[] | undefined): NonNullable<JsonSuite['specs']> => (suites ?? []).flatMap(s => [...(s.specs ?? []), ...specs(s.suites)]);
  const seen = new Map<string, number>();
  return specs(report.suites).flatMap(spec => spec.tests.map(t => {
    const key = keyOf({ project: t.projectName, file: path.resolve(report.config.rootDir, spec.file), line: spec.line });
    const id = `${key} ${spec.title}`;
    const repeat = seen.get(id) ?? 0;
    seen.set(id, repeat + 1);
    const error = t.results.at(-1)?.errors?.[0];
    return {
      key, title: spec.title, repeat,
      // A test that only passed on a retry is flaky already: it cannot judge a reordering.
      passed: t.results.length === 1 && t.results[0]?.status === 'passed',
      ...(error ? { failure: {
        message: sanitizeText(stripVTControlCharacters(error.message ?? 'test failed')).slice(0, 2_000),
        file: error.location?.file ?? spec.file, line: error.location?.line ?? spec.line,
      } } : {}),
    };
  }));
}

/** Neighbouring reads of one endpoint with different URLs, once per test. */
export function findPairs(events: HookEvent[]): Pair[] {
  const last = new Map<string, Extract<HookEvent, { type: 'request' }>>();
  const pairs = new Map<string, Pair>();
  for (const e of events) {
    if (e.type !== 'request') continue;
    const stream = JSON.stringify([e.test, e.page, e.group]);
    const previous = last.get(stream);
    last.set(stream, e);
    if (!previous || previous.url === e.url) continue;
    const id = JSON.stringify([e.test, previous.url, e.url]);
    if (!pairs.has(id)) pairs.set(id, { test: e.test, page: e.page, group: e.group, earlier: previous.n, urls: [previous.url, e.url] });
  }
  return [...pairs.values()];
}

type Attempt = { outcome: 'passed' } | { outcome: 'failed'; failure: NonNullable<RaceResult['failure']> } | { outcome: 'invalid'; reason: string };

/** Whether one replay really delivered the pair in the intended order, and what the test said about it. */
export function assess(mode: 'reverse' | 'sham', events: HookEvent[], run: Pick<TestRun, 'passed' | 'failure'> | undefined): Attempt {
  const at = (type: HookEvent['type']) => events.findIndex(e => e.type === type);
  if (!run) return { outcome: 'invalid', reason: 'the test did not run' };
  if (at('cancelled') >= 0) return { outcome: 'invalid', reason: 'the app cancels the earlier request' };
  if (at('no-overlap') >= 0) return { outcome: 'invalid', reason: 'the test waits for the first reply before the second request' };
  const [earlier, later] = [at('delivered-earlier'), at('delivered-later')];
  if (earlier < 0 || later < 0) return { outcome: 'invalid', reason: `the test ended before both replies arrived${run.passed ? '' : `: ${run.failure?.message.split('\n')[0] ?? 'it failed'}`}` };
  if ((later < earlier) !== (mode === 'reverse')) return { outcome: 'invalid', reason: 'the intended order was not achieved' };
  if (!run.passed) return { outcome: 'failed', failure: run.failure ?? { message: 'test failed', file: '', line: 0 } };
  return at('judged') < 0 ? { outcome: 'invalid', reason: 'no locator assertion ran after the second request' } : { outcome: 'passed' };
}

/** Only a reversal that breaks the same assertion every time, while an equal delay in order never does, is a confirmed race. */
export function decide(reverse: Attempt[], sham: Attempt[]): Pick<RaceResult, 'verdict' | 'reason' | 'failure'> {
  const invalid = [...reverse, ...sham].find(a => a.outcome === 'invalid');
  if (invalid?.outcome === 'invalid') return { verdict: 'not-tested', reason: invalid.reason };
  const failures = reverse.flatMap(a => (a.outcome === 'failed' ? [a.failure] : []));
  const failure = failures[0];
  if (!failure) return { verdict: 'held', reason: 'assertions still hold after the late reply' };
  if (sham.some(a => a.outcome === 'failed')) return { verdict: 'timing-sensitive', reason: 'the same delay breaks the test even in order', failure };
  if (sham.length < CONFIRMATIONS || reverse.length <= CONFIRMATIONS) return { verdict: 'not-tested', reason: 'confirmation runs are missing' };
  const same = failures.length === reverse.length && failures.every(f => f.file === failure.file && f.line === failure.line);
  return same
    ? { verdict: 'confirmed', reason: `reversed replies broke it ${failures.length}/${reverse.length}; the same delay in order passed ${sham.length}/${sham.length}`, failure }
    : { verdict: 'intermittent', reason: `reversed replies broke it ${failures.length}/${reverse.length}, not always at the same assertion`, failure };
}

export interface RaceOptions { cwd: string; files: string[]; config?: string; project?: string[]; grep?: string; maxPairs: number; signal?: AbortSignal; log?: (line: string) => void }
export interface RaceReport { schemaVersion: 1; baseline: { tests: number; passed: number }; pairs: number; skippedPairs: number; remotePairs: number; results: RaceResult[] }

const sameTest = (a: TestKey, b: TestKey) => a.title === b.title && keyOf(a) === keyOf(b);
/** Playwright's report has only the last part of the title; the hook sees the describe blocks too. */
const isRunOf = (run: TestRun, test: TestKey) => run.key === keyOf(test) && test.title.endsWith(run.title);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A request as its path plus only the query parameters that differ from the other one of the pair. */
export function show(url: string, other: string): string {
  const [u, o] = [new URL(url), new URL(other)];
  const differs = [...new Set(u.searchParams.keys())].filter(k => u.searchParams.getAll(k).join() !== o.searchParams.getAll(k).join());
  return sanitizeText(u.pathname + (differs.length ? `?${differs.map(k => `${k}=${u.searchParams.getAll(k).join()}`).join('&')}` : ''));
}

export async function race(options: RaceOptions): Promise<RaceReport> {
  const log = options.log ?? (() => undefined);
  const require = createRequire(path.join(options.cwd, 'noop.js'));
  let testLib: string;
  try { testLib = require.resolve('@playwright/test'); } catch { throw new Error(`@playwright/test is not installed in ${options.cwd}`); }
  const core = createRequire(createRequire(testLib).resolve('playwright')).resolve('playwright-core');
  const cli = path.join(path.dirname(testLib), 'cli.js');
  // .ts when run from source, .js once built.
  const hook = new URL(`./hook${path.extname(import.meta.url)}`, import.meta.url).href;
  const work = mkdtempSync(path.join(tmpdir(), 'outoforder-race-'));
  let runs = 0;

  async function play(args: string[], replays?: Replay[]) {
    const id = runs++;
    const events = path.join(work, `${id}.ndjson`);
    const reportFile = path.join(work, `${id}.json`);
    const config: HookConfig = { core, testLib, events, ...(replays ? { replays } : {}) };
    const result = await runProcess([process.execPath, cli, 'test', ...args, ...(options.config ? ['--config', options.config] : []), '--reporter=json'], {
      cwd: options.cwd, timeoutMs: RUN_TIMEOUT_MS, signal: options.signal,
      env: { ...cleanEnv(), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${hook}`.trim(), OUTOFORDER_RACE: JSON.stringify(config), PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile },
    });
    if (result.cancelled) throw new Error('cancelled');
    if (!existsSync(reportFile)) throw new Error(`Playwright produced no report (exit ${String(result.exitCode)})\n${result.stderr || result.stdout}`);
    return {
      tests: readTests(reportFile),
      events: existsSync(events) ? readFileSync(events, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as HookEvent) : [],
    };
  }

  /** Replay many pairs in as few Playwright runs as possible: one run per pair of the busiest test, always one test at a time. */
  async function replayAll(pairs: Pair[], mode: Replay['mode'], times: number): Promise<Map<Pair, Attempt[]>> {
    const out = new Map<Pair, Attempt[]>();
    const rounds: Pair[][] = [];
    for (const pair of pairs) {
      const free = rounds.find(round => !round.some(p => sameTest(p.test, pair.test)));
      if (free) free.push(pair); else rounds.push([pair]);
    }
    for (const round of rounds) {
      const unique = (values: string[]) => [...new Set(values)];
      const { tests, events } = await play([
        ...unique(round.map(p => `${escapeRegex(path.relative(options.cwd, p.test.file).split(path.sep).join('/'))}:${p.test.line}`)),
        '--grep', `(${unique(round.map(p => escapeRegex(p.test.title))).join('|')})$`,
        ...unique(round.map(p => p.test.project).filter(Boolean)).flatMap(p => ['--project', p]),
        '--workers=1', '--retries=0', '--max-failures=0', `--repeat-each=${times}`,
      ], round.map(({ test, page, group, earlier }) => ({ mode, test, page, group, earlier })));
      for (const pair of round) {
        out.set(pair, Array.from({ length: times }, (_, i) => assess(mode,
          events.filter(e => e.repeat === i && sameTest(e.test, pair.test)), tests.find(t => t.repeat === i && isRunOf(t, pair.test)))));
      }
    }
    return out;
  }

  try {
    log('Running your tests once, unchanged…');
    const baseline = await play([...options.files, ...(options.project ?? []).flatMap(p => ['--project', p]), ...(options.grep ? ['--grep', options.grep] : [])]);
    const passed = baseline.tests.filter(t => t.passed);
    for (const t of baseline.tests.filter(x => !x.passed && x.failure)) log(`  cannot judge "${t.title}", it fails on its own: ${t.failure?.message.split('\n')[0] ?? ''}`);
    const usable = findPairs(baseline.events).filter(p => passed.some(t => isRunOf(t, p.test)));
    const pairs = usable.filter(p => isLocalHost(new URL(p.urls[0]).hostname));
    const chosen = pairs.slice(0, options.maxPairs);
    log(`${passed.length}/${baseline.tests.length} tests passed. ${pairs.length} reorderable request pair${pairs.length === 1 ? '' : 's'} found.`);

    const results: RaceResult[] = [];
    const first = await replayAll(chosen, 'reverse', 1);
    const broken = chosen.filter(p => first.get(p)?.[0]?.outcome === 'failed');
    if (broken.length) log(`${broken.length} broke when reversed. Checking each ${CONFIRMATIONS} more times, and ${CONFIRMATIONS} times with the same delay in order…`);
    const sham = await replayAll(broken, 'sham', CONFIRMATIONS);
    const again = await replayAll(broken, 'reverse', CONFIRMATIONS);
    for (const pair of chosen) {
      const result: RaceResult = { test: pair.test, earlier: show(pair.urls[0], pair.urls[1]), later: show(pair.urls[1], pair.urls[0]),
        ...decide([...first.get(pair) ?? [], ...again.get(pair) ?? []], sham.get(pair) ?? []) };
      results.push(result);
      log(`\n${result.verdict.toUpperCase().padEnd(16)} ${pair.test.project ? `[${pair.test.project}] ` : ''}${pair.test.title}\n  ${result.earlier}  then  ${result.later}\n  ${result.reason}`);
      if (result.failure) log(`  ${path.relative(options.cwd, result.failure.file)}:${result.failure.line}\n${result.failure.message.split('\n').filter(l => l.trim()).slice(0, 8).map(l => `    ${l}`).join('\n')}`);
    }
    return { schemaVersion: 1, baseline: { tests: baseline.tests.length, passed: passed.length }, pairs: pairs.length, skippedPairs: pairs.length - chosen.length, remotePairs: usable.length - pairs.length, results };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** 1: a race was confirmed. 0: at least one pair was judged and all of those held. 2: nothing could be concluded. */
export function exitCode(report: RaceReport): 0 | 1 | 2 {
  const has = (v: Verdict) => report.results.some(r => r.verdict === v);
  if (has('confirmed')) return 1;
  return has('held') && !has('intermittent') && !has('timing-sensitive') && report.baseline.passed === report.baseline.tests ? 0 : 2;
}

export function registerRaceCommand(program: Command) {
  program.command('race')
    .description('run your existing Playwright tests with replies delivered out of order, against a local app')
    .argument('[files...]', 'test files or filters, as for `playwright test`')
    .option('-c, --config <file>', 'Playwright config file')
    .option('--project <name...>', 'only these Playwright projects')
    .option('-g, --grep <regex>', 'only tests matching this')
    .option('--max-pairs <n>', 'most request pairs to replay', '20')
    .option('--json <file>', 'also write the results as JSON')
    .action(async (files: string[], o: { config?: string; project?: string[]; grep?: string; maxPairs: string; json?: string }) => {
      const maxPairs = Number(o.maxPairs);
      if (!Number.isInteger(maxPairs) || maxPairs < 1) program.error('--max-pairs must be a positive integer');
      const abort = new AbortController();
      process.once('SIGINT', () => { abort.abort(); });
      try {
        const report = await race({ cwd: process.cwd(), files, ...(o.config ? { config: o.config } : {}), ...(o.project ? { project: o.project } : {}),
          ...(o.grep ? { grep: o.grep } : {}), maxPairs, signal: abort.signal, log: line => { console.log(line); } });
        if (o.json) writeFileSync(o.json, JSON.stringify(report, null, 2) + '\n');
        const count = (v: Verdict) => report.results.filter(r => r.verdict === v).length;
        console.log(`\n${count('confirmed')} confirmed, ${count('held')} held, ${count('timing-sensitive') + count('intermittent')} unstable, ${count('not-tested')} not tested.`);
        if (report.skippedPairs) console.log(`${report.skippedPairs} more pairs were skipped; raise --max-pairs to include them.`);
        if (report.remotePairs) console.log(`${report.remotePairs} pairs go to a non-local host and were left alone.`);
        process.exitCode = exitCode(report);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    });
}
