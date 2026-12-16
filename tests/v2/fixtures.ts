import { ROLE_SCHEDULE, type AdapterEvent, type Attempt, type Case } from '../../src/v2/domain/schemas.js';
import type { AttemptRole } from '../../src/v2/domain/failureCodes.js';

/** Shared V2 test fixtures: a two-read search case and a builder for protocol-shaped attempts. */
export const DIGEST = 'b'.repeat(64);
export const JOB = 'job-00000001';
export const kase: Case = {
  id: 'search-latest',
  test: { file: 'tests/search.spec.ts', title: 'search shows latest query' },
  family: 'read-pair-reorder',
  operations: [
    { id: 'search-a', method: 'GET', path: '/api/recipes', query: { search: 'apple' } },
    { id: 'search-b', method: 'GET', path: '/api/recipes', query: { search: 'banana' } },
  ],
  pair: { earlier: 'search-a', later: 'search-b' },
  assertions: ['results-show-latest'],
  renderSignal: 'later-rendered',
  session: { loginPath: '/login' },
  fixture: { reset: ['reset'], ready: ['ready'], cleanup: ['cleanup'] },
  timing: { attemptDeadlineMs: 60_000, pendingTimeoutMs: 5_000, releaseGapMs: 250 },
  budget: { controls: 3, confirmations: 3 },
};

export type Raw = { type: string } & Record<string, unknown>;
let counter = 0;

/** A clean attempt of the given role; `tweak` edits the raw events or the record to create one defect. */
export function attempt(role: AttemptRole, opts: { violated?: boolean; pairIndex?: number; tweak?: (e: Raw[], a: Attempt) => unknown } = {}): Attempt {
  const attemptId = `attempt-${String(++counter).padStart(4, '0')}`;
  const schedule = ROLE_SCHEDULE[role];
  const A = { ref: 'r1', op: 'search-a' };
  const B = { ref: 'r2', op: 'search-b' };
  let raw: Raw[] = [{ type: 'attempt-start', role, schedule, adapterVersion: '0.0.0', runnerVersion: '1.65.2', browserVersion: 'chromium' }];
  if (schedule === 'native') {
    raw.push({ type: 'request', ...A, method: 'GET', path: '/api/recipes' }, { type: 'request', ...B, method: 'GET', path: '/api/recipes' },
      { type: 'delivered', ...A }, { type: 'delivered', ...B });
  } else {
    raw.push({ type: 'request', ...A, method: 'GET', path: '/api/recipes' }, { type: 'held', ...A },
      { type: 'request', ...B, method: 'GET', path: '/api/recipes' }, { type: 'held', ...B });
    if (schedule === 'reverse') {
      raw.push({ type: 'released', ...B }, { type: 'delivered', ...B }, { type: 'checkpoint', name: 'later-rendered' },
        { type: 'released', ...A }, { type: 'delivered', ...A });
    } else {
      raw.push({ type: 'released', ...A }, { type: 'delivered', ...A }, { type: 'released', ...B }, { type: 'delivered', ...B },
        { type: 'checkpoint', name: 'later-rendered' });
    }
  }
  raw.push({ type: 'attempt-end' });
  const violated = opts.violated ?? false;
  const a = {
    schemaVersion: 1, attemptId, jobId: JOB, caseId: kase.id, planDigest: DIGEST, role, schedule,
    ...(opts.pairIndex !== undefined ? { pairIndex: opts.pairIndex } : {}),
    startedAt: '2026-12-16T10:00:00.000Z', durationMs: 3000,
    fixture: { reset: 'ok', ready: 'ok', cleanup: 'ok', revision: 'v3.31.0' },
    runner: { exitCode: violated ? 1 : 0, signal: null, timedOut: false, cancelled: false },
    test: { status: violated ? 'failed' : 'passed', assertions: [{ id: 'results-show-latest', status: violated ? 'failed' : 'passed' }], failedOutsideAssertions: false },
    eventLog: { status: 'ok', events: [] as AdapterEvent[] },
  } as Attempt;
  const tweaked = opts.tweak?.(raw, a);
  if (Array.isArray(tweaked)) raw = tweaked as Raw[];
  a.eventLog.events = raw.map((e, seq) => ({ schemaVersion: 1, attemptId, seq, t: seq * 10, ...e })) as AdapterEvent[];
  return a;
}

/** The full protocol sequence for a buggy app: treatment and every confirm-treatment violate. */
export function fullRun(overrides: Partial<Record<'treatment' | 'sham' | 'confirm', (i: number) => Attempt>> = {}) {
  const list = [attempt('native'), attempt('control'), attempt('control'), attempt('control'),
    overrides.treatment?.(0) ?? attempt('treatment', { violated: true }),
    overrides.sham?.(0) ?? attempt('sham')];
  for (let i = 0; i < 3; i++) {
    const t = overrides.confirm?.(i) ?? attempt('confirm-treatment', { violated: true, pairIndex: i });
    const c = attempt('confirm-control', { pairIndex: i });
    list.push(...(i % 2 === 0 ? [c, t] : [t, c]));
  }
  return list;
}

/** A fix-verification run, with the sham omitted because the first treatment passed. */
export function fixedRun(violatedPair?: number) {
  return fullRun({
    treatment: () => attempt('treatment'),
    confirm: i => attempt('confirm-treatment', { pairIndex: i, violated: i === violatedPair }),
  }).filter(a => a.role !== 'sham');
}
