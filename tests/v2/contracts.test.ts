import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { FAILURE_CODES, FAILURE_CODE_IDS, ATTEMPT_ROLES, stageFor, type FailureCode } from '../../src/v2/domain/failureCodes.js';
import {
  AttemptSchema, EventSchema, ManifestSchema, VerdictSchema, canTransition, JOB_STATES, TERMINAL_JOB_STATES, type Verdict,
} from '../../src/v2/domain/schemas.js';

const searchCase = {
  id: 'search-latest',
  test: { file: 'tests/search.spec.ts', title: 'search shows latest query' },
  family: 'read-pair-reorder',
  operations: [
    { id: 'search-a', method: 'GET', path: '/api/recipes', query: { search: 'apple' } },
    { id: 'search-b', method: 'GET', path: '/api/recipes', query: { search: 'banana' } },
  ],
  pair: { earlier: 'search-a', later: 'search-b' },
  assertions: ['results-show-latest'],
  session: { loginPath: '/login' },
  fixture: { reset: ['npm', 'run', 'db:reset'], ready: ['node', 'scripts/ready.mjs'], cleanup: ['npm', 'run', 'db:stop'] },
  timing: { attemptDeadlineMs: 60_000, pendingTimeoutMs: 5_000, releaseGapMs: 250 },
  budget: { controls: 3, confirmations: 3 },
};
const manifest = { schemaVersion: 1, project: 'mealie', target: { origin: 'http://127.0.0.1:9919' }, cases: [searchCase] };
const clone = <T>(v: T): T => structuredClone(v);
/** Index that must exist; fails loudly instead of using a non-null assertion. */
const at = <T>(items: T[], i: number): T => { const v = items[i]; if (v === undefined) throw new Error(`no item ${i}`); return v; };

const ID = 'attempt-0001';
const base = { schemaVersion: 1, attemptId: ID };
const events = [
  { ...base, seq: 0, t: 0, type: 'attempt-start', role: 'control', schedule: 'forward', adapterVersion: '0.0.0', runnerVersion: '1.65.2', browserVersion: 'chromium 140' },
  { ...base, seq: 1, t: 5, type: 'request', ref: 'r1', op: 'search-a', method: 'GET', path: '/api/recipes' },
  { ...base, seq: 2, t: 6, type: 'held', ref: 'r1', op: 'search-a' },
  { ...base, seq: 3, t: 20, type: 'request', ref: 'r2', op: 'search-b', method: 'GET', path: '/api/recipes' },
  { ...base, seq: 4, t: 21, type: 'held', ref: 'r2', op: 'search-b' },
  { ...base, seq: 5, t: 30, type: 'released', ref: 'r1', op: 'search-a' },
  { ...base, seq: 6, t: 31, type: 'delivered', ref: 'r1', op: 'search-a' },
  { ...base, seq: 7, t: 280, type: 'released', ref: 'r2', op: 'search-b' },
  { ...base, seq: 8, t: 281, type: 'delivered', ref: 'r2', op: 'search-b' },
  { ...base, seq: 9, t: 400, type: 'attempt-end' },
];
const attempt = {
  schemaVersion: 1, attemptId: ID, jobId: 'job-00000001', caseId: 'search-latest', planDigest: 'a'.repeat(64),
  role: 'control', schedule: 'forward', startedAt: '2026-12-16T10:00:00.000Z', durationMs: 4200,
  fixture: { reset: 'ok', ready: 'ok', cleanup: 'ok', revision: 'mealie-v3.31.0' },
  runner: { exitCode: 0, signal: null, timedOut: false, cancelled: false },
  test: { status: 'passed', assertions: [{ id: 'results-show-latest', status: 'passed' }], failedOutsideAssertions: false },
  eventLog: { status: 'ok', events },
};
const confirmedVerdict: Verdict = {
  schemaVersion: 1, protocolVersion: 1, jobId: 'job-00000001', caseId: 'search-latest', planDigest: 'a'.repeat(64),
  disposition: 'confirmed', violatedAssertion: 'results-show-latest',
  counts: {
    native: { run: 1, valid: 1, violated: 0 }, control: { run: 3, valid: 3, violated: 0 }, treatment: { run: 1, valid: 1, violated: 1 },
    sham: { run: 1, valid: 1, violated: 0 }, 'confirm-control': { run: 3, valid: 3, violated: 0 }, 'confirm-treatment': { run: 3, valid: 3, violated: 3 },
  },
  unmatchedRequests: 0, attemptIds: [ID],
};

