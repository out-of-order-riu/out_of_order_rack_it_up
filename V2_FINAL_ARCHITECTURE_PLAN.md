# OutOfOrder V2: final architecture plan

**Status:** Proposal for team ratification (15 Dec 2026). Nothing in this plan had been implemented when written.
> **Note:** Preserved as the historical Stage 0 design plan. Stages 0–3 read-only core, coordinator, MCP server, and dashboard V2 preview subsequently landed on `main`; see [docs/README.md](docs/README.md) for current documentation.
**Date:** 15 December 2026
**Inputs:** `V2_ARCHITECTURE_ASSESSMENT.md` (Astra), `OutOfOrder_V2_Architecture_Addendum.md`, and the code on `main` at `0032ebe`.

## 0. Position on the two documents

We adopt Astra's assessment, with the addendum's changes, as the direction. Checking the code adds five refinements:

1. **The developer's test runs inside a Playwright worker process, so OutOfOrder's control code must run there too.** Holding and releasing responses happens in a Playwright fixture inside that worker. The OutOfOrder process outside it does not touch the browser. It launches `playwright test`, collects what happened, and decides the verdict.
2. **Start without a daemon or socket.** For the first working version, the adapter writes one append-only event file (NDJSON) per attempt, and the CLI coordinator reads it. That file survives crashes and is enough for a single job. Add a socket only in Stage 3, when the dashboard and MCP need to attach to a running job.
3. **SQLite can use the driver built into Node.** `node:sqlite` opens on Node 24.15 (SQLite 3.51.3), and the package already requires Node 24 or later (`engines >=24`). That avoids shipping a native driver. It still needs a crash-recovery and packaging test before it is locked in.
4. **The adapter has to be its own package.** The root package pins `playwright@1.65.2` and does not include `@playwright/test` at all. Developers must use their own `@playwright/test` version, so the adapter declares it as a peer dependency with a tested version range.
5. **Paper & Grain is a development fixture, not evidence.** The team wrote both the bugs and the fixes. It stays as a regression test, but it never counts toward the release gates.

## 1. System shape

```
 developer repo                         OutOfOrder (local only)
┌──────────────────────────┐   spawn   ┌──────────────────────────────────────┐
│ *.spec.ts + ooo fixture  │◄──────────│ Coordinator (job ledger, leases,     │
│ (@outoforder/playwright) │  argv+env │   deadlines, cancel, fixture reset)  │
│  route hold/release,     │──events──►│ Evidence store (attempt dirs + SQLite)│
│  checkpoints, receipts   │  NDJSON   │ Adjudicator (pure functions)         │
└──────────────────────────┘           │ Projections (sanitized read models)  │
 ooo.config manifest (in git)          └───────┬───────────┬────────────┬─────┘
                                              CLI     Dashboard    MCP (read-only)
```

What each layer owns, and what it must never do:

| Layer | Owns | Never does |
|---|---|---|
| **Domain** (`core`) | Schemas, job state machine, funnel, adjudication, failure codes. Pure functions only. | No I/O, no browser, no file paths |
| **Adapter** (`@outoforder/playwright`) | Declared operation matching, hold/release, schedule receipts, checkpoints | Decide verdicts; widen scope |
| **Coordinator** | Plan digest, idempotency, one worker per project, fixture lease and reset, cancel and tree-kill, interrupted-job handling | Hold app-specific selectors |
| **Evidence store** | Immutable per-attempt manifests, raw events, sanitized projections, retention | Run anything |
| **Clients** (CLI, dashboard, MCP) | Translate requests into calls on one application API | Build engine command lines |

### Repository layout

Keep the package count low; a three-person team should not run five npm packages.

- `src/v2/{domain,coordinator,evidence,projections,cli,mcp}` goes inside the existing `outoforder` package. It reuses the existing build, `release-check` and the GHCR pipeline.
- `adapters/playwright/` is the one new published package.
- `dashboard/` stays. It gains a V2 read model and stops spawning the CLI for V2 jobs.
- The V1 CLI and V1 reports stay as they are. V2 commands are new subcommands (`outoforder test …`, `outoforder runs …`), so existing `scan`, `guided` and `a11y` users are not affected.

