# OutOfOrder V2 MCP implementation and agent handoff

## Resume here

Continue G6 client verification with `npm run test:mcp:clients` and the [dated compatibility matrix](docs/v2/mcp-compatibility.md). G5 remains blocked on hosted Windows, macOS and Linux package results, including native macOS. G6 final sign-off depends on closing G5. Run `npm run test:package` on a Mac with Node 24 and Chromium to collect native evidence. A hosted PR run can also verify the workflow itself. Both gates use local tarballs.

**Baseline** — 16 December 2026, commit `402b285`. **Next action** — use the client matrix to close the remaining G6 checks and collect hosted G5 package evidence when a runner is available. The terminal CLI, dashboard and nine read-only MCP tools share project-scoped V2 results and can attach to a running coordinator.

This file is the working handoff for MCP. [mcp_remaining.md](mcp_remaining.md) is the original inventory. The gate identifiers below organize this implementation and differ from the product stages in the [final plan](V2_FINAL_ARCHITECTURE_PLAN.md). Follow the scope of the current user request. For unrelated work, use the repository conventions in [CONTRIBUTING.md](CONTRIBUTING.md).

1. Read this section, the latest checkpoint below, the invariants and the active gate. Run `git status --short` and `git rev-parse --short HEAD`. Preserve existing changes, including untracked handoff files. Check the named files for changes since the checkpoint with `git diff <recorded-commit> -- <paths>` and inspect untracked files separately.
2. Open only the files named for the active gate and the tests it touches. Revisit a source document when a contract is ambiguous or has changed. If a previous gate's code changed, rerun its affected checks. A clean commit hash alone cannot identify uncommitted work.
3. Implement the smallest complete change for the gate, add regression coverage, verify it and update the checkpoint in this file. Continue through authorized gates in dependency order. If a check needs an unavailable client, OS or team decision, record the missing evidence and advance independent work. Respect any explicit stop requested by the user.
4. Keep the gate table current. Use **open**, **active**, **blocked** or **passed**. Only mark passed with observed exit evidence. Keep skipped tests, unavailable environments and failures visible. Preserve the last passing checkpoint if a later check regresses.

| Gate | State | Depends on | Work and owner from the two-person plan |
| --- | --- | --- | --- |
| G0 | passed | Local Node environment | Restore a reproducible baseline, A and B |
| G1 | passed | G0 | Project binding and static inspection, A supplies context and B owns handler |
| G2 | passed | G0, final inventory from G1 | SDK transport, protocol handling and diagnostics, A |
| G3 | passed | G1, G2 for end-to-end checks | Evidence privacy, compatibility and parity, B with A on CLI and dashboard |
| G4 | passed | G3 shared reads | Local coordinator attachment, A with B reviewing contracts |
| G5 | blocked | G2 and G3, retest after G4 | Installed package passed on Windows and Linux. Hosted matrix evidence, including native macOS, is pending, A |
| G6 | blocked | G4 and G5 for final sign-off | Windows independent harness and Antigravity CLI workflow passed. Codex shutdown and cancellation, authenticated Claude Code calls and untested combinations are tracked in the compatibility matrix, A and B |

**Remaining scope** — hosted package verification and outstanding checks in the G6 client matrix.

### Latest checkpoint

- **2026-12-17, G6 blocked on remaining evidence** — `feature/mcp-partial-final-implementations` at `153516b` with uncommitted G6 follow-up. `npm run test:mcp:clients` uses the G5 install path and independently checks the nine tools, confirmed/fixed comparison, denial, cancellation under a live lease, reconnect and EOF. The Windows `npm.cmd run test:package` rerun passed with the same tarball SHA-512 as the G6 harness. Root lint, typecheck and diff checks passed. The [compatibility matrix](docs/v2/mcp-compatibility.md) records versions, checks, limitations and rerun commands. [Remaining MCP work](mcp_remaining.md) tracks the outstanding client and product gates.
- **Codex focus** — The final isolated Windows rerun with stable Codex `0.178.0` exited 0. It discovered all nine tools, verified project, history, coverage, evidence and comparison reads, denied `run_start` and closed both app-server processes cleanly. Earlier runs intermittently exceeded the 30-second EOF deadline. Rerun with `npm run test:mcp:clients -- --codex <absolute-executable>`. Keep G6 blocked pending the remaining client evidence and G5.

