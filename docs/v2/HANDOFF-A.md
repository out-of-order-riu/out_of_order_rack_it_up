# V2 handoff: Person A (execution and surfaces)

> **Historical snapshot (16 Dec 2026).** Preserved for provenance. The MCP server now exposes nine read-only tools (including `project_doctor`), and combined-package client verification is tracked in [mcp-compatibility.md](mcp-compatibility.md).

Status on 16 Dec 2026. This document maps what exists. Commands and results are recorded at the end.

## What exists

| Item | Where | Status |
|---|---|---|
| Adapter: sham schedule | `adapters/playwright/index.ts`, `events.ts` | Done. The sham holds the earlier read as long as the treatment held it (coordinator passes `OUTOFORDER_SHAM_HOLD_MS`), then releases forward |
| Adapter: render signal | `ooo.rendered()` | Done. Logs a checkpoint named after `renderSignal`. In reverse order, the earlier reply is released only after it, or after `pendingTimeoutMs` |
| Adapter: timing | `releaseGapMs`, `pendingTimeoutMs` | Done. If the later read never overlaps, the adapter stops intervening, and the adjudicator reports `NO_OVERLAP` instead of a hang |
| Adapter: approved case and target | `OUTOFORDER_CASE_FILE`, `OUTOFORDER_ORIGIN` | Done. The manifest's copy wins over `test.use`, and a baseURL different from the approved origin throws |
| Mealie spec on the global search dialog | `adapters/playwright/mealie.spec.ts`, `fixtures/mealie.mjs`, `mealie-331.v2.json`, `mealie-332.v2.json` | Done. Each attempt gets a fresh disposable container with a synthetic seed |
| Local buggy/fixed pair, no Docker | `search-pair.spec.ts`, `outoforder.v2.json` | Done |
| Coordinator | `src/v2/coordinator/{coordinator,playwright,process}.ts` | Done. Details below |
| CLI | `src/v2/cli/test.ts`, registered by `src/engine/cli.ts` (2 lines). V1 commands are unchanged | Done: `validate`, `doctor`, `plan`, `approve`, `run`, `status`, `cancel`, `reset`, `mcp` |
| MCP stdio transport | `src/v2/mcp/server.ts` | Done. JSON-RPC 2.0 over newline-delimited stdio. Exposes only B's 8 read-only tools, with no new dependency |
| Dashboard | `dashboard/server/v2.mjs`, `/api/v2/tools/:name` in `bridge.mjs`, `dashboard/src/features/v2/V2Results.tsx`, sidebar "03 / V2 results" | Done. Read-only, uses the same tool handlers as MCP, and is off unless the operator sets `OUTOFORDER_V2_MANIFEST` |
| Publishable adapter | `adapters/playwright/build.mjs`, `index.d.ts`, `package.json` (`@outoforder/playwright` 0.1.0) | Done. esbuild inlines the shared contracts, so the package has no `../../src` imports. Still `private` until the team decides to publish |

## Coordinator behaviour

- **Envelope first**, before any developer code runs. The checks, in order:
  - `supportCode`;
  - loopback target;
  - local approval: `checkGrant` against the plan digest of case, test file, Playwright config and adapter version;
  - runner located from the test file's own `node_modules`, with its version equal to the adapter's peer version;
  - `playwright test --list` selects exactly one test with exactly the declared title.

  A failed check records a refusal verdict (`refuseCase`) with zero attempts.
- **Lease:** the fixture lease is per project, with a 30 s TTL and a heartbeat every 5 s. It is held from preparation until the end.
- **Attempts:** each attempt runs `reset` → `ready`, then `playwright test <file> --grep <exact title> --workers=1 --retries=0 --reporter=json`, then `cleanup`.
  - Cleanup always runs, even after a cancel.
  - Commands are argument arrays with no shell. Deadlines kill the whole process tree (`taskkill /T` on Windows, the process group elsewhere).