## 2. Developer workflow and adapter API

The API below is the hypothesis the Stage 0 spike has to prove.

```ts
import { test, expect } from '@outoforder/playwright'; // = @playwright/test + `ooo` fixture

test('search shows latest query', async ({ page, ooo }) => {
  await page.goto('/recipes');
  await page.fill('#q', 'apple');   await ooo.pending('searchA');   // request issued (not answered)
  await page.fill('#q', 'banana');  await ooo.pending('searchB');
  await ooo.settled();                                              // both delivered + declared render signal
  await test.step('ooo:assert:results-show-latest', async () => {
    await expect(page.getByTestId('result').first()).toContainText('Banana');
  });
});
```

- **Native mode** (no OutOfOrder env set): `ooo.*` only waits for the request or response events. There is no routing, so caching and service-worker behaviour stay native. The test must still pass with plain `npx playwright test`. That is the gate.
- **Named assertions** are `test.step` blocks with the `ooo:assert:` prefix. This uses an existing Playwright feature, so there is no new assertion API.
- **Manifest** (`ooo.config.ts`, versioned, checked in):
  - test ID and project;
  - declared operations: method, route template and business discriminators such as `q`;
  - schedules (`forward`, `reverse`, `sham`);
  - assertion IDs, timing bounds and budgets;
  - fixture `reset`, `ready` and `cleanup` commands, as argv arrays with no shell.
- **Kept out of git:** origin bindings, session handles and approval grants. They live in the private store. An approval is bound to a digest of the plan, the test file, its config and the fixture commands. Any change to those voids the approval.
- **What the coordinator runs for each attempt:** `playwright test <file> --grep <id> --workers=1 --retries=0 --project=<p>`, with an attempt ID, a schedule and an event-file path passed through the environment. Results come from the adapter's events plus the JSON reporter output, which includes the step names.

## 3. Experiment protocol

This follows Astra §4, compressed.

1. **Prepare.** Acquire the fixture lease and run `reset`. Then verify the fixture with `ready`: revision, principal and seed records. A login redirect counts as a failed prerequisite, not a finding.
2. **Native run.** Run the test uninstrumented. It must pass.
3. **Forward controls (3×).** Hold A until it is pending, then trigger B. Confirm the two requests overlap, then release A before B. All three must pass. Any failure stops causal grading.
4. **Treatment.** Same as a forward control, but release B before A. Where B's render is observable, check that it rendered before A is released.
5. **Sham.** A forward run with the same hold durations. If the sham also fails, the result is reported as timing sensitivity, not as an ordering finding.
6. **Confirm.** After one violating treatment, run 3 more pairs: a forward control plus a treatment each time, with the order counterbalanced across resets. The same named assertion must fail in all three.
7. **Dispositions.** `confirmed`, `intermittent`, `suspected`, `no-violation-observed (n)`, `inapplicable` (for example, A was legitimately cancelled) and `inconclusive:<code>`.
   - A finding counts as fixed only after the same number of valid treatment attempts.
   - A finding whose assertion or test changed, or that lost coverage, becomes `unevaluable`.

### Failure funnel

Record these stages on every job: requested → supported → reached → control-valid → intervention-verified → evaluated → confirmed.

Every case that stops early records:
- its first failed stage;
- a stable code, for example `OPERATION_AMBIGUOUS`, `CONTROL_FAILED`, `FIXTURE_DRIFT`, `NO_OVERLAP` or `SESSION_EXPIRED`;
- the observed fact;
- a remedy.

Record both first-attempt success and eventual success.

### Two separate state machines

- **Job state:** `queued → preparing → control → treatment → confirming → finalizing → completed`, or `failed`, `cancelled` or `interrupted`. This is the operational state.
- **Case verdict:** kept apart from the job state. A cancelled or interrupted job can never imply that the app behaves correctly.