### G5 checkpoint

- **2026-12-16, G5 blocked on hosted evidence** — `main` at `402b285` with uncommitted G1–G5 work. [The package allowlist](package.json) now ships the V2 dashboard loader. The [installed package smoke](scripts/packaged-smoke.mjs) runs prepack, verifies the tarball manifest and integrity, installs production dependencies in a temporary project with spaces in its path, and checks the installed CLI and dashboard. A synthetic leased job verifies that the CLI, dashboard and two consecutive MCP processes reach the live endpoint. The smoke checks all nine tool names, text and structured coverage, EOF shutdown and the stored result after teardown. [The dashboard styles](dashboard/src/styles.css) now wrap navigation that overflowed at 375 px in the existing browser test.
- **Windows package** — Windows 11 NT `10.0.26300`, Node `24.14.0`, npm `11.9.0`. `npm.cmd run test:package` passed for local `outoforder@1.0.0`, SHA-512 `159c8e3d33a3ba3d52735d4691b2a5645977285b3d07fa91386ef6a6ee222258e486e327ab495ad4f83050f1f9efb0afef960304694af54d9feb793c9b8eb6bd`. Earlier attempts exposed npm lifecycle output before the pack JSON and Win32 extended paths from recursive mkdir. The smoke parses the JSON after prepack and installs the copied tarball by its relative filename.
- **Linux package** — Debian 12 container under WSL2, Linux `6.6.114.1`, Node `24.24.0`, npm `11.21.3`. Clean root, dashboard and demo `npm ci` passed. `npm run test:package` passed for local `outoforder@1.0.0`, SHA-512 `fa0bcf81fef2d65fd9173f20bf1cd1bf30f73cf315b8abc2067a4f976a8e4e717ed0c664bb4dbc5a379c96ddd1dba013f391f0b7358453f11469de96c60c85ac`. Bare Ubuntu WSL installed the archive but lacked the Chromium system libraries. The disposable container used the installed Chromium headless shell and exercised the Unix socket.
- **Regression checks** — Root lint, typecheck, production build via prepack and `git diff --check` passed. On Windows, `npm.cmd test -- --no-file-parallelism` passed 372/372 across 44 suites, dashboard tests passed 65/65, demo tests 22/22 and release-check tests 3/3. The dashboard browser suite passed 18/26 on Windows and Linux, with eight optional saved React, checkout and milestone cases skipped on each. Linux V2 bridge tests passed 2/2. Windows latest-query, hash-route CLI and live review checks passed.
- **CI and next check** — The [functional workflow](.github/workflows/functional.yml) defines **Installed package smoke** on Windows, macOS and Linux, with the step **Pack, install and check CLI, dashboard and MCP**. Hosted CI evidence and native macOS verification are pending. The rerun command is `npm run test:package` after installing the dependencies and Chromium described in [the distribution runbook](docs/distribution.md).

### Previous passing checkpoint