- **Sequence:** native → controls → treatment → sham (only after a violation) → all confirmation pairs, alternating order. It stops exactly where the adjudicator already decides. Nothing is retried.
- **Recording:** every attempt goes to `store.writeAttempt` and `ledger.recordAttempt`. The verdict comes from `adjudicateCase`, which is B's code and unchanged.
- **Ending a job:**
  - `cancel` from another terminal (through the ledger) or Ctrl+C stops the job within seconds and gives `JOB_CANCELLED`.
  - The job deadline gives `JOB_DEADLINE_EXCEEDED`.
  - A lost lease fails the job.
  - An unexpected error fails the job and quarantines the fixture.
- **Several coordinators** can share one ledger. On start, `recoverJobs` interrupts only abandoned jobs: no unexpired lease, and idle for 30 s. A coordinator whose job was ended elsewhere records what it ran and changes nothing.
- **Approval** is interactive on purpose. `approve` refuses without a TTY and asks you to type the case id. Grants live in `~/.outoforder/v2/grants/` (or `$OUTOFORDER_HOME`).

## Commands and results (Windows 11, Node 24.15.0, Playwright 1.65.2, 16 Dec 2026)

| Check | Result |
|---|---|
| `npx vitest run` (root) | 355/355 pass in 43 files. Includes the real-browser coordinator suite, the stdio MCP process test and crash recovery |
| `npm run typecheck`, `npx eslint src tests benchmarks`, `npm run build` | clean |
| `npm --prefix dashboard test` | 64/64 pass, including the V2 bridge route |
| Stage 1 gate, local pair, through the CLI | buggy **confirmed** (12 attempts); fixed **no-violation-observed** |
| Stage 1 gate, Mealie, through the CLI, both runs at once on one ledger | 3.31.0 **confirmed**, results-show-latest, 12/12 attempts valid, ~4 min. 3.32.0 with `--verify-fix`: **no-violation-observed**, 11/11 valid, ~4 min. Every attempt used a fresh container; none were left over |
| Packed adapter | `npm pack` gives 4 files. Installed from the tarball into an empty project outside the repo: doctor all ✓, buggy confirmed, fixed no-violation |
| Dashboard | `OUTOFORDER_V2_MANIFEST=… outoforder dashboard`, then 03 / V2 results showed the Mealie 3.31 run, funnel and attempts (checked in Chromium) |
| Refusals | No approval gives `TARGET_NOT_AUTHORIZED` with 0 attempts. `approve` without a TTY is refused. A wrong title gives `TEST_NOT_FOUND`. A quarantined fixture is refused until `reset` |
| Cancel | Through the ledger (`test cancel`) about 3 s; Ctrl+C about 6 s. Both give `JOB_CANCELLED` and free the lease |

Bugs found by these runs and fixed:
- **Recovery and shared ledgers.** Startup recovery interrupted other live coordinators' jobs. It now recovers only abandoned jobs.
- **Ending a job ended elsewhere.** A coordinator whose job had been ended elsewhere crashed. It now records what it ran and changes nothing.
- **Unexpected errors.** These leaked the lease; they now fail the job and quarantine the fixture.
- **Late heartbeat.** The heartbeat started after test selection; it now starts as soon as the lease is held.
- **Docker port reuse.** Docker was slow to free a port, which failed fixture resets; the fixture now retries.
- **App-cancelled reads.** When the page aborted its own earlier request, the adapter treated that as a lost response and stopped logging. The adjudicator then said `OPERATION_NOT_OBSERVED` instead of `EARLIER_CANCELLED_BY_APP`. The adapter now records the abort and keeps going. Found by B's `control-abort` calibration case.

## Not done or not verified

- **Linux:** checked in Docker. `npx vitest run tests/v2` passes 116/116 in `node:24-bookworm-slim` (coordinator skipped: no browsers). The coordinator suite passes 9/9, cancel and process-group kill included, in `mcr.microsoft.com/playwright:v1.65.2-noble` (Node 26.14). The six local calibration cases give the same verdicts there.
- **macOS:** not run. The process-group kill path and `node:sqlite` there are untested.
- **MCP clients:** Codex, Claude Code and Antigravity were not connected. The stdio protocol is tested by spawning the real `outoforder test mcp` process. The README gives the client configs.
- **Publishing:** the adapter is still `private`. Publishing, and the `@outoforder` npm scope, are a team decision.
- **Concurrency limit:** one fixture per project. Two cases of one project run one after the other.
- **Second buggy/fixed pair:** the team's decision (see HANDOFF-B).
