# OutOfOrder V2 experiment protocol

**Protocol version:** 1 (draft for Stage 0 sign-off)
**Status:** Written before any V2 results exist. A change after sign-off needs a new protocol version, the reason for the change, and the agreement of both owners. Gates are never relaxed after seeing results.
**Machine-readable contracts:** `src/v2/domain/schemas.ts` and `src/v2/domain/failureCodes.ts`. If this document and the code disagree, that is a bug; fix whichever one is wrong before running anything.

## 1. What one experiment claims

For one named case, one experiment can claim only the following. Under the declared fixture, delivering the **earlier** read's response after the **later** read's response breaks a **named developer assertion**. The same assertion holds when the responses are delivered in the forward order.

It says nothing about workflows, schedules or assertions that were not tested. A passing baseline is an observation, not proof of correct behaviour. Three agreeing repetitions show repeatability. They are not independent defect samples and not an error probability.

## 2. Supported envelope (version 1)

A case is **supported** only if all of the following hold. Anything else stops at the `supported` funnel stage with a typed code.

| Requirement | Code if not met |
|---|---|
| The manifest validates against the manifest schema. | `MANIFEST_INVALID` |
| The schedule family is `read-pair-reorder`. | `UNSUPPORTED_FAMILY` |
| There are exactly two declared operations, each using a read-only method (`GET` or `HEAD`). | `UNSUPPORTED_OPERATION` |
| At least one named assertion (`ooo:assert:<id>` step) is declared. | `MANIFEST_INVALID` |
| The target origin is loopback, and the developer has authorized it outside the repository. | `TARGET_NOT_AUTHORIZED` |
| The runner is Playwright Test with Chromium, in the version range the adapter publishes. | `UNSUPPORTED_RUNNER` |

Writes, other browsers, other runners, service-worker-dependent flows, compound schedules, adaptive search and minimization are all out of the envelope in version 1.

## 3. Attempt roles and schedules

Every attempt starts from a fresh fixture: `reset`, then `ready`. Each attempt runs in its own runner invocation with retries disabled and one worker. Each attempt has exactly one role.

| Role | Schedule | What the adapter does |
|---|---|---|
| `native` | `native` | Nothing beyond observing. No routing. The test must pass. |
| `control` | `forward` | Hold the earlier read A until it is pending, trigger B, confirm overlap, release A, then B. |
| `treatment` | `reverse` | As for the control, but release B, then A. Where a render signal for B is declared, it must be observed before A is released. |
| `sham` | `sham` | Forward order with the same hold durations as the treatment. It isolates delay sensitivity from ordering. |
| `confirm-control` | `forward` | A control inside a confirmation pair. |
| `confirm-treatment` | `reverse` | A treatment inside a confirmation pair. |

## 4. Sequence and stopping rules

The budget fixes the counts before the run starts: `controls ≥ 3` and `confirmations ≥ 3`. Nothing is retried, so a case runs at most `1 + controls + 2 + 2 × confirmations` attempts. A per-attempt deadline and a job deadline bound the time. None of these can change during a job.

1. **Native.** Run once. If the test fails or the attempt is invalid, stop with `NATIVE_FAILED` or the attempt's own code.
2. **Controls.** Run `controls` forward controls. Every one must be valid and must pass every named assertion. A failed control stops causal grading with `CONTROL_FAILED`. An invalid control stops with its own code. A control is never replaced or retried away.
3. **Treatment.** Run one treatment.
   - **Invalid:** stop with its code.
   - **Valid and passing:** the disposition is `no-violation-observed`, with counts.
   - **Valid and violating:** continue to step 4.
4. **Sham.** Run one sham. If the sham fails in any way (a named assertion or a failure outside one), the disposition is `timing-sensitive`, and the case is never reported as an ordering finding.
5. **Confirmation.** Run `confirmations` pairs, each a confirm-control plus a confirm-treatment. The order inside each pair alternates (control first, then treatment first, and so on), with a fresh reset for every attempt.
   - **All controls valid and passing, and all treatments valid and violating the same assertion:** `confirmed`.
   - **All attempts valid, but at least one treatment passed:** `intermittent`.
   - **Any confirmation attempt invalid:** stop with that attempt's code. The disposition is `inconclusive`, and the violating attempts stay on record.
   - **Any confirm-control that does not pass:** `inconclusive` with `CONTROL_FAILED`, stopped at `evaluated`.
   - A confirm-treatment that fails a *different* assertion, or fails outside one, counts as not repeating the violation: `intermittent` at best.
   - Pairs that are missing, malformed or in the wrong order give `PROTOCOL_INCOMPLETE`. That is an OutOfOrder bug, never an app result.
