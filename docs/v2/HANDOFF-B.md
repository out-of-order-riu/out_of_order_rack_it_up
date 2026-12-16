# V2 handoff: Person B (evaluation and evidence)

**Branch:** `f-V2Evaluation` (local, not committed)
**Updated:** 16 Dec 2026

## Stage status

| Stage | Item | Status |
|---|---|---|
| 0 | Protocol, [protocol.md](protocol.md) | Done, draft for sign-off |
| 0 | Schemas, `src/v2/domain/schemas.ts` | Done, **awaiting Person A sign-off** |
| 0 | Failure codes, `src/v2/domain/failureCodes.ts` | Done (30 codes) |
| 0 | Harness: Mealie pair | Done: 3/3 on each side, see [harness README](../../harness/v2-ground-truth/README.md) |
| 0 | Harness: second, unrelated pair | **Open**: no candidate passed screening |
| 1 | Adjudicator, `src/v2/domain/adjudicate.ts` | Done |
| 1 | Invalid-control tests | Done |
| 1 | Evidence store, `src/v2/evidence/store.ts` | Done |
| 1 | Sanitized projection, `src/v2/projections/report.ts` | Done |

**Neither gate is passed.**
- **Stage 0** still needs Person A's signature on the schemas and the second pair.
- **Stage 1** also needs Person A's adapter and coordinator, run end to end against both pairs. Nothing here has seen a real adapter event yet; all adjudicator input so far is synthetic test data.

The Stage 1 code was written ahead of the Stage 0 sign-off because the user explicitly asked for it. If the signed schemas change, the adjudicator and its tests change with them.

## What Person A codes against

- **Event log:** one NDJSON line per event, matching `EventSchema`. `seq` starts at 0 with no gaps, and `t` never decreases. The log starts with `attempt-start` and ends with `attempt-end`.
  - `request.op` is the matched declared operation, or `null` if none matched.
  - Every `held`, `released`, `response`, `delivered` and `request-failed` event follows its `request`, with the same `ref` and `op`.
- **Render signal:** emitted as a `checkpoint` whose `name` is the case's `renderSignal`.
- **Attempt record:** matches `AttemptSchema`. Assertion results come from the runner's report (`test.assertions` are step titles `ooo:assert:<id>` with the prefix removed). `failedOutsideAssertions` is true when the test failed outside those steps.
- **Runner exit:** Playwright's exit 1 means the test failed, which is normal. Any other non-zero exit, a signal or no exit code at all is `WORKER_CRASHED`.
- **Order matters:** `adjudicateCase` needs the attempts in execution order, and the confirmation pairs must alternate (pair 0 runs its control first).
- **Storage:** use `openEvidenceStore(absoluteRoot)`, then `writeAttempt(attempt, meta)` with an increasing `sequence`, then `writeVerdict`. Evidence is write-once.
- **Display:** anything shown to a user goes through `projectCaseReport`.

## Commands and results (Node 24.15.0)

| Command | Result |
|---|---|
| `npx vitest run tests/v2` | 70/70 pass |
| `npm run lint` | clean |
| `npm run typecheck` | clean |
| `npm run build` | clean; emits `dist/v2/{domain,evidence,projections}` |
| `npx vitest run` (full root suite) | 299/300. The one failure, `tests/bindingsConfig.test.ts` (real-browser Paper & Grain bindings test), also fails on a clean `main` checkout (0032ebe), so it predates V2 work. It passed on 15 Dec; likely environmental. |
| Mealie harness, 4 runs × 3 trials | 3.31.0 reverse: stale 3/3. 3.32.0 reverse: correct 3/3. Forward: correct 3/3 on both. All 12 trials valid. |

## Known limits

- Unmatched requests are counted and shown, but whether one could affect the assertion is not judged automatically (protocol §5).
- First-attempt vs eventual success, and the `unevaluable` history comparison, need run history. They belong to Stage 2/3.
- The `TARGET_NOT_AUTHORIZED` and `UNSUPPORTED_RUNNER` checks belong to the coordinator and doctor (Person A). `supportCode` covers only the family and operation checks.
- The sanitizer is a pattern list ported from V1 and extended with emails, local paths and private IPs. The projection's allowlist is the real protection: raw paths, query values, commands and revisions are never copied.

## Next tasks for Person B

1. Find and label the second pair (criteria in the harness README), then add its harness.
2. Once Person A's adapter exists, run the end-to-end Stage 1 gate on both pairs together.
3. Stage 2: the SQLite ledger (`node:sqlite`), leases, interrupted-job handling, and the read-only MCP tool handlers.