## 4. What to reuse from V1

| V1 module | Decision |
|---|---|
| `src/engine/scope.ts` (`verifyTarget`, `isInScope`, `isReadOnlyMethod`, limiter, audit log) | **Port as is.** It becomes the authorization gate for origins and operations. |
| `src/detect/sanitize.ts` | **Port** into the projection layer. Flip it to an allowlist and test it with seeded secrets. |
| `src/engine/browser.ts` (fresh context, bounded close, WebSocket guard) | **Port the ideas** into the adapter. The developer's test now owns the browser. |
| `src/detect/fingerprint.ts` | **Port and version.** It identifies a candidate finding; it does not prove the cause. |
| `src/engine/guided.ts`, `src/contracts.ts` | **Mine them** for the manifest schema, then drop them. |
| `requestIdentity.ts`, `eligibility.ts`, `noiseMask.ts`, `dependencyGraph.ts` | **Park them.** V2 operations are declared, so none of these is needed for the first slice. Later they can power an "operation suggestion" drafting tool that sits outside grading. |
| `detect/engine.ts` (2,107 lines), `runner.ts` (1,361), `compare.ts` (1,124), `explorer.ts`, `journeys.ts`, `adaptive.ts`, `minimizer.ts`, `compoundPlanner.ts`, `fuzzer.ts` | **Do not port** them; V1 keeps them. These are what the rewrite replaces. |
| `dashboard/server/bridge.mjs` | **Keep for V1.** Carry its loopback, host and origin checks into the V2 HTTP surface. |
| `tests/` (the conformance, safety, scope, sanitize and hardening suites) | **Keep as V1 regressions.** Copy the scope and sanitize cases into the V2 tests. |
| Release tooling (`release-check`, `publish-image`, Dockerfile) | **Reuse unchanged.** |

**Runtime validation.** Use zod at every process boundary: the manifest, the event file, the IPC messages and the MCP inputs. The MCP SDK depends on zod anyway, so this adds nothing new.

## 5. Interfaces

### CLI (Stage 1)

- `outoforder test doctor | validate | plan | run <case> | status <job> | cancel <job>`
- `outoforder runs list | show | compare`

The `doctor` command reports these separately: missing browser, unsupported Playwright version, the project root and fixture readiness. It never downloads anything automatically.

### MCP (from Stage 2, read-only)

The server uses the stdio transport from the official SDK.

- **Tools:** `project_doctor`, `workflow_list`, `workflow_validate`, `findings_list`, `finding_get`, `coverage_get`, `run_list`, `runs_compare`, `evidence_get`. They take opaque IDs and return bounded, sanitized output.
- **Explicitly excluded:** URLs, shell commands, file paths and raw artifacts.
- **Later:** `workflow_propose`, a staged draft with a review diff.
- **Disabled:** `run_start` stays off until process isolation has been verified independently.
- **Clients:** Codex, Claude Code and Antigravity are each checked on their actual installed versions before any setup instructions are published.

### Dashboard (Stage 3)

- Reads the same projections as the CLI and MCP.
- The V1 report viewer stays.
- V1 reports open as historical records with unknown fields preserved. They are never re-run, and a V1 finding is never marked fixed because V2 did not see it.

## 6. Stages, owners and exit gates

