/**
 * Frozen grading rules (docs/v2/evaluation.md). A label set is written and digested before any tool
 * output exists for its cases; `gradeRun` turns that label set plus one verdict per case into the
 * scorecard's raw counts. Changing anything here bumps GRADING_VERSION and voids earlier freezes.
 */
import { z } from 'zod';
import { funnel, type Funnel } from './adjudicate.js';
import { canonicalJson, sha256Hex } from './approval.js';
import { Slug, Text, type Verdict } from './schemas.js';

export const GRADING_VERSION = 1;
/** Astra §6: no application family may exceed 20% of a cohort. */
export const FAMILY_CAP = 0.2;

const LabelSchema = z.strictObject({
  caseId: Slug,
  /** Application family, forks included; the held-out split is by family, never by route. */
  family: Slug,
  expected: z.enum(['positive', 'negative']),
  /** Positives: the named assertion the defect breaks. Credit needs this exact contract. */
  assertion: Slug.optional(),
  /** Negatives: the positive case this is the fixed counterpart of. */
  counterpartOf: Slug.optional(),
  labeller: Text(80),
  integrator: Text(80),
  /** Set only before running, for a reason that holds whatever the results would be. */
  excluded: z.strictObject({ reason: Text(300) }).optional(),
});

export const LabelSetSchema = z.strictObject({
  schemaVersion: z.literal(1),
  gradingVersion: z.literal(GRADING_VERSION),
  frozenAt: z.iso.datetime(),
  labels: z.array(LabelSchema).min(1).max(5000),
}).superRefine((set, ctx) => {
  const byId = new Map<string, z.infer<typeof LabelSchema>>();
  set.labels.forEach((l, i) => {
    const at = (field: string, message: string) => { ctx.addIssue({ code: 'custom', path: ['labels', i, field], message }); };
    if (byId.has(l.caseId)) at('caseId', `duplicate label for ${l.caseId}`);
    byId.set(l.caseId, l);
    if (l.labeller.trim().toLowerCase() === l.integrator.trim().toLowerCase()) at('labeller', 'the labeller must not be the person who integrated the case');
    if ((l.expected === 'positive') !== (l.assertion !== undefined)) at('assertion', 'assertion is required for positives and forbidden for negatives');
    if (l.expected === 'positive' && l.counterpartOf !== undefined) at('counterpartOf', 'only negatives can be fixed counterparts');
  });
  set.labels.forEach((l, i) => {
    if (l.counterpartOf !== undefined && byId.get(l.counterpartOf)?.expected !== 'positive')
      ctx.addIssue({ code: 'custom', path: ['labels', i, 'counterpartOf'], message: `${l.counterpartOf} is not a labelled positive` });
  });
});
export type LabelSet = z.infer<typeof LabelSetSchema>;

/** The digest recorded when labels are frozen. Grading refuses a label set that does not match it. */
export const labelDigest = (set: LabelSet) => sha256Hex(canonicalJson(set));

export type PositiveOutcome = 'true-confirmed' | 'wrong-contract' | 'missed-evaluated' | 'missed-abstained' | 'missing';
export type NegativeOutcome = 'false-confirmed' | 'clean' | 'alert' | 'abstained' | 'missing';
export interface GradedCase { caseId: string; family: string; expected: 'positive' | 'negative'; outcome: PositiveOutcome | NegativeOutcome; disposition: Verdict['disposition'] | null }

export interface Rate { num: number; den: number; value: number | null; wilson95: [number, number] | null }

export interface Scorecard {
  gradingVersion: number;
  labelDigest: string;
  cases: GradedCase[];
  excluded: { caseId: string; reason: string }[];
  counts: { positives: number; negatives: number; excluded: number };
  /** True confirmations over every known positive; unreached, intermittent and inconclusive count as missed. */
  endToEndRecall: Rate;
  /** True confirmations over positives with a valid evaluated verdict. */
  conditionalRecall: Rate;
  /** Confirmed negatives over evaluated negatives. Abstentions are not in the denominator. */
  falseConfirmationRate: Rate;
  /** One-sided 95% upper bound, reported only when there are zero false confirmations. */
  zeroFalseConfirmationUpperBound: number | null;
  /** Correct confirmations over all confirmations (one verdict per case, so already deduplicated). */
  precision: Rate;
  /** In-scope cases with no valid verdict: inconclusive or missing. */
  inconclusiveRate: Rate;
  /** Fixed counterparts evaluated with no violation; missing trials never count as fixes. */
  fixedCounterparts: Rate;
  /** Negatives that ended intermittent, timing-sensitive or suspected. */
  suspectedAlerts: number;
  /** Families over FAMILY_CAP of a cohort. Any entry means the corpus breaks the freeze. */
  familyCapBreaches: { cohort: 'positive' | 'negative'; family: string; share: number }[];
  funnel: Funnel;
}

export class GradingError extends Error {}

