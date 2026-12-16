import { describe, expect, it } from 'vitest';
import { adjudicateCase } from '../../src/v2/domain/adjudicate.js';
import { gradeRun, GradingError, labelDigest, LabelSetSchema, wilson95, type LabelSet } from '../../src/v2/domain/grading.js';
import type { Attempt, Verdict } from '../../src/v2/domain/schemas.js';
import { attempt, DIGEST, fullRun, JOB, kase } from './fixtures.js';

const judge = (attempts: Attempt[]) => adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: kase, attempts, end: 'completed' });
const confirmed = judge(fullRun());
const clean = judge(fullRun({ treatment: () => attempt('treatment'), confirm: i => attempt('confirm-treatment', { pairIndex: i }) }));
const intermittent = judge(fullRun({ confirm: i => attempt('confirm-treatment', { violated: i !== 1, pairIndex: i }) }));
const inconclusive = judge([attempt('native'), attempt('control'), attempt('control', { violated: true })]);
const as = (caseId: string, v: Verdict): Verdict => ({ ...v, caseId });
const ASSERTION = confirmed.violatedAssertion as string;

const label = (caseId: string, expected: 'positive' | 'negative', extra: Record<string, unknown> = {}) =>
  ({ caseId, family: 'mealie', expected, labeller: 'outside-maintainer', integrator: 'person-a', ...(expected === 'positive' ? { assertion: ASSERTION } : {}), ...extra });
const freeze = (labels: unknown[]): [LabelSet, string] => {
  const set = LabelSetSchema.parse({ schemaVersion: 1, gradingVersion: 1, frozenAt: '2026-12-16T00:00:00Z', labels });
  return [set, labelDigest(set)];
};

describe('fixtures used by grading', () => {
  it('cover the dispositions they are named after', () => {
    expect([confirmed, clean, intermittent, inconclusive].map(v => v.disposition))
      .toEqual(['confirmed', 'no-violation-observed', 'intermittent', 'inconclusive']);
  });
});

describe('label freeze', () => {
  it('rejects self-labelling, a positive without its assertion and a counterpart of a non-positive', () => {
    const parse = (labels: unknown[]) => LabelSetSchema.safeParse({ schemaVersion: 1, gradingVersion: 1, frozenAt: '2026-12-16T00:00:00Z', labels }).success;
    expect(parse([label('a', 'positive', { labeller: 'Person-A', integrator: 'person-a' })])).toBe(false);
    expect(parse([{ ...label('a', 'positive'), assertion: undefined }])).toBe(false);
    expect(parse([label('a', 'negative'), label('b', 'negative', { counterpartOf: 'a' })])).toBe(false);
    expect(parse([label('a', 'positive'), label('a', 'negative')])).toBe(false);
  });

  it('refuses labels changed after freezing, verdicts for excluded or unlabelled cases, and duplicates', () => {
    const [set, digest] = freeze([label('a', 'positive'), label('x', 'negative', { excluded: { reason: 'outside envelope: uses POST' } })]);
    const edited = { ...set, labels: [{ ...set.labels[0], expected: 'negative', assertion: undefined }, set.labels[1]] };
    expect(() => gradeRun(edited, digest, [])).toThrow(GradingError);
    expect(() => gradeRun(set, digest, [as('x', clean)])).toThrow(/excluded/);
    expect(() => gradeRun(set, digest, [as('nope', clean)])).toThrow(/unlabelled/);
    expect(() => gradeRun(set, digest, [as('a', confirmed), as('a', confirmed)])).toThrow(/more than one/);
  });
});

describe('scorecard', () => {
  const [set, digest] = freeze([
    label('p-hit', 'positive'),
    label('p-wrong', 'positive', { assertion: 'some-other-contract' }),
    label('p-flaky', 'positive'),
    label('p-stuck', 'positive'),
    label('p-unrun', 'positive'),
    label('n-fixed', 'negative', { counterpartOf: 'p-hit' }),
    label('n-false', 'negative'),
    label('n-alert', 'negative'),
    label('n-abstain', 'negative', { counterpartOf: 'p-flaky' }),
    label('n-out', 'negative', { excluded: { reason: 'outside envelope: uses POST' } }),
  ]);
  const card = gradeRun(set, digest, [
    as('p-hit', confirmed), as('p-wrong', confirmed), as('p-flaky', intermittent), as('p-stuck', inconclusive),
    as('n-fixed', clean), as('n-false', confirmed), as('n-alert', intermittent), as('n-abstain', inconclusive),
  ]);
  const pick = (r: { num: number; den: number }) => [r.num, r.den];

  it('keeps every in-scope case in the denominator and lists exclusions separately', () => {
    expect(card.counts).toEqual({ positives: 5, negatives: 4, excluded: 1 });
    expect(card.excluded).toEqual([{ caseId: 'n-out', reason: 'outside envelope: uses POST' }]);
    expect(Object.fromEntries(card.cases.map(c => [c.caseId, c.outcome]))).toEqual({
      'p-hit': 'true-confirmed', 'p-wrong': 'wrong-contract', 'p-flaky': 'missed-evaluated', 'p-stuck': 'missed-abstained', 'p-unrun': 'missing',
      'n-fixed': 'clean', 'n-false': 'false-confirmed', 'n-alert': 'alert', 'n-abstain': 'abstained',
    });
  });

  it('computes each rate on its declared denominator', () => {
    expect(pick(card.endToEndRecall)).toEqual([1, 5]);
    expect(pick(card.conditionalRecall)).toEqual([1, 3]);
    expect(pick(card.falseConfirmationRate)).toEqual([1, 3]);
    expect(card.zeroFalseConfirmationUpperBound).toBeNull();
    expect(pick(card.precision)).toEqual([1, 3]);
    expect(pick(card.inconclusiveRate)).toEqual([3, 9]);
    expect(pick(card.fixedCounterparts)).toEqual([1, 2]);
    expect(card.suspectedAlerts).toBe(1);
    expect(card.funnel.stages.requested).toBe(8);
  });

  it('flags a family over the 20% cap', () => {
    expect(card.familyCapBreaches.map(b => [b.cohort, b.family])).toEqual([['positive', 'mealie'], ['negative', 'mealie']]);
  });
});

describe('statistics', () => {
  it('gives the zero-false-confirmation bound from Astra §6 for 150 clean negatives', () => {
    const labels = Array.from({ length: 150 }, (_, i) => label(`n-${i}`, 'negative', { family: `fam-${i % 15}` }));
    const [set, digest] = freeze(labels);
    const card = gradeRun(set, digest, labels.map(l => as(l.caseId, clean)));
    expect(card.zeroFalseConfirmationUpperBound).toBeCloseTo(0.0198, 4);
    expect(card.familyCapBreaches).toEqual([]);
  });

  it('computes a Wilson interval that stays inside [0, 1]', () => {
    expect(wilson95(0, 0)).toBeNull();
    const [lo, hi] = wilson95(9, 10) as [number, number];
    expect(lo).toBeCloseTo(0.596, 3);
    expect(hi).toBeCloseTo(0.982, 3);
    expect(wilson95(0, 5)?.[0]).toBe(0);
  });
});
