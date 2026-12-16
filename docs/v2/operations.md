# OutOfOrder V2: versioning, retention and rollback policy

Owner: Person B. Status: a draft for team sign-off before the developer beta (plan §6, Stage 5). Each rule names the code that enforces it; where nothing enforces it yet, it says so.

## 1. Versioning

| Version | Where | Bump when | Reader behaviour on a newer value |
|---|---|---|---|
| `PROTOCOL_VERSION` | `src/v2/domain/schemas.ts` | Any change to roles, sequence, validity checks or dispositions (`protocol.md`) | Verdicts are `z.literal`-checked: a newer verdict is refused, never reinterpreted. |
| `schemaVersion` on manifest, event, attempt, verdict, evidence manifest and case report | `schemas.ts`, `evidence/store.ts`, `projections/report.ts` | Any field added, removed or reinterpreted | Refused by `z.literal(1)`. |
| Ledger `PRAGMA user_version` | `src/v2/ledger/ledger.ts` | Any table, column or trigger change, with a forward migration | An older build opening a newer ledger closes the file, throws `LedgerError` and changes nothing (tested in `ledger-crash.test.ts`). |
| `GRADING_VERSION` | `src/v2/domain/grading.ts` | Any change to how verdicts are graded (`evaluation.md`) | Freezes made under another version are refused by `LabelSetSchema`. |
| Adapter version | `planDigest` input | Any adapter release | Changes the plan digest, so earlier approval grants stop matching (`checkGrant` → `plan-changed`). |

Rules:
- Versions only move forward, and a version bump ships with a migration or an explicit refusal, never a silent reinterpretation.
- History across a protocol or schema bump is `unevaluable`, not `absent` (`compareRuns`). The same applies when the case contract changes.
- V1 output formats and commands are unchanged by V2. V2 sits behind its own entry point.

## 2. Retention

- **Default:** keep everything until the user deletes it. Nothing is deleted automatically. Raw payloads, DOM, screenshots and traces are not stored by default (`protocol.md` §10), which keeps the evidence small.
- **Evidence is write-once.** Files are created exclusively and made read-only, and each manifest carries the sha256 of its record (`evidence/store.ts`). A changed or partial attempt is reported as `incomplete`, never repaired.
- **Ledger history is append-only.** SQL triggers block updates and deletes of job transitions, and updates of attempts and verdicts. Ledger rows are small and are never pruned.
- **Pruning (not built yet; A's CLI, later).** When it is built, pruning must:
  1. delete only the evidence directory of a job whose ledger state is terminal;
  2. remove the whole `jobs/<jobId>/` directory, never single attempts;
  3. never run while a lease is held.

  Pruned evidence then reads as missing. A comparison against a pruned job is `unevaluable`.
- **Exports** (case reports, MCP responses) contain allowlisted, sanitized fields only (`projections/report.ts`). They are capped at 64 KiB per MCP response. Nothing is uploaded anywhere.

## 3. Rollback

- **Product rollback:** V1 stays the default until the stable gates in `evaluation.md` pass. To roll V2 back, stop recommending the V2 entry point. V1 has no data that depends on V2.
- **Version rollback:** going back to an older V2 build is safe, because it refuses a newer ledger or newer records rather than corrupting them (see §1). To use an older build with a newer ledger, the user moves the ledger aside; the older build then starts a fresh one. The evidence directories stay readable by the newer build.
- **Crash recovery:** a hard kill mid-write leaves committed rows intact and drops the uncommitted write. On restart, `recoverInterrupted()` marks every live job `interrupted` and quarantines every held fixture lease (tested in `tests/v2/ledger-crash.test.ts`). An interrupted job never implies correctness. A quarantined fixture stays unusable until a verified reset clears it (`clearQuarantine`).
- **Rehearsal before stable:** do one full rollback rehearsal on each supported OS. Install build N+1, run a job, reinstall build N, and confirm that the refusal and the move-aside path work. Record the result in the release-candidate record.

## 4. Open decisions (team)

- Whether pruning keys on job age or on job count.
- Whether exported reports carry the protocol and schema version in the file name.
- Which OS and Node combinations make up the supported matrix (see A's packaging checks).