export function wilson95(num: number, den: number): [number, number] | null {
  if (den === 0) return null;
  const z = 1.959964, p = num / den, z2 = z * z;
  const centre = (p + z2 / (2 * den)) / (1 + z2 / den);
  const half = (z / (1 + z2 / den)) * Math.sqrt((p * (1 - p)) / den + z2 / (4 * den * den));
  return [num === 0 ? 0 : centre - half, num === den ? 1 : centre + half];
}
const rate = (num: number, den: number): Rate => ({ num, den, value: den ? num / den : null, wilson95: wilson95(num, den) });

const EVALUATED = new Set<Verdict['disposition']>(['confirmed', 'intermittent', 'timing-sensitive', 'suspected', 'no-violation-observed']);

function gradePositive(assertion: string | undefined, v: Verdict | undefined): PositiveOutcome {
  if (!v) return 'missing';
  if (v.disposition === 'confirmed') return v.violatedAssertion === assertion ? 'true-confirmed' : 'wrong-contract';
  return EVALUATED.has(v.disposition) ? 'missed-evaluated' : 'missed-abstained';
}

function gradeNegative(v: Verdict | undefined): NegativeOutcome {
  if (!v) return 'missing';
  if (v.disposition === 'confirmed') return 'false-confirmed';
  if (v.disposition === 'no-violation-observed') return 'clean';
  return EVALUATED.has(v.disposition) ? 'alert' : 'abstained';
}

/**
 * Grade one evaluation run. `frozenDigest` is the digest recorded at freeze time; a mismatch means the
 * labels changed after freezing and the run cannot be graded. Every in-scope case stays in the denominator.
 */
export function gradeRun(rawLabels: unknown, frozenDigest: string, verdicts: Verdict[]): Scorecard {
  const set = LabelSetSchema.parse(rawLabels);
  const digest = labelDigest(set);
  if (digest !== frozenDigest) throw new GradingError('label set does not match its frozen digest');

  const labels = new Map(set.labels.map(l => [l.caseId, l]));
  const byCase = new Map<string, Verdict>();
  for (const v of verdicts) {
    const l = labels.get(v.caseId);
    if (!l) throw new GradingError(`verdict for unlabelled case ${v.caseId}`);
    if (l.excluded) throw new GradingError(`case ${v.caseId} was excluded but has a verdict: exclusion is allowed only before running`);
    if (byCase.has(v.caseId)) throw new GradingError(`more than one verdict for ${v.caseId}`);
    byCase.set(v.caseId, v);
  }

  const inScope = set.labels.filter(l => !l.excluded);
  const cases: GradedCase[] = inScope.map(l => {
    const v = byCase.get(l.caseId);
    return { caseId: l.caseId, family: l.family, expected: l.expected, disposition: v?.disposition ?? null, outcome: l.expected === 'positive' ? gradePositive(l.assertion, v) : gradeNegative(v) };
  });
  const count = (expected: GradedCase['expected'], ...outcomes: GradedCase['outcome'][]) => cases.filter(c => c.expected === expected && outcomes.includes(c.outcome)).length;
  const positives = cases.filter(c => c.expected === 'positive').length;
  const negatives = cases.length - positives;

  const tp = count('positive', 'true-confirmed');
  const wrong = count('positive', 'wrong-contract');
  const fp = count('negative', 'false-confirmed');
  const evaluatedNegatives = count('negative', 'false-confirmed', 'clean', 'alert');
  const noValidVerdict = cases.filter(c => c.disposition === null || c.disposition === 'inconclusive').length;

  const counterparts = inScope.filter(l => l.counterpartOf !== undefined);
  const cleanCounterparts = counterparts.filter(l => gradeNegative(byCase.get(l.caseId)) === 'clean').length;

  const familyCapBreaches: Scorecard['familyCapBreaches'] = [];
  for (const cohort of ['positive', 'negative'] as const) {
    const members = cases.filter(c => c.expected === cohort);
    const perFamily = new Map<string, number>();
    for (const c of members) perFamily.set(c.family, (perFamily.get(c.family) ?? 0) + 1);
    for (const [family, n] of perFamily) if (n / members.length > FAMILY_CAP) familyCapBreaches.push({ cohort, family, share: n / members.length });
  }

  return {
    gradingVersion: GRADING_VERSION,
    labelDigest: digest,
    cases,
    excluded: set.labels.flatMap(l => (l.excluded ? [{ caseId: l.caseId, reason: l.excluded.reason }] : [])),
    counts: { positives, negatives, excluded: set.labels.length - inScope.length },
    endToEndRecall: rate(tp, positives),
    conditionalRecall: rate(tp, count('positive', 'true-confirmed', 'wrong-contract', 'missed-evaluated')),
    falseConfirmationRate: rate(fp, evaluatedNegatives),
    zeroFalseConfirmationUpperBound: fp === 0 && evaluatedNegatives > 0 ? 1 - 0.05 ** (1 / evaluatedNegatives) : null,
    precision: rate(tp, tp + wrong + fp),
    inconclusiveRate: rate(noValidVerdict, cases.length),
    fixedCounterparts: rate(cleanCounterparts, counterparts.length),
    suspectedAlerts: count('negative', 'alert'),
    familyCapBreaches,
    funnel: funnel([...byCase.values()]),
  };
}
