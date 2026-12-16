import { describe, expect, it } from 'vitest';
import { adjudicateCase, assessAttempt, funnel, type JobEnd } from '../../src/v2/domain/adjudicate.js';
import { VerdictSchema, type Attempt, type Case } from '../../src/v2/domain/schemas.js';
import { attempt, DIGEST, fullRun, JOB, kase, type Raw } from './fixtures.js';

const judge = (attempts: Attempt[], end: JobEnd = 'completed', c: Case = kase) =>
  adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: c, attempts, end });

describe('dispositions', () => {
  it('confirms only after a violating treatment, a passing sham and three violating confirmation pairs', () => {
    const v = judge(fullRun());
    expect(v.disposition).toBe('confirmed');
    expect(v.violatedAssertion).toBe('results-show-latest');
    expect(v.stoppedAt).toBeUndefined();
    expect(v.counts['confirm-treatment']).toEqual({ run: 3, valid: 3, violated: 3 });
    expect(VerdictSchema.safeParse(v).success).toBe(true);
  });

  it('reports no-violation-observed when the treatment passes (the fixed build)', () => {
    const v = judge([attempt('native'), attempt('control'), attempt('control'), attempt('control'), attempt('treatment')]);
    expect(v.disposition).toBe('no-violation-observed');
    expect(v.stoppedAt).toBe('confirmed');
  });

  it('is suspected, never confirmed, when the treatment fails outside a named assertion', () => {
    const t = attempt('treatment', { tweak: (_e, a) => { a.runner.exitCode = 1; a.test.status = 'failed'; a.test.failedOutsideAssertions = true; } });
    expect(judge(fullRun({ treatment: () => t })).disposition).toBe('suspected');
  });

  it('is timing-sensitive when the forward sham fails too', () => {
    const v = judge(fullRun({ sham: () => attempt('sham', { violated: true }) }));
    expect(v.disposition).toBe('timing-sensitive');
  });

  it('is intermittent when one confirmation treatment passes', () => {
    const v = judge(fullRun({ confirm: i => attempt('confirm-treatment', { violated: i !== 1, pairIndex: i }) }));
    expect(v.disposition).toBe('intermittent');
  });

  it('is inapplicable when the app itself aborts the earlier read', () => {
    const control = attempt('control', { tweak: e => e.map(x => (x.type === 'delivered' && x.ref === 'r1' ? { type: 'request-failed', ref: 'r1', op: 'search-a', reason: 'aborted-by-page' } : x)) });
    const v = judge([attempt('native'), control]);
    expect(v.disposition).toBe('inapplicable');
    expect(v.code).toBe('EARLIER_CANCELLED_BY_APP');
    expect(v.stoppedAt).toBe('control-valid');
  });
});

describe('invalid controls abstain with the right code and are never confirmed', () => {
  const defects: [string, string, (e: Raw[], a: Attempt) => unknown][] = [
    ['no overlap', 'NO_OVERLAP', e => {
      // The test waited for A's result: the adapter gave up waiting for B, released A, and only then B was issued.
      const A = { ref: 'r1', op: 'search-a' };
      const B = { ref: 'r2', op: 'search-b' };
      return [e[0] as Raw, { type: 'request', ...A, method: 'GET', path: '/api/recipes' }, { type: 'held', ...A },
        { type: 'released', ...A }, { type: 'delivered', ...A },
        { type: 'request', ...B, method: 'GET', path: '/api/recipes' }, { type: 'held', ...B }, { type: 'released', ...B },
        { type: 'delivered', ...B }, { type: 'checkpoint', name: 'later-rendered' }, e[e.length - 1] as Raw];
    }],
    ['lost response', 'LOST_RESPONSE', e => e.filter(x => !(x.type === 'delivered' && x.ref === 'r1'))],
    ['changed fixture', 'FIXTURE_DRIFT', (_e, a) => { a.fixture.revision = 'v3.32.0'; }],
    ['expired session', 'SESSION_EXPIRED', e => { e.splice(3, 0, { type: 'navigation', path: '/login/' }); }],
    ['no-op reverse', 'NOOP_TREATMENT', e => {
      const rel = (ref: string) => e.findIndex(x => x.type === 'released' && x.ref === ref);
      const del = (ref: string) => e.findIndex(x => x.type === 'delivered' && x.ref === ref);
      const [ra, da, rb, db] = [e[rel('r1')], e[del('r1')], e[rel('r2')], e[del('r2')]] as Raw[];
      // Forward delivery while the attempt claims to be a reverse.
      return e.filter(x => ![ra, da, rb, db].includes(x)).flatMap(x => (x.type === 'checkpoint' ? [ra, da, rb, db, x] : [x]));
    }],
  ];

  for (const [name, code, tweak] of defects) {
    it(`${name} in the treatment → inconclusive ${code}`, () => {
      const v = judge(fullRun({ treatment: () => attempt('treatment', { violated: true, tweak }) }));
      expect(v.disposition).toBe('inconclusive');
      expect(v.code).toBe(code);
      expect(v.stoppedAt).toBe('intervention-verified');
    });

    it(`${name} in a confirmation treatment → inconclusive ${code}, not confirmed`, () => {
      const v = judge(fullRun({ confirm: i => attempt('confirm-treatment', { violated: true, pairIndex: i, ...(i === 2 ? { tweak } : {}) }) }));
      expect(v.disposition).toBe('inconclusive');
      expect(v.code).toBe(code);
      expect(v.stoppedAt).toBe('evaluated');
    });
  }
});