- **2026-12-16, G4 passed** — `main` at `402b285` with uncommitted G1–G4 work. [Coordinator](src/v2/coordinator/coordinator.ts) owns a versioned endpoint for each leased job. [Ledger](src/v2/ledger/ledger.ts) advertises it only when ready and under the live lease. [The read router](src/v2/coordinator/readEndpoint.ts) reuses the G3 projections for the CLI, dashboard and MCP. The nine MCP tools and ledger schema remain compatible.
- **Contract** — [Coordinator reads](docs/v2/coordinator-reads.md) documents the Windows current-user pipe and the Unix socket in a private directory. Job-scoped reads attach by ID, and a disconnected or cancelled read leaves the job running. Job discovery, comparisons and idle history use the durable store. After lease expiry, terminal recovery interrupts the abandoned job, quarantines the fixture and removes any stale Unix socket.
- **Windows verification** — Windows 11 NT `10.0.26300.0`, Windows PowerShell `5.1.26100.10248`, Node `24.14.0`, npm `11.9.0`, SDK `1.32.2`, Zod `4.6.7`, tsx `4.23.15`, Vitest `3.2.7` and Playwright Test `1.65.2`. `npm.cmd test -- tests/v2 --no-file-parallelism` passed 142/142 across 14 suites, including all nine browser coordinator tests. `npm.cmd --prefix dashboard test` passed 65/65. The final focused endpoint and bridge reruns passed 1/1 and 2/2. All runs had zero skips. Root typecheck, lint and build, dashboard build and `git diff --check` passed. Child-process tests used the host because sandboxed Node account lookup still returns `uv_os_get_passwd ENOMEM`.
- **Unix verification** — Ubuntu under WSL2, Linux `6.6.114.1`, Node `24.14.0` and npm `11.9.0`. In a disposable copy, root and dashboard `npm ci` and the root build passed. `npm test -- tests/v2/read-endpoint.test.ts tests/v2/ledger-crash.test.ts tests/v2/mcp-stdio.test.ts --no-file-parallelism` passed 7/7. `node --test dashboard/test/v2-bridge.test.mjs` passed 2/2, with zero skips. Native macOS, Linux browser runs, installed builds and independent cross-review remain pending.
- **Exit evidence** — [Endpoint tests](tests/v2/read-endpoint.test.ts) check lease and bind races, malformed input, project isolation, disconnect and read timeout. The dashboard test “V2 CLI, dashboard and MCP agree on live and stored evidence and keep private data local” exercises concurrent reads, a cancelled SDK request, a second SDK connection, partial evidence, forced termination, quarantined recovery and terminal parity. Unix recovery removed the stale socket. Early fixture attempts exposed an attempt-ID collision across processes, corrected by assigning the child fixture a UUID. Windows reports timed-out pipe disconnects as `EPIPE`, which the endpoint test now handles.
- **Next gate** — G5. Start with [package.json](package.json) and run `rg -n 'dashboard/server|dist/' package.json` to audit the allowlist against [the dashboard loader](dashboard/server/v2.mjs) and the compiled coordinator transport.


### Checkpoint format for every gate

Replace the latest checkpoint with a current summary and append a short entry under **Gate history**. Record enough to resume an interrupted gate. Keep raw logs, manifests containing private data and machine-specific paths out of Git.

```text
Date, gate, state, branch and HEAD, dirty or committed changes
Completed behavior and exact files or symbols changed
Contract decisions, compatibility effects and outstanding review
Commands actually run, OS and versions, pass/fail/skip counts
Evidence location or sanitized test name, package hash if applicable
Blocker, smallest reproduction and what has already been tried
Next gate or unfinished step, first file to open and next command
```

### Gate history