| Stage | Member 1 (execution) | Member 2 (evaluation) | Member 3 (product) | Exit gate |
|---|---|---|---|---|
| **0. Contracts** | Adapter spike: native vs. instrumented run of one real test | Schemas (manifest, event, attempt, verdict), failure-code registry, protocol document | Tag the V1 freeze. Pin Mealie 3.31/3.32 and one unrelated pair. Build the independent harness. Recruit outside test authors. | Team signs off on the protocol. Both pairs reproduce 3/3 on each side in the independent harness. The spike shows the test unchanged in native mode. |
| **1. Vertical slice** | Fixture with hold/release, receipts and reset/ready/cleanup | Pure adjudicator and funnel. Filesystem evidence. | CLI path, report JSON, independent acceptance checks | Both pairs confirm, and their fixed builds show no violation. The invalid controls (no overlap, lost response, changed fixture, expired session, no-op reverse) all abstain with the right code. No app names in the core. |
| **2. Robust runtime** | Operation lineage, polling tolerance, recovery checkpoints | SQLite ledger (`node:sqlite`), leases, interrupted-job handling, diagnostics | Read-only MCP, client checks, packaging on Windows/macOS/Linux | At least 9 of 10 new development workflows reach a valid comparison. Forced interruptions keep partial records and quarantine the fixture. |
| **3. Shared product** | Isolation profiles, adapter compatibility matrix | Socket and IPC, approval digest, history diff | Dashboard, CI and MCP on the shared projections | Every client gives the same verdicts for the same stored run. Zero unauthorized starts. Zero seeded secrets leak. |
| **4. External validation** | Fix portability issues on the open corpus | Audit grading. Freeze metrics. | Run the sealed held-out set and outside onboarding sessions | Astra §6 laboratory and onboarding gates |
| **5. Beta → stable** | Runner-matrix maintenance | Rollback, retention and versioning | Four-week beta. Publish the scorecard. | Addendum §5 scorecard, unchanged |

Release labels: **engineering preview** after Stage 1, **developer beta** after Stage 3, **stable** only when the scorecard gates pass.

## 7. Open decisions, with the proposed default for each

| Decision | Default | Revisit when |
|---|---|---|
| Adapter API | `test.extend` fixture plus `test.step` naming (§2) | The spike shows a timing change in native mode |
| IPC | NDJSON event file per attempt | Stage 3: move to a per-user named pipe or Unix socket |
| SQLite driver | `node:sqlite` | Crash/recovery or packaging tests fail; the fallback is `better-sqlite3` |
| Fixture hooks | argv-array commands declared in the manifest, covered by the approval digest, never through the agent channel | Not planned |
| V1 report migration | Read-only import with a `legacy` provenance tag | Not planned |

## 8. First actions

1. Tag the V1 freeze. `v1.x` stays maintained for critical fixes only.
2. Member 2 writes `docs/v2/protocol.md` and the schemas, and all three members review them before anyone writes code against them.
3. Member 1 runs the adapter spike against the Mealie search test.
4. Member 3 stands up the independent harness for both pairs.

Do not hand the whole roadmap to a coding agent. Write one scoped spec per stage.

## 9. Known limits of this plan

- **Untested hypotheses:**
  - The adapter API.
  - The event-file IPC.
  - The `node:sqlite` choice. The only check so far is that it opens on Node 24.15.

  No spike, Mealie run or MCP client test has been done for this plan.
- **Security risk:** once the developer's test runs as a child process, OutOfOrder is executing arbitrary project code. The browser scope checks in `scope.ts` do not contain that process, so MCP execution must stay disabled until isolation is proven independently.

## 10. Split for two people

With two people, the work divides along the boundary in §1. **Person A** owns everything that runs code or touches the browser. **Person B** owns everything that decides, stores or reports. The shared contracts sit between them. B writes them and A reviews them, and neither side changes them alone.

| | Person A: execution and surfaces | Person B: evaluation and evidence |
|---|---|---|
| **Owns** | `adapters/playwright/`, `src/v2/coordinator/`, `src/v2/cli/`, later the dashboard wiring and MCP transport | `src/v2/domain/` (schemas, state machines, adjudicator, funnel, failure codes), `src/v2/evidence/`, `src/v2/projections/`, `docs/v2/protocol.md`, the independent harness and corpus |
| **Branch** | `feat/v2-execution` | `feat/v2-evaluation` |
| **Never edits** | `src/v2/domain/` (proposes changes to B instead) | `adapters/`, `src/v2/coordinator/` |

### Stage by stage

