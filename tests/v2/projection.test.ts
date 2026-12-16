import { describe, expect, it } from 'vitest';
import { adjudicateCase } from '../../src/v2/domain/adjudicate.js';
import type { Case, Verdict } from '../../src/v2/domain/schemas.js';
import { projectCaseReport } from '../../src/v2/projections/report.js';
import { attempt, DIGEST, fullRun, JOB, kase } from './fixtures.js';

// Seeded sensitive values. None of them may appear in any projection.
const SECRETS = [
  'Bearer abcdef123456', 'sk_live_ABCDEFGH12345', 'ghp_aaaaaaaaaaaaaaaaaaaaaaaa', 'alice@example.com',
  'C:\\Users\\alice\\fixture', '/home/alice/app', 'hunter2', 'eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.c2lnbmF0dXJl', '10.0.0.42',
  'apple-secret-query', 'v3.31.0-private-rev', 'reset-secret-cmd', '/api/users/alice-private',
];

const seededCase: Case = {
  ...kase,
  test: { ...kase.test, title: 'search alice@example.com Bearer abcdef123456' },
  operations: [
    { ...kase.operations[0] as Case['operations'][number], query: { search: 'apple-secret-query' } },
    kase.operations[1] as Case['operations'][number],
  ],
  fixture: { reset: ['reset-secret-cmd', 'password=hunter2'], ready: ['ready'], cleanup: ['cleanup'] },
};

function seededAttempts() {
  return fullRun().map(a => {
    a.fixture.revision = 'v3.31.0-private-rev';
    for (const e of a.eventLog.events) if (e.type === 'request') e.path = '/api/users/alice-private?token=hunter2';
    return a;
  });
}

describe('report projection', () => {
  it('never contains seeded secrets, paths, query values, commands or revisions', () => {
    const attempts = seededAttempts();
    const confirmed = adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: seededCase, attempts, end: 'completed' });
    const leaky: Verdict = {
      ...adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: seededCase, attempts: attempts.slice(0, 2), end: 'completed' }),
      evidence: { attemptId: 'attempt-0001', observation: `token=hunter2 at C:\\Users\\alice\\fixture by alice@example.com via 10.0.0.42 ${SECRETS[1]} ${SECRETS[7]}` },
    };
    for (const verdict of [confirmed, leaky]) {
      const json = JSON.stringify(projectCaseReport(seededCase, verdict, attempts));
      for (const secret of SECRETS) expect(json, secret).not.toContain(secret);
    }
  });

  it('keeps what a reader needs: disposition, scoring, the stop and its remedy', () => {
    const attempts = seededAttempts();
    const confirmed = projectCaseReport(seededCase, adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: seededCase, attempts, end: 'completed' }), attempts);
    expect(confirmed).toMatchObject({ disposition: 'confirmed', scored: true, violatedAssertion: 'results-show-latest', stop: null });
    expect(confirmed.attempts).toHaveLength(attempts.length);
    expect(confirmed.operations.map(o => o.role)).toEqual(['earlier', 'later']);

    const control = attempt('control', { violated: true });
    const stopped = projectCaseReport(kase, adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: kase, attempts: [attempt('native'), control], end: 'completed' }), [control]);
    expect(stopped.scored).toBe(false);
    expect(stopped.stop?.code).toBe('CONTROL_FAILED');
    expect(stopped.stop?.remedy.length).toBeGreaterThan(10);
  });

  it('agrees with the adjudicator on which attempts were invalid', () => {
    const t = attempt('treatment', { violated: true, tweak: (_e, a) => { a.fixture.revision = 'other'; } });
    const attempts = [attempt('native'), attempt('control'), attempt('control'), attempt('control'), t];
    const report = projectCaseReport(kase, adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: kase, attempts, end: 'completed' }), attempts);
    expect(report.stop?.code).toBe('FIXTURE_DRIFT');
    expect(report.attempts.find(a => a.attemptId === t.attemptId)).toMatchObject({ valid: false, code: 'FIXTURE_DRIFT' });
  });

  it('keeps the report shape when private text has no recognizable secret pattern', () => {
    const attempts = seededAttempts();
    const snapshot = { ...seededCase, test: { ...seededCase.test, title: 'private search title phrase' } };
    const verdict = adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: snapshot, attempts, end: 'completed' });
    const report = projectCaseReport(snapshot, verdict, attempts);
    expect(report.testTitle).toBe(snapshot.id);
    expect(report.operations.every(op => op.path === '')).toBe(true);
    expect(JSON.stringify(report)).not.toContain(snapshot.test.title);
  });
});
