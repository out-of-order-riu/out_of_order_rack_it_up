# V2 handoff: Person B (evaluation and evidence)

**Branch:** work on `v2-eval` (Person A's integration branch), touching B-owned paths only.
**Updated:** 16 Dec 2026

## Status

Person B's code is written through Stage 3. **No gate is passed yet.** Each gate still needs Person A's work, or a team decision that only the team can make.

| Stage | B item | Status |
|---|---|---|
| 0 | Protocol, [protocol.md](protocol.md) | Done; amended (§5 session window, §6 fix verification) |
| 0 | Schemas and 30 failure codes | Done. A's adapter imports them unchanged; **sign-off is A's** |
| 0 | Harness: Mealie dialog pair | Done: 3/3 on each side |
| 0 | Harness: second, unrelated pair | **Open.** Six candidates screened, none fits ([README](../../harness/v2-ground-truth/README.md#the-second-pair-screening-so-far)) |
| 1 | Adjudicator, invalid-control tests, evidence store, sanitized projection | Done |
| 1 | Cross-check with A's adapter | Done: A's real event logs are valid under B's rules ([conformance](../../harness/v2-ground-truth/README.md#adapter-conformance-cross-check-with-person-as-adapter)) |
| 2 | SQLite ledger, `src/v2/ledger/ledger.ts` | Done |
| 2 | Leases, interrupted-job recovery | Done (in the ledger). Hard-kill mid-write verified: [ledger-crash.test.ts](../../tests/v2/ledger-crash.test.ts) |
| 2 | Read-only MCP tool handlers, `src/v2/mcp/tools.ts` | Done; transport is A's |
| 3 | Approval digest and grants, `src/v2/domain/approval.ts` | Done |
| 3 | History diff, `src/v2/domain/history.ts` | Done; fix-verification mode added to the adjudicator |
| 3 | Privacy tests on every projection | Done: report projection and all 8 MCP tools |
| 4 | Frozen metrics and grading rules, [evaluation.md](evaluation.md) and `src/v2/domain/grading.ts` | Done (grading version 1). No label set frozen yet |
| 5 | Versioning, retention and rollback policy, [operations.md](operations.md) | Draft; needs team sign-off |
| 4–5 | Sealed evaluation run, grading audit, rollback rehearsal | Blocked: needs a release candidate, outside maintainers and A's packaging |

## Review of A's adapter (`adapters/playwright`, `0.0.0-stage.0`)

**Contract conformance passes.** The adapter imports B's `EventSchema` and `OperationSchema` directly. Its real logs from `local.spec.ts` (all 5 roles) and `mealie.spec.ts` (native, control, treatment) pass `assessAttempt`.

**Needed before the Stage 1 gate (A's items):**
1. **Wrong Mealie flow.** `mealie.spec.ts` uses the home-page search, which is stale under reversal on 3.31.0 *and* 3.32.0 (3/3 each, independently checked). It is not a buggy/fixed pair. Switch the spec to the global search dialog: open it with `#input-v-0-4`, then type into `#arrow-search`. That is the flow the frozen label covers.
2. **No sham schedule.** The protocol's sham role (§3–4) can't run: the environment accepts only `native`, `forward` and `reverse`.
3. **No render signal.** In a reverse attempt, the earlier reply is released as soon as the later one is delivered. Add a way for the test to mark the later result as visible, emitted as `checkpoint` with the case's `renderSignal`. Until then, a case that declares `renderSignal` is always `LATER_NOT_RENDERED`.
4. **Timing fields ignored.** `timing.releaseGapMs` and `timing.pendingTimeoutMs` have no effect. If the later read is never issued, the attempt hangs until the test times out (`ATTEMPT_TIMEOUT`) instead of giving `NO_OVERLAP`.
5. **Repository imports.** The adapter imports `../../src/...` and `../../src/engine/scope.js`, so it isn't publishable on its own yet. Fine for the spike.

## What A's coordinator calls

| Moment | Call |
|---|---|
| Job start | `ledger.createJob({ project, planDigest, requestKey })` (dedup), then `store.writeCase(jobId, case)` before any attempt |
| Plan digest | `planDigest({ case, testFileSha256, configSha256, adapterVersion })`; check approval with `checkGrant(grant, { project, caseId, planDigest, origin, now })` |
| Fixture | `ledger.acquireLease`, then `heartbeat` while running, then `releaseLease(…, 'verified' \| 'failed')`. An expired lease or failed cleanup quarantines the fixture |
| Each attempt | `store.writeAttempt(attempt, meta)` and `ledger.recordAttempt(…)` with the same `sequence`; job state through `ledger.transition` |
| Case end | `adjudicateCase({ …, end: ledger.jobEnd(jobId), verifyFix })`, then `store.writeVerdict` and `ledger.recordVerdict` |
| Coordinator start | `ledger.recoverInterrupted()`; adjudicate those jobs with `end: 'interrupted'` |
| MCP / CLI / dashboard | `callTool(ctx, name, input)` from `src/v2/mcp/tools.ts`; reports via `projectCaseReport` |

## Commands and results (Node 24.15.0, 16 Dec 2026)

| Command | Result |
|---|---|
| `npx vitest run tests/v2` | 105/105 pass |
| `npx eslint src/v2 tests/v2`, `npm run typecheck`, `npm run build` | clean |
| Full root suite (`npx vitest run`) | 325/325 pass. `tests/bindingsConfig.test.ts` failed in earlier runs today, also on a clean `main`, while Docker containers were running. Treat it as timing-sensitive. |
| Mealie dialog harness | 3.31.0 reverse stale 3/3; 3.32.0 reverse correct 3/3; forward correct 3/3 on both |
| Mealie home-page harness | stale under reversal 3/3 on both versions |
| Adapter conformance | all attempts valid (see above) |

## Known limits

- Unmatched requests are counted and shown, but whether one could affect the assertion is not judged automatically.
- History comparison relies on the per-job case snapshots. Jobs run before snapshots existed can't be compared.
- First-attempt vs eventual success needs onboarding telemetry. That belongs to the Stage 4 evaluation, not here.
- The sanitizer is a pattern list. The real protection is the allowlist: raw paths, query values, commands, revisions and test file paths are never copied out.
- `node:sqlite` passes on Node 24.15 on Windows, including a hard kill mid-transaction. macOS and Linux packaging are not checked yet (with A).
- An older build refuses a newer ledger before changing it, and closes the file (this fix was found by the new test).

## Next for B

1. Second pair: the team picks one, or approves source builds of OpenMetadata `bef30f8^` and `bef30f8`. Write its label before running anything.
2. When A's coordinator exists, run the Stage 1 gate end to end on both pairs.
3. Stage 4: outside maintainers write a label set (`LabelSetSchema`). Freeze its digest, then grade with `gradeRun`.
4. Team sign-off on [operations.md](operations.md) §4; then a rollback rehearsal on each OS.