- 2026-12-16 — Initial inventory only. G0 is pending. The original local failures are recorded above.
- 2026-12-16 — G0 passed on Windows after restoring root dependencies and running the MCP suites outside the sandbox. MCP 13/13, dashboard 64/64, build and typecheck passed. Sandboxed stdio still exits at Windows account lookup.
- 2026-12-16 — G1 passed on Windows. The CLI and dashboard now bind to the canonical project at startup and expose static `project_doctor`. V2 132/132, targeted MCP 18/18 and dashboard 64/64 passed, along with build, typecheck and lint.
- G1 compatibility — Ledger schema v2 preserves existing rows and dependent records. Root-scoped reads omit jobs of unknown ownership, which remain available via terminal lookup by ID. Older builds refuse the migrated ledger. Grants issued before root scoping need fresh terminal approval. Fixture lease keys retain their project-slug semantics. Manifests are pinned at startup. Static inspection uses 1 MiB per input and 8 MiB aggregate source limits. The built CLI matched `project_doctor` digests against `test plan` for all six adapter cases.
- 2026-12-16 — G2 passed on Windows. The official SDK serves the nine read-only tools with bounded stdio and sanitized diagnostics. Targeted MCP 25/25, serial V2 139/139, dashboard 64/64 and the compiled SDK-client smoke check passed.
- 2026-12-16 — G3 passed on Windows. Project-scoped JSON commands and the shared evidence reader passed targeted MCP 27/27, serial V2 141/141 and dashboard 65/65. The compiled CLI, HTTP bridge and SDK client agreed on the seeded fixture.
- 2026-12-16 — G4 passed. The coordinator owns the private read endpoint. Windows serial V2 142/142 and dashboard 65/65 passed. Ubuntu under WSL2 passed targeted IPC, ledger crash and MCP stdio 7/7 and dashboard V2 2/2.
- 2026-12-16 — G5 packaging and CI implementation complete. Windows and Debian container installed package smoke passed. Windows serial root tests passed 372/372. G5 sign-off remains blocked on hosted matrix results, including native macOS.
- 2026-12-17 — G6 independent packaged harness passed on Windows with MCP `2025-11-25` and `2024-11-05`. Codex verified reads and reconnect, Claude Code connected twice, and Antigravity CLI passed discovery, reads, denial, reconnect and live cancellation. The compatibility matrix records remaining checks.

## Architecture and invariants

The terminal coordinator runs developer-owned Playwright tests. The adapter records events. The domain adjudicates attempts. SQLite tracks jobs and leases, and the evidence store holds per-job case snapshots, attempts and verdicts. Read clients consume projected results. Keep grading, execution and authorization outside the model.

| Concern | Starting files and symbols |
| --- | --- |
| Entry and project context | [CLI registration](src/engine/cli.ts), [V2 commands](src/v2/cli/test.ts) — `registerTestCommands`, `versions`, `dataDir`, `open`, `readGrant`, `test mcp` |
| Transport and application API | [server.ts](src/v2/mcp/server.ts) — `serveStdio`, `toolList`. [stdio.ts](src/v2/mcp/stdio.ts) — `StdioTransport`. [tools.ts](src/v2/mcp/tools.ts) — `ToolContext`, `TOOLS`, `callTool`, `ownJob`, `bounded` |
| Static plan and grants | [coordinator.ts](src/v2/coordinator/coordinator.ts) — `describePlan`. [playwright.ts](src/v2/coordinator/playwright.ts) — `locateRunner`, `checkSelection`. [approval.ts](src/v2/domain/approval.ts) — `planDigest`, `checkGrant`, `isLoopbackOrigin` |
| Evidence and decisions | [schemas](src/v2/domain/schemas.ts), [failure codes](src/v2/domain/failureCodes.ts), [adjudication](src/v2/domain/adjudicate.ts), [history](src/v2/domain/history.ts), [ledger](src/v2/ledger/ledger.ts), [store](src/v2/evidence/store.ts), [report](src/v2/projections/report.ts) |
| Dashboard | [bridge route](dashboard/server/bridge.mjs), [V2 loader](dashboard/server/v2.mjs), [results UI](dashboard/src/features/v2/V2Results.tsx), [bridge tests](dashboard/test/v2-bridge.test.mjs) |
| Distribution | [root package](package.json), [adapter package](adapters/playwright/package.json), [adapter README](adapters/playwright/README.md), [functional CI](.github/workflows/functional.yml), [distribution runbook](docs/distribution.md) |

