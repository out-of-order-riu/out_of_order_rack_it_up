# OutOfOrder V2: evaluation, frozen metrics and grading (grading version 1)

Owner: Person B. This document is frozen per release candidate, together with `protocol.md` §9 and the label set. The grading rules in this file are implemented in `src/v2/domain/grading.ts` and tested in `tests/v2/grading.test.ts`. If the code and this document disagree, that is a bug: fix both and bump `GRADING_VERSION`.

All targets below are **proposed gates** (Astra §6, Addendum §5). No V2 performance has been measured.

## 1. Freeze procedure (before any release-candidate run)

1. Outside maintainers write the label set: one label per case. It follows `LabelSetSchema` and covers family, expected outcome, the broken assertion for positives, the counterpart for fixed negatives, the labeller, the integrator, and any pre-run exclusion.
2. The schema refuses a label whose labeller is the case's integrator. It also refuses a positive without its assertion, and a counterpart that is not a labelled positive.
3. Record four things in the release-candidate record: `labelDigest(set)`, the commit of this file and `grading.ts`, the supported envelope (`protocol.md` §2) and the budgets (`CaseSchema` defaults).
4. Seal the label file: give it to the evaluator, but not to engine authors, until the run ends.
5. The run uses `gradeRun(labels, frozenDigest, verdicts)`. It refuses all of the following:
   - labels that changed after freezing (digest mismatch);
   - a verdict for an excluded case (post-hoc exclusion);
   - a verdict for an unlabelled case;
   - two verdicts for one case.

## 2. How a verdict is graded

One verdict per case. Each in-scope case stays in its denominator whatever happens. A missing verdict is graded as `missing`, never as a pass.

| Label | Verdict disposition | Outcome |
|---|---|---|
| positive | confirmed, `violatedAssertion` = labelled assertion | `true-confirmed` |
| positive | confirmed, a different assertion | `wrong-contract`: missed for recall, wrong for precision. A different genuine defect earns no credit for the seeded one. |
| positive | intermittent, timing-sensitive, suspected, no-violation-observed | `missed-evaluated` |
| positive | inconclusive, inapplicable | `missed-abstained` |
| negative | confirmed | `false-confirmed` |
| negative | no-violation-observed | `clean` |
| negative | intermittent, timing-sensitive, suspected | `alert` (counted and published, not a false confirmation) |
| negative | inconclusive, inapplicable | `abstained` (not an evaluated negative) |
| any | no verdict | `missing` |

## 3. Frozen metrics

Each rate is reported as `num/den` with a Wilson 95% interval. Raw counts are published beside every rate.

| Scorecard field | Numerator / denominator | Gate |
|---|---|---|
| `endToEndRecall` | true-confirmed / all in-scope positives | ≥ 80% |
| `conditionalRecall` | true-confirmed / positives with an evaluated verdict (true-confirmed + wrong-contract + missed-evaluated) | ≥ 90% |
| `falseConfirmationRate` | false-confirmed / evaluated negatives (false-confirmed + clean + alert) | 0 over ≥ 150 distinct negatives |
| `zeroFalseConfirmationUpperBound` | 1 − 0.05^(1/n), only when there are zero false confirmations | reported (≈ 1.98% at n = 150); never marketed as a guarantee |
| `precision` | true-confirmed / all confirmations | ≥ 95% |
| `inconclusiveRate` | (inconclusive + missing) / in-scope cases | ≤ 10% |
| `fixedCounterparts` | counterparts graded clean / all labelled counterparts | ≥ 95% |
| `suspectedAlerts` | negatives graded alert | published |
| `familyCapBreaches` | families over 20% of a cohort | must be empty, or the corpus breaks the freeze |
| `funnel` | `funnel(verdicts)`: per-stage counts and stop codes | published |

Corpus size gates: ≥ 12 held-out application families, ≥ 50 distinct paired defect workflows, ≥ 150 distinct verified negatives (fixed counterparts included). If the corpus is smaller, the release stays a preview and the counts are disclosed.

These are **not** computed by `gradeRun`; they come from operations and must be measured separately:
- reach on first setup (≥ 90%);
- clean replay (≥ 98% over ten fresh control attempts per workflow);
- intervention fidelity (≥ 95%);
- independent reproduction (≥ 90%);
- onboarding (≥ 24/30 in 30 minutes);
- beta (≥ 10 teams, ≥ 7 repeat users, ≥ 5 useful findings);
- cancellation p95 (< 10 s over 100 forced cancellations);
- portability.

## 4. Stop rules (predeclared)

Any of these stops the evaluation and blocks release, whatever the scorecard says:
- execution against a target outside the declared scope;
- a privacy failure (an export containing anything outside the projection allowlist);
- a `confirmed` verdict without the attempt receipts that `VerdictSchema` requires;
- an orphan worker left after a job ends.

## 5. Reporting

- Report micro rates and per-application macro rates. Add an application-cluster bootstrap as a sensitivity check.
- Repeated attempts are nested observations. Report cases, not attempts, as the unit.
- Publish the full flow table: requested, excluded with reasons (unsupported demand), every funnel stage, and every stop code.
- A case debugged against tool output moves to the regression set; a case from the sealed reserve replaces it.

## 6. Status (16 Dec 2026)

- Grading code and tests exist.
- No label set has been frozen yet. Only the Mealie calibration case is labelled (`harness/v2-ground-truth/README.md`), and that is an open calibration case, not a held-out case.
- The held-out set needs outside maintainers (plan §10). Until then V2 is labelled a preview.