| Stage | Person A | Person B | Joint exit gate |
|---|---|---|---|
| **0. Contracts** | Adapter spike: one real Mealie test in native and instrumented mode, showing native behaviour is unchanged | Protocol document. zod schemas for the manifest, events, attempts and verdicts. Failure-code registry. Tag the V1 freeze. Pin Mealie 3.31/3.32 and one unrelated pair in the independent harness. | Both people sign the schemas. The spike passes. Both pairs reproduce 3/3 on each side in the harness. |
| **1. Vertical slice** | Hold/release fixture, receipts, the per-attempt event file, reset/ready/cleanup runner, `outoforder test` CLI | Pure adjudicator, funnel, filesystem evidence store, sanitized report projection, the invalid-control cases | §6 Stage 1 gate |
| **2. Robust runtime** | Operation lineage, polling tolerance, process-tree cancel, packaging on Windows, macOS and Linux | SQLite ledger, leases, interrupted-job handling, diagnostics, read-only MCP tool handlers | §6 Stage 2 gate |
| **3. Shared product** | Socket/IPC, dashboard wiring to the projections, MCP stdio transport and client checks | Approval digest, history diff, privacy tests on every projection | §6 Stage 3 gate |
| **4–5. Validation and release** | Fix portability on the open corpus. Maintain the runner matrix. | Run the sealed evaluation. Audit grading. Rollback and retention policy. | §6 Stage 4–5 gates |

### Rules that keep a two-person team honest

- **Cross-review:** each person reviews the other's pull requests to `domain/`, the adapter and anything to do with scope or privacy before merging.
- **Independence:** B labels the cases A integrates, and A never grades them. Two people cannot label the held-out set independently, so the Stage 4 held-out cases and labels come from outside maintainers. If that does not happen, V2 stays labelled as a preview.
- **Contracts first:** A codes against the Stage 0 schemas as published by B. During Stage 0, A's spike may use a local draft, and that draft is deleted once the schemas are signed.
- **No conflicts:** each person edits only their own directories. The only shared edits are `package.json` and the CLI registration. They go in small, separate pull requests.

## 11. Prompts for each person's coding agent

Give each agent one stage at a time. The prompts below cover Stage 0 and Stage 1. Write new prompts for later stages after the Stage 1 gate passes.

### Prompt for Person A

```text
You are working in the OutOfOrder repository on branch feat/v2-execution. You are Person A
(execution and surfaces) for V2.

Read first, in this order: AGENTS.md, V2_FINAL_ARCHITECTURE_PLAN.md (all of it),
docs/v2/protocol.md and src/v2/domain/ if they exist. Read V1 code only where the plan names it
(src/engine/scope.ts, src/engine/browser.ts). Do not read the rest of V1.

Scope: you own adapters/playwright/, src/v2/coordinator/ and src/v2/cli/. Do not edit
src/v2/domain/, src/v2/evidence/, src/v2/projections/ or any V1 code under src/engine, src/detect,
dashboard or demo-app. If you need a contract change, write it as a proposal in
docs/v2/proposals/<name>.md and stop.

Stage 0 task (do this first, then stop for review):
1. Create adapters/playwright/ as a package with @playwright/test as a peerDependency. Export
   `test` (test.extend with an `ooo` fixture) and `expect`.
2. In native mode (no OUTOFORDER_* env vars), `ooo.pending(op)` waits for the declared request
   to be issued and `ooo.settled()` waits for the declared responses. No routing at all.
3. In instrumented mode, intercept only the declared operations with context.route, hold the
   response, and release in the order given by the schedule in env (forward or reverse). Append
   every event (request seen, held, released, delivered, step start and end) to the NDJSON file
   named in env, with monotonic sequence numbers.
4. Prove it on one real test against a local Mealie 3.31 instance: the same test file passes
   with plain `npx playwright test`, then run it in forward mode and in reverse mode. Report
   whether native behaviour changed in any way (timing, caching, service workers).

Stage 1 task (only after Stage 0 is reviewed and the schemas in src/v2/domain/ are signed):
1. Coordinator: spawn `playwright test <file> --grep <id> --workers=1 --retries=0
   --project=<p>` per attempt with argument arrays (never a shell). Pass the attempt ID, schedule
   and event-file path in env. Run fixture reset/ready/cleanup commands from the manifest as argv
   arrays. Enforce deadlines. Kill the whole process tree on cancel or timeout.
2. Run the protocol in plan §3: native, 3 forward controls, treatment, sham, and confirmation
   pairs. Hand all events to B's adjudicator. Do not decide verdicts yourself.
3. CLI: `outoforder test doctor | validate | plan | run | status | cancel`, registered alongside
   the V1 commands without changing them.

Rules:
- Targets are loopback-only, authorized, disposable local instances. Reuse verifyTarget and
  isInScope from src/engine/scope.ts. Never scan an external host.
- Do not commit, push, delete files you did not create, or add dependencies beyond
  @playwright/test (peer) and zod.
- Add tests next to each feature. Run them and report the actual output. Do not claim a pass
  for anything you did not run.
- Stop at the end of each stage. Report: what you built (paths), the commands you ran and their
  results, what is unverified, and any contract change you need from Person B.
```