- Keep the MCP entry point `outoforder test mcp --manifest <absolute-file>`. The operator chooses the manifest at launch. The current default is `outoforder.v2.json`. The private store defaults to `~/.outoforder/v2` or `OUTOFORDER_HOME`. Use a fresh isolated home for tests. The dashboard is opt-in via `OUTOFORDER_V2_MANIFEST`.
- Keep every tool read-only. No arbitrary paths, targets, shell commands, browser control, grants, raw artifacts or session state in arguments or responses. Treat manifest contents, stored records, application text and protocol input as untrusted. Use strict runtime schemas, allowlisted fields, bounded sizes and safe errors. Retain loopback, host and origin checks for the dashboard.
- Preserve the distinction between job state and case verdict. A failed, cancelled, interrupted or incomplete job cannot establish success. Compare the snapshots that each job ran. Lost coverage, changed contracts or insufficient valid treatments cannot prove a fix. Keep V1 reports historical and V1 commands working.
- Use the existing TypeScript and Node 24 build. Keep the domain pure. A owns execution and surfaces. B owns evaluation, evidence and read models. Cross-review shared schemas, scope and privacy changes per [plan §10](V2_FINAL_ARCHITECTURE_PLAN.md#10-split-for-two-people). The historical Stage 0–1 prompts describe earlier work. For protocol changes follow [protocol.md](docs/v2/protocol.md).
- Use authorized disposable synthetic fixtures. Keep private evidence local per [SECURITY.md](SECURITY.md). Document observed results and skipped checks per the [PR template](.github/pull_request_template.md). Publishing packages, enabling execution or changing release labels requires separate project authority.

## Existing tool contract

Preserve these caller-visible inputs and meanings. Use `TOOLS` for discovery and `callTool` for dispatch in every transport. Keep a separate expected-name assertion in tests so an accidental addition fails.

| Tool | Input | Expected result |
| --- | --- | --- |
| `workflow_list` | `{}` | Project, case IDs, family, operation roles, assertions and support codes |
| `workflow_validate` | `{}` | Validity, bounded field issues and unsupported cases |
| `run_list` | Optional `limit` 1–50, default 20, and `cursor` with `createdAt` and `jobId` | Newest project jobs, state, creation time and next cursor |
| `coverage_get` | `jobId` | Job state, funnel and per-case disposition or pending state |
| `findings_list` | `jobId` | Confirmed findings and unscored outcomes |
| `finding_get` | `jobId`, `caseId` | Sanitized case report with counts, attempts, stop reason and remedy |
| `evidence_get` | `jobId`, `attemptId` | Attempt role, schedule, validity, duration and event counts |
| `runs_compare` | `before`, `after` job IDs | New, persistent, absent and unevaluable results from stored snapshots |
| `project_doctor` | `{}` | Static readiness, plan digests and grant status |

## Implementation gates

### G0 — Reproduce the baseline

Use the repository root. In Windows PowerShell use `npm.cmd` when execution policy blocks `npm.ps1`. The commands below use npm's portable spelling. Run installs in a clean working environment. `npm ci` replaces the installed dependency tree. Preserve local work and use the checked-in lockfiles.

```sh
node --version
npm --version
npm ls zod tsx vitest --depth=0
node -e "require('node:os').userInfo(); console.log('user lookup OK')"
```

If dependencies are missing, run `npm ci`. For the respective integration checks install `npm --prefix dashboard ci`, `npm --prefix demo-app ci` and `npm --prefix adapters/playwright ci`. Check the actual Node environment if user lookup fails. Capture child exit status and sanitized stderr in test failures. A child exiting before initialization is different from an invalid MCP reply.

```sh
npm test -- tests/v2/mcp-tools.test.ts tests/v2/mcp-server.test.ts tests/v2/mcp-stdio.test.ts
npm run typecheck
npm run build
npm --prefix dashboard test
```

**Exit** — Record the baseline and versions. Require the three MCP suites to run successfully before attributing later failures to implementation. Track unrelated existing failures separately. The dashboard imports compiled `dist/v2` files, so rebuild after changes.

### G1 — Bind the project and add static project_doctor

1. Trace both `ToolContext` constructors. The CLI reads the manifest once. The dashboard rereads it per call. Pin the authorized canonical root and project identity at startup. Define consistent behavior for changed manifests and require reinitialization on project changes. Today ledger lookups filter by the manifest's project string. Test two distinct roots declaring the same slug under one home. Prevent cross-root history reads and grant reuse. Define a safe compatibility path for legacy records whose ownership cannot be established. Record any storage migration for review.
2. Supply a narrow static inspection dependency to the shared handler. Reuse schema validation, `supportCode`, origin checks, plan hashing and `checkGrant`. Verify real paths stay inside the allowed project before reading declared files, including through symlinks and Windows junctions. Limit file reads. Inspect only trusted package metadata and declared inputs. Avoid arbitrary module loading. The terminal doctor calls `runProcess` and `checkSelection`, which can execute project code. Never delegate MCP inspection to the CLI doctor.
3. Register `project_doctor` with strict empty input. Proposed output includes schema version, safe project ID, static validity, runtime and runner compatibility, supported schedules, missing contracts and per-case support code, digest and grant status. Use explicit unknown or unchecked states for unverified Chromium, test selection and live fixture readiness. Omit private values and raw errors. Use existing error codes where applicable. Avoid a valid digest or grant claim when required inputs are unavailable.
4. For a valid case, compare the digest with the coordinator's computation over the case, test, config and adapter version. Test expired and changed grants, missing files, unsupported runner, invalid manifest, wrong project, out-of-root inputs and oversized reports. Include a synthetic config that would leave a marker if executed. Assert no marker, launch, network call, fixture hook, approval or job mutation.
5. Update [handler tests](tests/v2/mcp-tools.test.ts) including the all-tools seeded-secret table, [server tests](tests/v2/mcp-server.test.ts), [process tests](tests/v2/mcp-stdio.test.ts) including the hard-coded count of eight, and dashboard route tests. Update the README tool inventory after verification.

**Exit** — All nine names appear exactly once, with read-only annotations. Static inspection succeeds on the synthetic project, fails safely on invalid inputs, agrees with a trusted plan and never executes the project. G0 checks pass.

### G2 — Complete the stdio transport

1. The current custom server implements JSON-RPC lines and negotiates through `2025-06-18`. The assessment cites `2025-11-25`. The final plan selects the official MCP SDK. Verify the supported SDK version, Node 24, ESM and Zod compatibility against official documentation at implementation time. Pin a compatible runtime dependency in the root package and update its lockfile. Record any team-approved departure from the SDK plan.
2. Keep the CLI command and shared registry. Register schemas and annotations from the existing tool definitions. Preserve argument validation, protocol errors for unknown methods or tools, safe tool errors for invalid calls, text fallback for existing consumers and bounded structured results where supported. Keep machine-readable text compatible with existing JSON parsers. Avoid duplicating domain logic in SDK callbacks.
3. Keep stdout protocol-only. Sanitize errors from ledger opening, manifest loading, schema parsing, SDK startup and shutdown. The current CLI prints exception messages directly and opens the store before its try block. Handle failures throughout startup and close resources exactly once on EOF, disconnect and initialization failure.
4. Preserve the current 1 MiB inbound limit and 64 KiB handler payload cap. The existing line reader checks size after buffering. Test early bounds, multi-byte input and JSON escaping. Measure final wire size separately from handler size and document the enforced budget. Ensure malformed requests and cancellation cannot invalidate the next call or cancel a running experiment.
5. Adapt existing transport tests to exercise the observable protocol. Cover initialization, version fallback, initialized notifications, ping, listing, calls, malformed JSON, unknown methods, invalid schemas, request cancellation, disconnect and restart. Keep the process test independent of server internals.

**Exit** — G0 checks pass, a generic MCP client completes discovery and calls, stdout parses as protocol traffic, errors contain no planted secrets, and the process exits cleanly. Record exact versions tested.

### G3 — Verify privacy and consistent results

1. Build one reusable synthetic ledger and evidence fixture using [test helpers](tests/v2/fixtures.ts) and the setup in `mcp-tools.test.ts`. Include a confirmed case, a matched fixed counterpart, a changed assertion, an invalid control, a pending job, an interrupted job, missing evidence and a second project. Keep each job's case snapshot. Use unique, opaque IDs.
2. Reuse `projectCaseReport`, `funnel`, `assessAttempt` and `compareRuns`. Trace missing snapshots and unreadable attempts. Older jobs can lack snapshots. Return explicit unavailable or unevaluable results when comparison lacks evidence. Keep absent findings dependent on matched valid trials. Test pagination with tied timestamps and limits, mixed-project comparisons and attempts belonging to another job.
3. The CLI currently formats `test run` and `test status` independently. The planned `outoforder runs list|show|compare` commands are absent. Add these shared read commands for the plan's parity target, with project-scoped IDs and machine-readable output for CI. Preserve existing command behavior. Avoid a second verdict algorithm. Use the same read API in the dashboard and MCP.
4. Compare normalized fields from the CLI, dashboard HTTP route and MCP on identical stored data. Assert job state, dispositions, assertion IDs, funnel counts, stop codes, treatment counts and comparison categories. Check dashboard disabled mode, host and origin enforcement, and errors at startup. Its bridge currently interpolates a loader exception into an HTTP response.
5. Seed paths, query values, credentials, fixture commands and private text in successes, failures and malformed records. Check complete serialized responses and diagnostics. Verify foreign IDs give the same safe result as missing IDs. Confirm every execution, approval and mutation request is denied.

**Exit** — Record the parity fixture and test names. Require matching results, zero seeded disclosures and zero unauthorized starts. Run G0 plus `npm test -- tests/v2` and `npm run lint`. Rebuild before dashboard checks.

### G4 — Attach to a running coordinator

The current MCP and dashboard open SQLite and evidence directly. The planned private coordinator endpoint is a separate interface from client-facing stdio. Per-attempt NDJSON remains the worker evidence stream.

1. Define the minimum versioned read contract for active-job snapshots and reattachment by job ID. Reuse G3 projections. Document how idle history reads work when no coordinator is active. Keep existing stored history available without starting project code.
2. Add a per-project, current-user-only Windows named pipe or Unix socket under coordinator ownership. Validate project identity, peer access, message schema and size. Coordinate endpoint ownership with existing leases so multiple coordinators sharing a ledger cannot steal a live endpoint. Cover startup races, stale endpoint recovery, timeouts and bounded shutdown.
3. Test disconnect during an active run, reattachment from a second client, partial evidence, coordinator interruption and quarantine. A cancelled MCP request stops only the read. Keep job cancellation with the authorized terminal coordinator. Preserve dashboard loopback restrictions.
4. If the team explicitly chooses direct ledger reads for this milestone, record that decision, its scope and the equivalent concurrency and recovery tests. Keep the planned IPC work visible until resolved.

**Exit** — Verify attach, reconnect and terminal results agree across clients, including forced interruption. Record platform-specific results and any pending Windows or Unix checks. No public listener or new execution authority.

### G5 — Verify the package and automate regression checks

1. Inspect the root `files` allowlist. At the baseline `dashboard/server/bridge.mjs` imports `./v2.mjs`, yet `dashboard/server/v2.mjs` is omitted. Include the loader and any required runtime modules. Verify compiled MCP code, adapter package metadata used by `versions()`, and SDK runtime dependencies survive packing. Keep the adapter's private publication status under team control.
2. Run the clean build and checks in [CONTRIBUTING.md](CONTRIBUTING.md). Use `npm pack --json` from the root. Its prepack builds the root, dashboard and demo. Inspect the resulting file list. Install that exact tarball in a fresh temporary project outside the checkout with spaces in its path and a disposable private home. Resolve the installed entry point without downloading another package. Check the CLI, dashboard in both modes and MCP with production dependencies only.
3. Add a reproducible packaged smoke check to [functional CI](.github/workflows/functional.yml). Use Node 24 and the supported runner matrix. Exercise Windows, macOS and Linux startup, stdio, paths with spaces, teardown and reattachment. Follow [distribution.md](docs/distribution.md) for release packaging. Keep live publishing separate from these tests.
4. Run root lint, typecheck, build, full root tests with `npm test -- --no-file-parallelism`, dashboard tests and applicable browser checks. Record missing browsers or skipped environments. Verify the packaged V1 dashboard still starts.

**Exit** — Record the tarball version and hash, tested OS and Node versions, CI test names and results. A source process test or an adapter-only tarball test covers only part of this gate.

### G6 — Verify clients and publish accurate setup documentation

Use the same installed executable, argument vector, absolute manifest and isolated home for all clients. Use a temporary client configuration where supported. Avoid modifying a developer's persistent settings without instruction. Run a real initialization, list all nine tools, inspect the project, list jobs, fetch coverage and evidence, compare two runs, test a denied call, cancel a pending read, reconnect and close. Verify fallback behavior where supported. Capture actual versions and failures.

| Client | Observed evidence | Evidence still required |
| --- | --- | --- |
| Independent generic MCP harness | Windows packaged protocol and lifecycle passed | Record Linux and macOS client combinations as untested |
| Codex | Windows packaged discovery, reads, denial and reconnect | Consistent clean shutdown, pending-read cancellation and protocol/fallback evidence where exposed |
| Claude Code | Windows packaged `mcp list` connected twice from a temporary profile | Authenticated tool calls, cancellation and protocol/fallback evidence where exposed |
| Google Antigravity | Windows CLI configuration, discovery, reads, denial, reconnect and live cancellation passed | Document that the desktop App was untested and the CLI did not report its negotiated MCP revision |

**Exit** — Put a dated matrix and validated examples in the adapter README or a linked V2 compatibility document. Include package version, OS, Node, client version, negotiated protocol, results, known limitations and rerun command. Identify untested combinations explicitly. Reconcile [mcp_remaining.md](mcp_remaining.md) with the verified results. Update the checkpoint and identify any outstanding product gates.

## Boundaries after read-only MCP

- **Later drafting** — `workflow_propose` is a future data-only draft against a known test with a review diff and local human registration. It needs a separate scope decision.
- **Execution remains disabled** — `run_start`, `run_status` and `run_cancel` are outside the nine-tool inventory. Before agent execution is considered, require independent process isolation evidence, limited mounts, network restrictions, a minimal environment, complete approval dependency coverage, ownership, deadlines, idempotency and cleanup. Browser checks alone cannot contain project code. The current digest covers the case, test file, config and adapter version. Verify imported executable dependencies before expanding grants.
- **Separate product gates** — confirm protocol sign-off and a second independent real buggy/fixed pair with 3/3 trials per side. Demonstrate 9/10 new development workflows reaching valid comparisons. Verify operation lineage, polling, recovery and the supported platform matrix. The local fixture and eight open calibration cases are development evidence.
- **Stable release** — outside maintainers must supply sealed labels across at least 12 families, 50 paired defect workflows and 150 verified negatives. Follow [evaluation.md](docs/v2/evaluation.md) for all thresholds, including onboarding and cancellation, and [operations.md](docs/v2/operations.md) for retention, versioning and rollback. Complete the four-week beta and independent review. MCP completion alone cannot close those gates.

## Targeted references

- Scope and ownership come from [final plan §§5–6 and 10](V2_FINAL_ARCHITECTURE_PLAN.md), [assessment §§4–6](V2_ARCHITECTURE_ASSESSMENT.md) and [addendum §§3D and 5](OutOfOrder_V2_Architecture_Addendum.md). Use the final plan's read-only scope when the assessment describes future tools.
- For independent pair selection and calibration consult the [ground-truth harness](harness/v2-ground-truth/README.md) and [evaluation handoff](docs/v2/HANDOFF-B.md). The handoff records the later calibration freeze. The external held-out set remains open.
- For V1 workflow regressions use [functional acceptance](FUNCTIONAL_ACCEPTANCE.md) and the [dashboard guide](dashboard/README.md). Historical reliability reports, demos and sample reports supply context for V1 behavior. Use V2 protocol and stored evidence for MCP verdicts.