describe('manifest schema', () => {
  it('accepts a well-formed read-pair case', () => {
    expect(ManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('rejects unknown fields, so typos never pass silently', () => {
    const m = clone(manifest) as Record<string, unknown>;
    m.origin = 'http://example.com';
    expect(ManifestSchema.safeParse(m).success).toBe(false);
  });

  it.each([
    ['budget below the protocol minimum', (c: typeof searchCase) => { c.budget.controls = 2; }],
    ['pair naming an undeclared operation', (c: typeof searchCase) => { c.pair.later = 'search-z'; }],
    ['pair naming the same operation twice', (c: typeof searchCase) => { c.pair.later = 'search-a'; }],
    ['duplicate operation IDs', (c: typeof searchCase) => { at(c.operations, 1).id = 'search-a'; }],
    ['no named assertion', (c: typeof searchCase) => { c.assertions = []; }],
    ['path traversal in test file', (c: typeof searchCase) => { c.test.file = '../outside.spec.ts'; }],
    ['absolute Windows test path', (c: typeof searchCase) => { c.test.file = 'C:/x/a.spec.ts'; }],
    ['shell string instead of argv', (c: typeof searchCase) => { (c.fixture as Record<string, unknown>).reset = 'npm run db:reset && rm -rf /'; }],
    ['control characters in the test title', (c: typeof searchCase) => { c.test.title = 'search\nshows'; }],
    ['origin inside the operation path', (c: typeof searchCase) => { at(c.operations, 0).path = 'http://127.0.0.1/api'; }],
  ])('rejects %s', (_name, mutate) => {
    const m = clone(manifest);
    mutate(at(m.cases, 0));
    expect(ManifestSchema.safeParse(m).success).toBe(false);
  });

  it('keeps unsupported-but-well-formed cases parseable so they surface as UNSUPPORTED_*', () => {
    const m = clone(manifest);
    at(at(m.cases, 0).operations, 0).method = 'POST';
    at(m.cases, 0).family = 'write-race';
    expect(ManifestSchema.safeParse(m).success).toBe(true);
  });
});

describe('adapter event and attempt schemas', () => {
  it('accepts a forward control attempt', () => {
    expect(AttemptSchema.safeParse(attempt).success).toBe(true);
  });

  it('rejects an event with a URL in place of a request reference', () => {
    expect(EventSchema.safeParse({ ...base, seq: 1, t: 1, type: 'held', ref: 'http://x/y', op: 'search-a' }).success).toBe(false);
  });

  it('rejects unknown event types and fields', () => {
    expect(EventSchema.safeParse({ ...base, seq: 1, t: 1, type: 'body', text: 'secret' }).success).toBe(false);
    expect(EventSchema.safeParse({ ...base, seq: 1, t: 1, type: 'attempt-end', body: 'secret' }).success).toBe(false);
  });

  it('rejects a role running the wrong schedule', () => {
    expect(AttemptSchema.safeParse({ ...attempt, role: 'treatment' }).success).toBe(false);
  });

  it('requires pairIndex exactly for confirmation roles', () => {
    expect(AttemptSchema.safeParse({ ...attempt, role: 'confirm-control' }).success).toBe(false);
    expect(AttemptSchema.safeParse({ ...attempt, role: 'confirm-control', pairIndex: 0 }).success).toBe(true);
    expect(AttemptSchema.safeParse({ ...attempt, pairIndex: 0 }).success).toBe(false);
  });

  it('rejects events that belong to another attempt', () => {
    const mixed = clone(attempt);
    at(mixed.eventLog.events, 3).attemptId = 'attempt-9999';
    expect(AttemptSchema.safeParse(mixed).success).toBe(false);
  });
});

describe('verdict schema', () => {
  it('accepts a fully supported confirmed verdict', () => {
    expect(VerdictSchema.safeParse(confirmedVerdict).success).toBe(true);
  });

  it('refuses confirmed with fewer than three violating confirmations', () => {
    const v = clone(confirmedVerdict);
    v.counts['confirm-treatment'] = { run: 3, valid: 3, violated: 2 };
    expect(VerdictSchema.safeParse(v).success).toBe(false);
  });

  it('refuses confirmed when any control violated', () => {
    const v = clone(confirmedVerdict);
    v.counts.control = { run: 3, valid: 3, violated: 1 };
    expect(VerdictSchema.safeParse(v).success).toBe(false);
  });

  it('requires a code for inconclusive and forbids one for confirmed', () => {
    const { violatedAssertion: _drop, ...rest } = confirmedVerdict;
    const inconclusive = { ...rest, disposition: 'inconclusive', stoppedAt: 'intervention-verified', counts: { ...rest.counts } };
    expect(VerdictSchema.safeParse(inconclusive).success).toBe(false);
    expect(VerdictSchema.safeParse({ ...inconclusive, code: 'NO_OVERLAP' }).success).toBe(true);
    expect(VerdictSchema.safeParse({ ...confirmedVerdict, code: 'NO_OVERLAP' }).success).toBe(false);
  });

  it('refuses a code whose disposition does not match', () => {
    const v = { ...confirmedVerdict, disposition: 'inconclusive', code: 'EARLIER_CANCELLED_BY_APP', stoppedAt: 'control-valid' };
    delete (v as Partial<Verdict>).violatedAssertion;
    expect(VerdictSchema.safeParse(v).success).toBe(false);
  });

  it('counts never exceed the attempts that ran', () => {
    const v = clone(confirmedVerdict);
    v.counts.sham = { run: 1, valid: 2, violated: 0 };
    expect(VerdictSchema.safeParse(v).success).toBe(false);
  });
});

describe('failure code registry', () => {
  const required: FailureCode[] = ['OPERATION_AMBIGUOUS', 'CONTROL_FAILED', 'FIXTURE_DRIFT', 'NO_OVERLAP', 'SESSION_EXPIRED', 'LOST_RESPONSE', 'NOOP_TREATMENT'];

  it('contains every code the Stage 0 brief requires', () => {
    for (const code of required) expect(FAILURE_CODE_IDS).toContain(code);
  });

  it('gives every code a condition and a remedy', () => {
    for (const code of FAILURE_CODE_IDS) {
      expect(FAILURE_CODES[code].condition.length, code).toBeGreaterThan(10);
      expect(FAILURE_CODES[code].remedy.length, code).toBeGreaterThan(10);
    }
  });

  it('is documented in the protocol, and the protocol names no unknown code', () => {
    const protocol = readFileSync(new URL('../../docs/v2/protocol.md', import.meta.url), 'utf8');
    const named = new Set(protocol.match(/`[A-Z][A-Z_]{4,}`/g)?.map(s => s.slice(1, -1)));
    for (const code of named) expect(FAILURE_CODE_IDS, `protocol names ${code}`).toContain(code);
  });

  it('resolves attempt codes by role and refuses to guess', () => {
    expect(stageFor('NO_OVERLAP', { role: 'treatment' })).toBe('intervention-verified');
    expect(stageFor('NO_OVERLAP', { role: 'native' })).toBe('reached');
    expect(stageFor('MANIFEST_INVALID')).toBe('supported');
    expect(() => stageFor('NO_OVERLAP')).toThrow();
    expect(() => stageFor('JOB_CANCELLED')).toThrow();
    expect(stageFor('JOB_CANCELLED', { pending: 'control-valid' })).toBe('control-valid');
    expect(ATTEMPT_ROLES.length).toBe(6);
  });
});

describe('job state machine', () => {
  it('moves forward only and completes only from finalizing', () => {
    expect(canTransition('queued', 'preparing')).toBe(true);
    expect(canTransition('control', 'finalizing')).toBe(true);
    expect(canTransition('treatment', 'control')).toBe(false);
    expect(canTransition('control', 'completed')).toBe(false);
    expect(canTransition('finalizing', 'completed')).toBe(true);
  });

  it('allows failure, cancellation and interruption from every live state, and nothing from terminal states', () => {
    for (const from of JOB_STATES) {
      for (const to of ['failed', 'cancelled', 'interrupted'] as const) {
        expect(canTransition(from, to)).toBe(!TERMINAL_JOB_STATES.includes(from));
      }
      if (TERMINAL_JOB_STATES.includes(from)) for (const to of JOB_STATES) expect(canTransition(from, to)).toBe(false);
    }
  });
});
