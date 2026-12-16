import { describe, expect, it } from 'vitest';
import { adjudicateCase } from '../../src/v2/domain/adjudicate.js';
import { canonicalJson, checkGrant, contractDigest, planDigest, type Grant } from '../../src/v2/domain/approval.js';
import { compareRuns } from '../../src/v2/domain/history.js';
import type { Attempt, Case, Verdict } from '../../src/v2/domain/schemas.js';
import { attempt, DIGEST, fullRun, JOB, kase } from './fixtures.js';

const judge = (attempts: Attempt[], opts: { verifyFix?: boolean; c?: Case } = {}) =>
  adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: opts.c ?? kase, attempts, end: 'completed', ...(opts.verifyFix ? { verifyFix: true } : {}) });

/** A fixed build in fix-verification mode: the treatment and all confirmation treatments pass. */
function fixedRun(violatedPair?: number) {
  const list = [attempt('native'), attempt('control'), attempt('control'), attempt('control'), attempt('treatment')];
  for (let i = 0; i < 3; i++) {
    const c = attempt('confirm-control', { pairIndex: i });
    const t = attempt('confirm-treatment', { pairIndex: i, violated: i === violatedPair });
    list.push(...(i % 2 === 0 ? [c, t] : [t, c]));
  }
  return list;
}

describe('fix verification', () => {
  it('needs every confirmation treatment to pass, not just the first', () => {
    const v = judge(fixedRun(), { verifyFix: true });
    expect(v.disposition).toBe('no-violation-observed');
    expect(v.counts.treatment.valid + v.counts['confirm-treatment'].valid).toBe(4);
  });

  it('reports a violation during verification as intermittent: the defect is still there', () => {
    const v = judge(fixedRun(1), { verifyFix: true });
    expect([v.disposition, v.violatedAssertion]).toEqual(['intermittent', 'results-show-latest']);
  });

  it('is incomplete when verification stops after one treatment', () => {
    expect(judge(fixedRun().slice(0, 5), { verifyFix: true }).code).toBe('PROTOCOL_INCOMPLETE');
  });
});

describe('run comparison', () => {
  const confirmed: Verdict = judge(fullRun());
  const verified: Verdict = judge(fixedRun(), { verifyFix: true });
  const quick: Verdict = judge(fixedRun().slice(0, 5));

  it('calls a fix absent only with enough comparable passing treatments', () => {
    expect(compareRuns([{ case: kase, verdict: confirmed }], [{ case: kase, verdict: verified }])[0]).toMatchObject({ status: 'absent' });
    const short = compareRuns([{ case: kase, verdict: confirmed }], [{ case: kase, verdict: quick }])[0];
    expect(short?.status).toBe('unevaluable');
    expect(short?.reason).toMatch(/only 1 valid/);
  });

  it('never treats a changed assertion, a missing case or an inconclusive rerun as fixed', () => {
    const changed: Case = { ...kase, assertions: ['something-else'] };
    const stopped = judge([attempt('native'), attempt('control', { violated: true })]);
    const rows = [
      compareRuns([{ case: kase, verdict: confirmed }], [{ case: changed, verdict: { ...verified } }])[0],
      compareRuns([{ case: kase, verdict: confirmed }], [])[0],
      compareRuns([{ case: kase, verdict: confirmed }], [{ case: kase, verdict: stopped }])[0],
    ];
    expect(rows.map(r => r?.status)).toEqual(['unevaluable', 'unevaluable', 'unevaluable']);
  });

  it('tracks new and persistent findings, and ignores timing-only changes to the case', () => {
    const slower: Case = { ...kase, timing: { ...kase.timing, attemptDeadlineMs: 90_000 } };
    expect(compareRuns([{ case: kase, verdict: quick }], [{ case: kase, verdict: confirmed }])[0]?.status).toBe('new');
    expect(compareRuns([{ case: kase, verdict: confirmed }], [{ case: slower, verdict: confirmed }])[0]?.status).toBe('persistent');
    expect(compareRuns([{ case: kase, verdict: quick }], [{ case: kase, verdict: quick }])[0]?.status).toBe('none');
  });
});

describe('plan digest and grants', () => {
  const inputs = { case: kase, testFileSha256: 'c'.repeat(64), configSha256: 'd'.repeat(64), adapterVersion: '0.0.0' };
  const digest = planDigest(inputs);
  const grant: Grant = {
    schemaVersion: 1, grantId: 'grant-0001', project: 'mealie', caseId: kase.id, planDigest: digest,
    origin: 'http://127.0.0.1:9919', grantedAt: '2026-12-16T00:00:00.000Z', expiresAt: '2026-12-23T00:00:00.000Z',
  };
  const want = { project: 'mealie', caseId: kase.id, planDigest: digest, origin: 'http://127.0.0.1:9919', now: new Date('2026-12-17T00:00:00Z') };

  it('is stable under key order and changes with any input', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    expect(planDigest({ ...inputs, case: JSON.parse(JSON.stringify(kase)) as Case })).toBe(digest);
    expect(planDigest({ ...inputs, testFileSha256: 'e'.repeat(64) })).not.toBe(digest);
    expect(planDigest({ ...inputs, adapterVersion: '0.0.1' })).not.toBe(digest);
    expect(contractDigest({ ...kase, budget: { controls: 5, confirmations: 3 } })).toBe(contractDigest(kase));
  });

  it('accepts a grant only for exactly this plan, case, origin and time', () => {
    expect(checkGrant(grant, want)).toEqual({ ok: true });
    expect(checkGrant(grant, { ...want, planDigest: planDigest({ ...inputs, testFileSha256: 'e'.repeat(64) }) })).toEqual({ ok: false, reason: 'plan-changed' });
    expect(checkGrant(grant, { ...want, origin: 'http://127.0.0.1:9918' })).toEqual({ ok: false, reason: 'wrong-origin' });
    expect(checkGrant(grant, { ...want, now: new Date('2026-12-24T00:00:00Z') })).toEqual({ ok: false, reason: 'expired' });
    expect(checkGrant(grant, { ...want, caseId: 'other-case' })).toEqual({ ok: false, reason: 'wrong-case' });
  });

  it('refuses grants for non-loopback origins and overlong grants', () => {
    expect(checkGrant({ ...grant, origin: 'http://example.com' }, { ...want, origin: 'http://example.com' })).toEqual({ ok: false, reason: 'invalid' });
    expect(checkGrant({ ...grant, origin: 'http://127.0.0.1.evil.test' }, want)).toEqual({ ok: false, reason: 'invalid' });
    expect(checkGrant({ ...grant, expiresAt: '2027-06-01T00:00:00.000Z' }, want)).toEqual({ ok: false, reason: 'invalid' });
  });
});
