# V2 handoff: Person B (evaluation and evidence)

> **Historical snapshot (16 Dec 2026).** Preserved for provenance. See [mcp-compatibility.md](mcp-compatibility.md) and [BENCHMARK.md](../BENCHMARK.md) for current integration and benchmark summaries.

**Branch:** `v2-eval`. B-owned paths only, except one adapter fix that B's control case found (see HANDOFF-A).
**Updated:** 16 Dec 2026

## Status

**Everything B can do locally is done.** The remaining items need things one person on one Windows machine can't supply:
- outside maintainers;
- a second real buggy/fixed pair (a team choice);
- a release candidate to roll back;
- a Mac.

| Stage | B item | Status |
|---|---|---|
| 0 | Protocol, [protocol.md](protocol.md) | Done; amended (§5 session window, §6 fix verification) |
| 0 | Schemas and 30 failure codes | Done. A's adapter and coordinator use them unchanged |
| 0 | Harness: Mealie dialog pair | Done. Through the full coordinator: 3.31.0 confirmed, 3.32.0 no-violation-observed |
| 0 | Harness: second, unrelated pair | **Open: team decision.** Six candidates screened, none fits ([README](../../harness/v2-ground-truth/README.md#the-second-pair-screening-so-far)) |
| 1 | Adjudicator, evidence store, sanitized projection | Done |
| 1 | Stage 1 gate, end to end | Done on the Mealie pair and the local pair (see HANDOFF-A) |
| 2 | SQLite ledger, leases, recovery, hard-kill test | Done on Windows and Linux |
| 2 | Read-only MCP tool handlers | Done; served over stdio and the dashboard by A |
| 3 | Approval digest and grants, history diff, fix verification, privacy tests | Done |
| 4 | Frozen metrics and grading, [evaluation.md](evaluation.md), `src/v2/domain/grading.ts` | Done (grading version 1) |
| 4 | **Calibration label set and scorecard** | Done: 8 labels frozen, all 8 verdicts as expected. **Calibration only, not held-out** |
| 4 | Held-out evaluation by outside maintainers | Blocked: needs outside maintainers |
| 5 | Versioning, retention and rollback policy, [operations.md](operations.md) | Draft; needs team sign-off |
| 5 | Rollback rehearsal | Blocked: needs a published release candidate to roll back from |

## Calibration (Stage 4 dry run)

- **Labels:** [labels/calibration-v1.json](../../harness/v2-ground-truth/labels/calibration-v1.json), digest `3958aeda…a407e3cd0a`. Written before the four controls existed.
  - Its `frozenAt` field says 13:30 UTC; the real time is 13:01:34 UTC. That's a typo, kept because a fix would change the digest.
- **Cases:**
  - two positives: Mealie 3.31, local buggy;
  - two fixed counterparts: Mealie 3.32, local fixed;
  - four negative controls, one per abstention or alert path: abort, no-overlap, impatient, unnamed.
- **Scorecard:** `node harness/v2-ground-truth/calibration.mjs <manifests>…` grades the newest completed verdict per case.
  - Recall 2/2, false confirmations 0/4, precision 2/2, fixed counterparts 2/2.
  - Each control ended in its expected disposition.
- **First run:** two controls missed. One was an adapter bug, now fixed. The other was a mistake in how I designed the control, now redesigned. Neither the protocol nor the labels changed. Full account in the [README](../../harness/v2-ground-truth/README.md#calibration-results-16-dec-2026).
- **Limits:** the same agent labelled and integrated, and 8 cases from 2 families break the family cap. These numbers say the pipeline works end to end. They say nothing about accuracy on unseen apps.

## Commands and results (16 Dec 2026)

| Command | Result |
|---|---|
| `npx vitest run` (root, Windows, Node 24.15) | 355/355 pass in 43 files |
| `npm run typecheck`, `npx eslint src tests benchmarks`, `npm run build` | clean |
| `npm --prefix dashboard test` | 64/64 pass |
| `npx vitest run tests/v2` in `node:24-bookworm-slim` (Node 24.24, Linux) | 116 pass, 9 skipped (coordinator: no browsers) |
| `npx vitest run tests/v2/coordinator.test.ts` in `mcr.microsoft.com/playwright:v1.65.2-noble` (Node 26.14) | 9/9 pass, including cancel and process-group kill |
| Calibration scorecard, Windows | 8/8 verdicts as labelled (see above) |
| Six local calibration cases, Linux | same six verdicts as Windows |

## Known limits

- Unmatched requests are counted and shown, but whether one could affect the assertion is not judged automatically.
- History comparison relies on per-job case snapshots. Jobs run before snapshots existed can't be compared.
- The sanitizer is a pattern list. The real protection is the allowlist: raw paths, query values, commands, revisions and test file paths are never copied out.
- macOS: not run.
- The adapter's `test-results/` and the scorecard read local state only. Nothing is uploaded.

## Next (needs people, not code)

1. **Second pair.** The team picks one, or approves source builds of OpenMetadata `bef30f8^` and `bef30f8`. Its label is written and frozen before anything runs.
2. **Held-out set.** Outside maintainers write a label set (`LabelSetSchema`) on apps the integrators didn't see. Freeze its digest, then grade with `gradeRun` / `calibration.mjs`.
3. **Operations.** Team sign-off on [operations.md](operations.md) §4. Then run a rollback rehearsal on each OS, once a release candidate exists.
4. **macOS.** Run `npx vitest run tests/v2` there.