6. **Unnamed failure.** A treatment whose test failed outside any declared assertion step, for example an exception or a timeout inside the test body, is `suspected`. It is never confirmed and never scored.
7. **Inapplicable.** If the application itself cancelled the earlier read during a control (the adapter observed an abort of A that it did not initiate), reversal does not apply. The disposition is `inapplicable` with `EARLIER_CANCELLED_BY_APP`. Cancellation needs its own contract if it should be tested.

Every attempt that ran, valid or not, is kept in the record and counted in the funnel. Nothing is resampled to replace a failure.

## 5. Attempt validity

An attempt is **valid** only if every check below passes. The first check that fails gives the attempt's code.

| Check | Code |
|---|---|
| Fixture reset succeeded. | `FIXTURE_RESET_FAILED` |
| Fixture ready check succeeded. | `FIXTURE_NOT_READY` |
| The fixture revision equals the revision observed on the case's first attempt (and the declared revision, when the manifest declares one). | `FIXTURE_DRIFT` |
| No navigation reached the declared login path after the first declared read was issued. A test that logs in on purpose before the experiment is fine. | `SESSION_EXPIRED` |
| The runner and the test finished within their deadlines. A runner timeout is never an application hang. | `ATTEMPT_TIMEOUT` |
| The runner exited with 0 or 1 (Playwright's test-failed exit), with no signal, and the test ran. A skipped test gives `TEST_NOT_FOUND`. | `WORKER_CRASHED` / `TEST_NOT_FOUND` |
| The event log parses, its sequence numbers start at 0 and increase by 1, and it has one start and one end event. | `EVENT_LOG_INVALID` |
| Exactly one request matched each declared operation. | `OPERATION_NOT_OBSERVED` / `OPERATION_AMBIGUOUS` |
| Every held response was released and delivered, and no matched request failed. | `LOST_RESPONSE` |
| B was issued before A was delivered (overlap). | `NO_OVERLAP` |
| The recorded release order matches the schedule, and the browser delivery order matches the release order. | `NOOP_TREATMENT` (reverse) / `SCHEDULE_NOT_APPLIED` (forward or sham) |
| Where a render signal for B is declared, it was observed before A was released (reverse only). | `LATER_NOT_RENDERED` |
| Fixture cleanup succeeded. When it fails, the fixture is quarantined and the attempt is invalid. | `FIXTURE_CLEANUP_FAILED` |
| Every declared assertion was reported as passed or failed. A failure outside the named assertions makes the outcome an *unnamed failure* instead. | `ASSERTION_NOT_REPORTED` |

The application aborting the earlier read is checked together with delivery. It makes the case `inapplicable` (`EARLIER_CANCELLED_BY_APP`), not invalid. Overlap and schedule checks apply only to instrumented attempts. A native attempt has no holds, so it only has to reach and deliver both reads.

A request that matches no declared operation is recorded and shown, but it does not invalidate the attempt by itself. If it can affect the assertion and cannot be classified, the case abstains. In version 1 that judgment is not automated, so unmatched requests are listed in the verdict for a human to review.

## 6. Dispositions

| Disposition | Meaning | Scored? |
|---|---|---|
| `confirmed` | §4 step 5 met in full | Yes |
| `intermittent` | Violation observed, not in every valid treatment | No, reported separately |
| `timing-sensitive` | The sham violated too, so delay alone breaks the assertion | No, reported separately |
| `suspected` | The test failed outside a named assertion | No |
| `no-violation-observed` | All attempts valid and all assertions passed, reported with counts | Counts as a negative only for this case and schedule |
| `inapplicable` | The application cancelled the earlier read | No |
| `inconclusive` | A prerequisite, validity check or operation failed; always carries a code | No; counts against reach and yield |

**Fix verification.** When a case already has a confirmed finding, the job runs in fix-verification mode. A passing first treatment does not end the case. The sham is skipped, because no violation needs attributing, and the confirmation pairs run anyway.
- Every treatment valid and passing gives `no-violation-observed`.
- Any violation gives `intermittent`: the defect is still there.

Fix verification uses the same plan version and at least the original number of treatments. "No longer reproduced" requires that many valid, comparable treatments. A finding whose assertion, test or coverage changed is **unevaluable**, never fixed. Unevaluable is a history-comparison result, defined in a later protocol version.

## 7. Failure funnel

Every requested case reports how far it got through the stages below. Each count includes only cases that passed the earlier stages.

`requested → supported → reached → control-valid → intervention-verified → evaluated → confirmed`

| Stage | A case passes this stage when |
|---|---|
| supported | It is inside the §2 envelope. |
| reached | The native attempt is valid and reached both declared operations. |
| control-valid | Every control is valid and passing. |
| intervention-verified | The first treatment is valid; its reverse order is independently recorded. |
| evaluated | The disposition is `confirmed`, `intermittent`, `timing-sensitive`, `suspected` or `no-violation-observed`. (`inapplicable` stops at `control-valid`.) |
| confirmed | The disposition is `confirmed`. |

Case-level codes have a fixed stage. Attempt-level codes take their stage from the role of the attempt that failed: `native` → reached, `control` → control-valid, `treatment` → intervention-verified, `sham` and `confirm-*` → evaluated. Job-level codes (cancelled, interrupted, deadline) take the stage the job had not yet passed.

A case that stops records the first stage it did not pass, a stable code from `failureCodes.ts`, the observed fact, the remedy and the evidence reference. Report first-attempt success and eventual success (after configuration changes) separately. Report unsupported demand separately from in-scope cases. Never drop setup failures from the denominator.

## 8. State machines

**Job state** is operational and says nothing about the application:

```
queued → preparing → control → treatment → confirming → finalizing → completed
any non-terminal state → failed | cancelled | interrupted
```

`completed`, `failed`, `cancelled` and `interrupted` are terminal. A job can skip forward. For example, it goes `control → finalizing` when a control fails, or `treatment → finalizing` when there is no violation. It can never move backwards.

**Case verdict** is separate. A `completed` job can hold `inconclusive` cases. A `cancelled`, `interrupted` or `failed` job yields `inconclusive` with `JOB_CANCELLED`, `JOB_INTERRUPTED` or `JOB_DEADLINE_EXCEEDED` for every case without a final disposition. A `completed` job whose record is missing required attempts yields `PROTOCOL_INCOMPLETE`. It never yields `no-violation-observed`. On restart after an interruption, unfinished attempts are marked interrupted, the fixture is quarantined, and the job is not resumed mid-pair.

## 9. Labels, evaluation and exclusion policy

- Case labels (expected positive or negative, the broken contract, the expected assertion) are frozen and stored before any tool output exists for that case. The labeller is never the person who integrated the case.
- The supported envelope, budgets, grading rules and this exclusion policy are frozen per release candidate before evaluation.
- **Exclusion is allowed only before running**, and only for a written reason that applies to the case regardless of results, for example "outside envelope: uses POST". Excluded cases are listed with their reasons and reported as unsupported demand.
- **No post-hoc exclusion.** A case that was run stays in the denominator, whatever happened. Invalid attempts are never replaced.
- Repeated attempts are nested observations of one case, never independent negatives or positives.
- A case that was debugged against tool output moves to the regression set, and a fresh case replaces it in the held-out set.
- Report raw counts beside every rate.

## 10. Evidence each attempt must keep

Every attempt keeps the following:
- attempt ID, job ID, case ID, role, pair index and plan digest;
- the fixture reset, ready and cleanup results and the observed revision;
- the runner exit (code, signal, timeout, cancellation);
- start time and duration;
- the event log (schema in `schemas.ts`);
- the named assertion results;
- test status.

Raw payloads, DOM, screenshots and traces are off by default. Missing evidence stays missing. It never becomes a pass.