describe('other stops', () => {
  it('a failing forward control blocks causal grading', () => {
    const v = judge([attempt('native'), attempt('control'), attempt('control', { violated: true })]);
    expect([v.disposition, v.code, v.stoppedAt]).toEqual(['inconclusive', 'CONTROL_FAILED', 'control-valid']);
  });

  it('a failing native run stops at reached', () => {
    expect(judge([attempt('native', { violated: true })]).code).toBe('NATIVE_FAILED');
  });

  it('a cancelled job is never a clean bill of health', () => {
    const v = judge([attempt('native'), attempt('control')], 'cancelled');
    expect([v.disposition, v.code, v.stoppedAt]).toEqual(['inconclusive', 'JOB_CANCELLED', 'control-valid']);
  });

  it('a completed job with missing attempts is a protocol bug, not an app result', () => {
    expect(judge([attempt('native'), attempt('control')]).code).toBe('PROTOCOL_INCOMPLETE');
  });

  it('a confirmation pair in the wrong order is a protocol bug', () => {
    const list = fullRun();
    const i = list.findIndex(a => a.role === 'confirm-control' && a.pairIndex === 0);
    [list[i], list[i + 1]] = [list[i + 1] as Attempt, list[i] as Attempt];
    expect(judge(list).code).toBe('PROTOCOL_INCOMPLETE');
  });

  it('unsupported families and write operations stop at supported', () => {
    expect(judge([], 'completed', { ...kase, family: 'write-race' }).code).toBe('UNSUPPORTED_FAMILY');
    const post = { ...kase, operations: kase.operations.map((o, i) => (i ? { ...o, method: 'POST' as const } : o)) };
    expect(judge([], 'completed', post).code).toBe('UNSUPPORTED_OPERATION');
  });

  it('an operation matched twice is ambiguous', () => {
    const control = attempt('control', { tweak: e => { e.splice(1, 0, { type: 'request', ref: 'r9', op: 'search-a', method: 'GET', path: '/api/recipes' }); } });
    expect(judge([attempt('native'), control]).code).toBe('OPERATION_AMBIGUOUS');
  });

  it('a gap in the event log invalidates the attempt', () => {
    const control = attempt('control');
    control.eventLog.events.splice(3, 1);
    expect(judge([attempt('native'), control]).code).toBe('EVENT_LOG_INVALID');
  });

  it('a later result not rendered before the earlier release is rejected', () => {
    const t = attempt('treatment', { violated: true, tweak: e => {
      const cp = e.findIndex(x => x.type === 'checkpoint');
      const [c] = e.splice(cp, 1);
      e.splice(e.length - 1, 0, c as Raw);
    } });
    expect(judge(fullRun({ treatment: () => t })).code).toBe('LATER_NOT_RENDERED');
  });

  it('a declared assertion that never ran is missing evidence, not a pass', () => {
    const control = attempt('control', { tweak: (_e, a) => { a.test.assertions = []; } });
    expect(judge([attempt('native'), control]).code).toBe('ASSERTION_NOT_REPORTED');
  });

  it('a deliberate login before the experiment is not an expired session', () => {
    const control = attempt('control', { tweak: e => { e.splice(1, 0, { type: 'navigation', path: '/login' }); } });
    const v = judge([attempt('native', { tweak: e => { e.splice(1, 0, { type: 'navigation', path: '/login' }); } }), control]);
    expect(v.code).toBe('PROTOCOL_INCOMPLETE'); // got past both attempts; only the missing controls stop it
  });

  it('a runner timeout is ATTEMPT_TIMEOUT, never an app hang', () => {
    const control = attempt('control', { tweak: (_e, a) => { a.runner.timedOut = true; a.runner.exitCode = null; } });
    expect(judge([attempt('native'), control]).code).toBe('ATTEMPT_TIMEOUT');
  });

  it('assessAttempt is pure: the same input gives the same answer', () => {
    const a = attempt('treatment', { violated: true });
    expect(assessAttempt(kase, a, 'v3.31.0')).toEqual(assessAttempt(kase, structuredClone(a), 'v3.31.0'));
  });
});

describe('funnel', () => {
  it('counts each case only at the stages it passed and records first-stop codes', () => {
    const verdicts = [
      judge(fullRun()),
      judge([attempt('native'), attempt('control'), attempt('control'), attempt('control'), attempt('treatment')]),
      judge([attempt('native'), attempt('control', { violated: true })]),
      judge([], 'completed', { ...kase, family: 'write-race' }),
    ];
    const f = funnel(verdicts);
    expect(f.stages).toEqual({ requested: 4, supported: 3, reached: 3, 'control-valid': 2, 'intervention-verified': 2, evaluated: 2, confirmed: 1 });
    expect(f.stops).toEqual({ CONTROL_FAILED: 1, UNSUPPORTED_FAMILY: 1 });
  });
});