### Prompt for Person B

```text
You are working in the OutOfOrder repository on branch feat/v2-evaluation. You are Person B
(evaluation and evidence) for V2.

Read first, in this order: AGENTS.md, V2_FINAL_ARCHITECTURE_PLAN.md (all of it),
V2_ARCHITECTURE_ASSESSMENT.md sections 4 and 6, and OutOfOrder_V2_Architecture_Addendum.md
sections 3B, 3C and 5. Read V1 code only where the plan names it (src/detect/sanitize.ts,
src/detect/fingerprint.ts, src/contracts.ts, src/engine/guided.ts). Do not read the rest of V1.

Scope: you own src/v2/domain/, src/v2/evidence/, src/v2/projections/, docs/v2/ and the
independent harness. Do not edit adapters/, src/v2/coordinator/, src/v2/cli/ or any V1 code.

Stage 0 task (do this first, then stop for review):
1. docs/v2/protocol.md: the experiment protocol from plan §3, the dispositions, the funnel
   stages, the job and verdict state machines, and the exclusion policy. Write it down before
   any results exist.
2. src/v2/domain/schemas.ts: zod schemas for the manifest, the adapter event (NDJSON line),
   the attempt record and the case verdict. Each one carries a schema version.
3. src/v2/domain/failureCodes.ts: a registry of stable codes (OPERATION_AMBIGUOUS,
   CONTROL_FAILED, FIXTURE_DRIFT, NO_OVERLAP, SESSION_EXPIRED, LOST_RESPONSE, NOOP_TREATMENT,
   and others the protocol needs), each with a phase, the expected condition and a remedy.
4. Independent harness (separate from the product code): pin Mealie 3.31.0/3.32.0 and one
   unrelated buggy/fixed pair. Show each pair reproduces 3/3 on each side, without using any
   OutOfOrder code.

Stage 1 task (only after both people sign the Stage 0 schemas):
1. src/v2/domain/adjudicate.ts: pure functions from attempt records to a case verdict and
   funnel counts, following the protocol exactly. No I/O.
2. Tests for the invalid controls: no overlap, lost response, changed fixture, expired
   session, no-op reverse. Each must give `inconclusive` with the right code and never
   `confirmed`.
3. src/v2/evidence/: an append-only filesystem store with one directory per attempt and an
   immutable manifest (source revision, versions, plan digest, seed, timings).
4. src/v2/projections/: a sanitized report projection built on an allowlist. Port the
   relevant parts of src/detect/sanitize.ts and test with seeded secrets.

Rules:
- Never weaken the protocol to make a case pass. A failed control abstains. Missing
  evidence stays missing. A cancelled job never means "no bug".
- You label the cases Person A integrates. Freeze labels before seeing any tool output.
- Do not commit, push, delete files you did not create, or add dependencies beyond zod.
- Add tests with each feature. Run them and report the actual output.
- Stop at the end of each stage. Report: what you built (paths), the commands you ran and their
  results, what is unverified, and any schema change Person A has asked for.
