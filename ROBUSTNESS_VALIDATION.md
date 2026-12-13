# Robustness validation

Branch: `feat/robustness-generalization`, based on `main` at `1ec9dab`. The final commit SHA is the head of the pull request.

## Files changed

- `src/engine/explorer.ts`: new exported `rankCandidates`; the explorer tries candidates in that order.
- `src/engine/runner.ts`: the first declared guided control may take up to 10 s to become visible (was 3 s). Later steps keep 3 s.
- `tests/fixtures/matrixServer.ts` (new): ten synthetic fixture patterns, each with `healthy` and `buggy` routes.
- `tests/robustness-matrix.test.ts` (new): 11 tests that run the real CLI against the fixtures.
- `tests/explorer.test.ts`: a deterministic ranking test.
- `ROBUSTNESS_VALIDATION.md` (new).

No deployment, release, Docker, website or package-metadata files were touched.

## Problems addressed

Both were reproduced as failing tests before the fix and pass after it.

1. **Discovery budget spent on inert controls.** The explorer tried controls in DOM order. With a small action budget, many buttons placed before a search input meant the input was never tried (fixture `buttons`, `maxActions: 5`: the input was not discovered). Text/search inputs and textareas are now ranked first. The sort is stable, so DOM order breaks ties. The action count is unchanged.
2. **Client-rendered controls.** A control created 4.5 s after load made a guided check fail with `control-not-visible` (fixture `slowroute`). The first guided control now gets a longer bounded wait.

Observed, not a product defect: on the healthy `loading` fixture the scanner confirmed `unhandled-failure`, because my first version of that page had no error handling. The scanner was correct and the fixture was fixed. This is not counted as a false positive.

## Audited, no change made

- Request identity and recurrence (workstream D): no change on this branch. A known blocker remains. Query values that change on every load (for example a random `seed`) make a request "nonrecurring", so reliability comparison is inconclusive with reason `nonrecurring-request`. That was observed on a real application, not in these fixtures. Ignoring such values is open as PR #6. **PR #6 makes `dashboard/test/latest-query.mjs` fail** (its "unstable timestamp stays inconclusive" case, run against PR #6's engine change) and CI does not run that script. It needs a decision before merge.
- Module independence (E): existing behavior verified by test 11 (see below). No change.
- Evidence privacy (F): existing dashboard export tests pass. No change.

## Intentionally not supported

POST forms, cross-origin forms, arbitrary selectors or scripts, Enter-to-submit searches, multi-step reviews, and authenticated runs from the dashboard UI. A POST form is reported `unsupported` and no `POST` or `/submit` request reached the fixture server (asserted).

## Safety boundaries

No change to authorization, loopback, read-only, GET-only or form checks. No new dependency. No AI is used by any test or result here.

## Commands and results

| Command | Result |
|---|---|
| `npm ci`, `npm --prefix dashboard ci`, `npm --prefix demo-app ci` | completed, 0 vulnerabilities reported for dashboard and demo-app. Root: `npm audit` notices only. |
| `npm run lint` | 0 errors |
| `npm run typecheck` | 0 errors |
| `npm run build` | ok |
| `npm test -- --no-file-parallelism` | 30 files, 227 passed, 0 failed, 0 skipped |
| `npm --prefix dashboard run build` | ok |
| `npm --prefix dashboard test` | 62 passed, 0 failed |
| `npm --prefix dashboard run test:browser` | 25 tests: 17 passed, 0 failed, 8 skipped |
| `npm --prefix demo-app run build` / `test` | ok / 22 passed, 0 failed |
| `node test/review-live.mjs` (in `dashboard`) | passed (review, local filter, detail text, wrong expectation, same-path bootstrap) |

The 8 skipped browser tests were skipped by the existing test file. I did not investigate why.

An earlier full run (before a clean reinstall) had 4 unrelated failures that passed when run alone. The final full run above had none. I did not find the cause.

## Fixture matrix (measured, `runs/robustness-metrics.json`)

Declared expectations are written from the user contract, not read back from the fixture.

| Pattern | Healthy | Buggy |
|---|---|---|
| 1 local filter, no request | workflow completed 3/3 | workflow inconclusive, `expected-visible-text-missing-or-different` |
| 2 debounced GET with cancellation | completed 3/3 | inconclusive, same reason |
| 3 overlapping GET, stale response last | reliability evaluated, 0 findings | reliability evaluated, 1 finding, reproduced 3/3 |
| 4 element replaced after render | completed 3/3 | inconclusive, same reason |
| 5 loading then result, request failure | evaluated, 0 findings | workflow completed, 1 `unhandled-failure` finding, 3/3 |
| 6 same-origin GET form | completed 3/3 | POST form: `unsupported`, nothing submitted |
| 7 accessibility | completed, 0 violations | completed, violations `button-name`, `image-alt`, `label` |
| 8 navigation-heavy (40 links) | input found among 41 actions, 1 async | n/a |
| 9 inert buttons first, 5-action budget | input found, 1 async | n/a |
| 10 control renders after 4.5 s | completed 3/3 | n/a |
| 11 module independence (`--axe`) | workflow completed, reliability not-requested, accessibility completed | workflow inconclusive, accessibility still completed |

## Metrics from this suite

- Guided runs attempted: 15. Replayed 3/3 with the declared expectation: 10. Not replayed: 5 (3 wrong-behavior `inconclusive`, 1 `unsupported`, 1 `inconclusive` with `--axe`). The 3 `inconclusive` pages are the buggy filter, debounce and replace fixtures; the buggy filter is run twice.
- Reliability comparisons completed: 4 (overlap and loading, healthy and buggy). Confirmed findings: 2, both on the buggy counterparts. Confirmed findings on healthy counterparts: 0 of 2.
- Functional defects: 3 detected as `inconclusive` with a specific reason. The engine does not call these confirmed findings. Accessibility defects: 3 rules detected.
- Baseline: the matrix did not exist before. Only cases 9 and 10 were run against the unmodified engine; both failed there. No other before/after comparison exists, so no improvement percentage is claimed.

## Not validated

- No real open-source application was tested on this branch.
- The dashboard review screen was exercised only by the existing `review-live.mjs`, not against the new fixtures.
- Hosted CI status is reported in the pull request.
