/**
 * Locate the developer's own Playwright Test install and talk to it only through its CLI and JSON reporter.
 * OutOfOrder never loads the developer's tests in its own process.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Attempt, Case } from '../domain/schemas.js';
import { runProcess } from './process.js';

const CONFIG_NAMES = ['playwright.config.ts', 'playwright.config.mts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs'];

export interface RunnerLocation {
  /** Directory Playwright runs in: the config's directory, else the nearest package.json. */
  cwd: string;
  config: string | null;
  cli: string;
  version: string;
  /** The test file relative to `cwd`, POSIX separators. */
  testArg: string;
}

export type Located = { ok: true; runner: RunnerLocation } | { ok: false; code: 'TEST_NOT_FOUND' | 'UNSUPPORTED_RUNNER'; observation: string };

function within(root: string, file: string) {
  const rel = path.relative(root, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function locateRunner(root: string, c: Case): Located {
  const testFile = path.resolve(root, c.test.file);
  if (!within(root, testFile) || !existsSync(testFile)) return { ok: false, code: 'TEST_NOT_FOUND', observation: 'the declared test file does not exist' };
  let config: string | null = null;
  let pkgDir: string | null = null;
  for (let dir = path.dirname(testFile); within(root, dir); dir = path.dirname(dir)) {
    const found = CONFIG_NAMES.map(n => path.join(dir, n)).find(f => existsSync(f));
    if (found) { config = found; break; }
    pkgDir ??= existsSync(path.join(dir, 'package.json')) ? dir : null;
    if (dir === root) break;
  }
  const cwd = config ? path.dirname(config) : pkgDir ?? root;
  try {
    const pkgFile = createRequire(path.join(cwd, 'noop.js')).resolve('@playwright/test/package.json');
    const version = (JSON.parse(readFileSync(pkgFile, 'utf8')) as { version: string }).version;
    const cli = path.join(path.dirname(pkgFile), 'cli.js');
    return { ok: true, runner: { cwd, config, cli, version, testArg: path.relative(cwd, testFile).split(path.sep).join('/') } };
  } catch {
    return { ok: false, code: 'UNSUPPORTED_RUNNER', observation: '@playwright/test is not installed for this test file' };
  }
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** CLI arguments that select the case's test: its file, its exact title, and its project if declared. */
export function selectionArgs(runner: RunnerLocation, c: Case): string[] {
  return [runner.testArg, '--grep', `(^|\\s)${escapeRegex(c.test.title)}$`, ...(c.test.project ? ['--project', c.test.project] : [])];
}

interface JsonSpec { title: string; tests?: { projectName?: string }[] }
interface JsonSuite { specs?: JsonSpec[]; suites?: JsonSuite[] }
interface JsonStep { title: string; error?: unknown; steps?: JsonStep[] }
interface JsonResult { status: string; steps?: JsonStep[] }

function specsOf(suites: JsonSuite[] | undefined): JsonSpec[] {
  return (suites ?? []).flatMap(s => [...(s.specs ?? []), ...specsOf(s.suites)]);
}

export type Selection = { ok: true } | { ok: false; code: 'TEST_NOT_FOUND' | 'TEST_SELECTION_AMBIGUOUS' | 'UNSUPPORTED_RUNNER'; observation: string };

/** Ask Playwright which tests the selection matches. Exactly one test with exactly the declared title is required. */
export async function checkSelection(runner: RunnerLocation, c: Case, reportFile: string, timeoutMs: number): Promise<Selection> {
  const run = await runProcess([process.execPath, runner.cli, 'test', ...selectionArgs(runner, c), '--list', '--reporter=json'], {
    cwd: runner.cwd, timeoutMs, env: { ...cleanEnv(), PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile },
  });
  if (!existsSync(reportFile)) return { ok: false, code: 'UNSUPPORTED_RUNNER', observation: `playwright --list produced no report (exit ${String(run.exitCode)})` };
  const report = JSON.parse(readFileSync(reportFile, 'utf8')) as { suites?: JsonSuite[] };
  const tests = specsOf(report.suites).flatMap(s => (s.tests ?? []).map(() => s.title));
  if (tests.length === 0) return { ok: false, code: 'TEST_NOT_FOUND', observation: 'no test has the declared title' };
  if (tests.length > 1 || tests[0] !== c.test.title) return { ok: false, code: 'TEST_SELECTION_AMBIGUOUS', observation: `${tests.length} tests match the declared title` };
  return { ok: true };
}

/** Named assertion results and whether anything failed outside them, from Playwright's JSON report. */
export function readReport(file: string): Attempt['test'] {
  if (!existsSync(file)) return { status: 'not-run', assertions: [], failedOutsideAssertions: false };
  const report = JSON.parse(readFileSync(file, 'utf8')) as { suites?: JsonSuite[] };
  const results = specsOf(report.suites).flatMap(s => (s.tests ?? []) as { results?: JsonResult[] }[]).flatMap(t => t.results ?? []);
  if (results.length !== 1) return { status: results.length ? 'failed' : 'skipped', assertions: [], failedOutsideAssertions: results.length > 1 };
  const result = results[0] as JsonResult;
  const assertions: Attempt['test']['assertions'] = [];
  const walk = (steps: JsonStep[] | undefined) => {
    for (const st of steps ?? []) {
      if (st.title.startsWith('ooo:assert:') && assertions.length < 16) {
        const id = st.title.slice('ooo:assert:'.length);
        if (/^[a-z][a-z0-9-]{0,62}$/.test(id)) assertions.push({ id, status: st.error ? 'failed' : 'passed' });
      }
      walk(st.steps);
    }
  };
  walk(result.steps);
  const known = ['passed', 'failed', 'timedOut', 'interrupted', 'skipped'] as const;
  const status = (known as readonly string[]).includes(result.status) ? (result.status as (typeof known)[number]) : 'failed';
  return { status, assertions, failedOutsideAssertions: status === 'failed' && !assertions.some(a => a.status === 'failed') };
}

/** The environment for anything the coordinator starts: the user's, minus stale OutOfOrder settings. */
export function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('OUTOFORDER_') && k !== 'PLAYWRIGHT_JSON_OUTPUT_FILE'));
}
