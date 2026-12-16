# OutOfOrder V2 | Independent architecture assessment

15 December 2026 · Decision proposal · Research only

**Build a local reliability extension for developer-owned Playwright tests. Rewrite the experiment engine behind a new service boundary in parallel with V1.** Start with one claim a reviewer can verify. Given the same seeded search and two overlapping reads, delivering the earlier answer last repeatedly breaks a named assertion that passes under forward delivery. A successful run says something about that assertion under that schedule. It says nothing about untested workflows.

The strongest evidence for investing is the guided Mealie pair. The strongest reason to change direction is how much knowledge it took to produce that pair. Make that knowledge explicit, reviewable and reusable. Defer broad exploration until it beats a human-authored starting point on time to a valid comparison.

## 1. Evidence and diagnosis

I checked [upstream main at 0032ebe](https://github.com/out-of-order-riu/out_of_order_rack_it_up/tree/0032ebebb67daeaf9de5cb7fb65ede40de97c4e1) in a separate shallow clone. Its src tree matched workspace 2d057ac. Source locations below refer to main unless dated otherwise. Historical reports and ignored artifacts marked H are from the sibling outoforder checkout (HEAD 14d3113), including experiments on other revisions. These are inspections of existing results. I did not rerun applications, tests, installs or benchmarks. Historical failures describe mechanisms and do not establish today's failure rate.

| Evidence | Observation | Inference and limit |
|---|---|---|
| H, BENCHMARK_REPORT.md, tracks B and A, adaptive seed 1337 | Across 34 behavioral scenarios, assisted confirmation found 19/19 buggy cases, unassisted 4/19. Both had 0/12 false-positive scenarios and three expected inconclusives. Assisted finding precision was 95.2%. | Even with modeled execution, knowing the rule changes recall dramatically. Scenario precision can hide extra findings. The executor already receives a scenario. No installation, authentication or workflow acquisition is measured. |
| H, OSS_GENERALIZATION_VALIDATION_REPORT.md, A/B evidence and verdict, d8409e7 | Zero of two independently demonstrated external defects reached. Even authenticated Mealie attributed an interaction to ratings. Jellyfin's subtitle editor remained busy through 21.1 s after failed requests. Its healthy comparator was a successful response on the same build. | Both are end-to-end misses. Neither estimates sensitivity conditional on a valid experiment. Jellyfin has no verified fixed build here and no proof of a permanent hang. |
| H, JOURNEY_RELIABILITY_INVESTIGATION.md, What broke, then [stabilization report](JOURNEY_RELIABILITY_IMPLEMENTATION_REPORT.md), Scope and files | A new document lost transient UI state. A synchronous launcher could disappear from the generated journey. Clicking then typing during discovery differed from filling during replay. Later work added activation, focus checks, guided execution and baseline diagnostics. | The earlier replay defect was real and partly corrected. Activation alone cannot reconstruct dependencies, key events or task intent. Preserve the regression tests. |
| H, runs/mealie-8993-ground-truth-v331.json and v332 counterpart, inspected counters | Independent harness recorded stale results 3/3 versus 0/3, zero harness failures on either build. | Establishes a usable control pair under that harness. These trials earn no product detections. |
| [Mealie milestone](MEALIE_MILESTONE.md), table and implementation | Three forward controls on each version. On 3.31.0 a reversal plus 3/3 confirmations exposed Apple Pie under banana. On 3.32.0 one evaluated reversal stayed correct. Guided runs took 40.46 and 25.42 seconds respectively. | Positive feasibility evidence with unequal replication. The profile route, warm-up, session, seeded recipes, overlapping inputs and controlled Date were consequential. The original sequential wait removed overlap. Neither automatic discovery nor natural-clock reliability follows. |
| [Robustness validation](ROBUSTNESS_VALIDATION.md), problems and exclusions, local runs/robustness-metrics.json | Of 19 JSON entries, 4 have reliability.status completed, 11 not-requested and 4 no such status. The buggy filter records replayed=false, an inconclusive workflow and no requested reliability check. Ranking and a longer first wait repaired specific fixture failures. | These records have different purposes. Dividing four by nineteen would misstate the success rate. A functional test can pass precisely because the tool correctly abstained. |

### Where the comparison disappears

The unit of value is a valid counterfactual. For a known bug the probability of confirmation factors into conditional probabilities of reaching the workflow, reproducing its preconditions and control, applying the intended schedule, observing a discriminating outcome and reproducing the violation. This is a chain rule, with no independence assumption. Improving the last stage cannot recover the cases lost upstream.

1. **Reach.** Ranking visible elements allocates a budget. It cannot express “open a dialog, transfer focus, select a language, then retry.” Page identity collapses several states at one URL. Observing traffic near an action also admits polling. An authenticated session supplies access but no task model.
2. **Replay.** A locator can succeed while the intended event sequence never fires. Global quiet can fail on a healthy polling app or occur before a debounce fires. Waiting for the first result can actively prevent the race. Separate actionability, application readiness, concurrency barriers and outcome observation.
3. **Compare.** The identity signature includes method, normalized URL, optional body, step, initiator and occurrence. Eligibility intersects unambiguous keys across baselines. A changing seed can erase the relevant key. Conversely, two retries can exchange ordinal positions without preserving meaning. An unrelated changing request need not erase every key, but can undermine whole-run comparison. Never solve this by dropping all timestamps or query values.
4. **Judge.** A changed screenshot may be a valid recommendation. An unchanged shell can hide stale data. A visible error can be correct recovery. A test that checks banana before the late response can pass on both builds. An outcome needs an owner, observation window and relevant state.
5. **Explain.** A single inconclusive result compresses distinct remedies. V1 already separates workflow and reliability in the CLI. The missing link is durable evidence of which prerequisite failed, consistently available across clients.

**Intrinsic limits** include unknown business intent, hidden server state, nondeterminism, incomplete observation and combinatorial schedules. Some applications legitimately cancel earlier reads. **Engineering choices** include losing action history, tying semantics to request serialization, using elapsed time as readiness, controlling browser state alone and making the CLI assemble experimental policy. Those are fixable. Manual declaration of correctness is a reasonable cost. Repeatedly reverse-engineering why a run failed is avoidable.

## 2. Component decisions

Paths in this table are relative to src unless specified. A verdict applies to the responsibility, with salvageable parts called out.

| Responsibility | Decision | Evidence and disposition |
|---|---|---|
| Browser execution and lifecycle | REFACTOR | engine/browser.ts:9–35 and engine/runner.ts:865,1256 already provide fresh contexts and bounded closing. Preserve isolation and scope checks. Give a supervised worker ownership of each attempt, including pending routes, deadlines, disposal and forced shutdown. Record blocked service workers and reduced motion as fidelity constraints. |
| Automatic discovery as the default | REMOVE | engine/explorer.ts:98–130, explore and detect/journeys.ts generate candidates and templates. Retain an optional draft generator outside grading. Never count discovered actions as workflows tested. |
| Recording | REFACTOR | engine/recorder.ts:19–33,62 constrains imported selector data to simple IDs. Keep strict data validation. Produce an editable draft with missing preconditions and assertions highlighted. Reject unsupported steps without silently skipping them. |
| Replay | REWRITE | engine/runner.ts:940–1001 branches on outcome and query pair. Let the project's test execute its own actions unchanged. A small adapter emits named checkpoints. Only support declarative replay where it maps losslessly to the same protocol. |
| Synchronization | REWRITE | runner.ts:944,990 uses bounded network idle on specific paths. Use scoped event subscriptions installed before actions, observable UI postconditions and explicit release barriers. Deadlines terminate waits and retain the last observation. |
| Sessions and fixtures | REWRITE | browser.ts:16–23 imports storage state. Fresh contexts cannot roll back a database, refresh a revoked session or reset a queue. Define a project-owned fixture lease, reset proof, synthetic principal check and cleanup receipt. |
| Request identity and comparability | REWRITE | detect/requestIdentity.ts:180–210 and detect/eligibility.ts:4–30 mix transport detail and recurrence. Separate raw occurrence, semantic operation and comparability decisions. Preserve conservative ambiguity handling. |
| Correctness contracts | REFACTOR | engine/guided.ts, contracts.ts and engine/cli.ts:275–278 already admit declared intent. Reuse bounded assertions and bindings. Elevate named developer assertions and distinguish prerequisites from verdicts. |
| Detection and classification | REFACTOR | detect/engine.ts:856–982,1208–1255 combines budgets, execution and eligibility. Extract pure adjudication over immutable observations. Preserve the applied-intervention requirement, separate suspicion and repeated confirmation. Disable adaptive search and minimization initially. |
| Evidence and reproducibility | REFACTOR | detect/sanitize.ts, detect/fingerprint.ts and MEALIE_MILESTONE.md show useful projections and local bundles. Add immutable per-attempt manifests, versioned fingerprints, environment differences and evidence expiry. A fingerprint identifies a candidate, never proves causation. |
| Diagnostics | REWRITE | engine/cli.ts:363–395 aggregates observations and fallback reasons. Persist the first failed prerequisite and causal chain per attempt. Distinguish unsupported, blocked, environment failure, invalid comparison and observed violation. |
| Orchestration | REWRITE | dashboard/server/bridge.mjs:60–64,253,322–334,392–395 owns spawning, session forwarding and termination while CLI owns policy. Move both responsibilities to one service with one job ledger. |
| Tests | REFACTOR | Keep executor conformance, mock scenarios, browser matrix and export tests as regressions. Add independently maintained application trials and packaged-client tests as release gates. |
| Installation and onboarding | REFACTOR | docs/distribution.md, Runtime, documents compiled CLI, setup, UI and demo. Keep packaged local setup. Add a project-pinned adapter, compatibility doctor and first real control run before offering a demo. |

The earlier robustness report flags a missing CI invocation. Current [.github/workflows/functional.yml](.github/workflows/functional.yml#L41-L50) explicitly runs latest-query.mjs on Ubuntu. That specific gap closed. The larger problem survives. A fixture written around a known action grammar, a simulated executor and a UI test importing a valid report each bypass a different failure boundary. Even real Chromium on custom fixtures shares the authors' assumptions about IDs, data, timing and recovery. The robustness report describes correcting a healthy fixture after seeing a finding. That can be good regression maintenance, but it consumes independence. Freeze evaluation labels before seeing tool output.

## 3. Product choice

| Direction | Reliability potential | Developer effort | Maintenance and practical role |
|---|---|---|---|
| Standalone scanner | Low semantic confidence on unknown apps | Tiny initial cost, high triage cost | Expanding UI heuristics indefinitely. Retain offline report viewing and opt-in suggestions. |
| Existing test suite | High reach for covered paths, assertions may finish early | Small for compatible suites, high without tests | One adapter per runner. Best route into CI and code review. |
| Record and replay | Useful for linear flows, fragile across UI and session changes | Easy capture, recurring repair | Good authoring aid. Requires reviewed locators, reset and outcome. |
| Contract-only workflow language | High precision within its vocabulary | Duplicates existing test code | Useful for small read-only checks. Avoid building a second general test framework. |
| Agent-led setup | Can locate tests and propose missing assertions, cannot certify intent | Review replaces some authoring | Client-dependent quality. Keep models outside verdicts and execution authority. |
| **Hybrid** | Existing workflow plus explicit experiment and independent controls | One reviewed registration per behavior | One execution protocol, optional authoring surfaces. Best balance for maintainers with tests. |

The initial audience is a maintainer who can run a deterministic local browser test. Users without tests get a guided path later. Automate trace collection, unique-match suggestions, bounded scheduling, control validation, repetition and evidence comparison. Developers supply permission, fixture reset semantics, business keys, acceptable alternatives and the deadline that matters. Agents can propose these from code and explain a result. They cannot establish truth by agreement with the detector.

## 4. Architecture from scratch

### Primary workflow

1. Install a pinned project dev dependency and matching Playwright adapter. Run a local doctor against the installed package, Node, runner version, browser binary, writable private store, project root and fixture availability. Distinguish missing browser from unsupported version and offer the exact local remedy. No automatic downloads during an agent request.
2. Pick an existing passing test. In a reviewed test change, opt in via a [Playwright fixture](https://playwright.dev/docs/test-fixtures), identify the two logical reads and add an assertion after the last relevant response has been processed. Preserve the ordinary uninstrumented test path. A reporter alone sees outcomes too late to coordinate delivery.
3. Register a versioned manifest in the repository. It names a stable test ID, project, fixture profile, allowed operations, checkpoints, assertion IDs, timing bounds, schedules and resource ceilings. Store machine-specific origin bindings, trust grants and session handles outside version control. Validate statically before launching project code.
4. Review the effective plan locally. Run the native test and an instrumented forward control. Show unmatched operations and assertion coverage. Only then offer a bounded reversal. Save a sanitized comparison and a local replay reference. Repeat against a fix using the same experiment version.

### One service, three adapters

Use a local modular monolith. CLI, dashboard and stdio MCP translate typed requests into a shared application API. A single project coordinator owns a private local IPC endpoint, authorization, SQLite metadata, append-only attempt events and a bounded worker queue. Use an OS-user-restricted named pipe or Unix socket and a per-project lock. No public listener or distributed scheduler. An on-demand coordinator can exit after jobs drain. Keep the dashboard's loopback and same-origin restrictions. UI code must never construct engine command lines.

| Layer | Owns | Must never decide |
|---|---|---|
| Project registry and policy | Canonical project root, schema validation, resolved plan digest, grants, budgets | Whether the app behaved correctly |
| Experiment domain | State transitions, comparability, classification, coverage and diff rules as pure functions | Browser calls, file paths or client formatting |
| Coordinator | Job IDs, idempotency, fixture leases, deadlines, cancellation, event persistence | Application-specific selectors and expectations |
| Runner adapter and isolated worker | Approved project test invocation, browser events, local operation matching, schedule receipts, assertions | Final confidence or permission expansion |
| Evidence store and projection | Immutable manifests, restricted artifacts, redaction, retention, stable read models | Test execution or agent instructions |

Persist an accepted job and plan digest transactionally before acknowledging it. Use queued → preparing → control → treatment → confirming → finalizing → completed, with failed, cancelled and interrupted terminal states. Job completion and scientific verdict are separate. Deduplicate starts by project, plan digest and client request key. Serialize by fixture lease. Default to one worker per project. A worker heartbeat and lease expiry detect abandonment. On restart mark unfinished trials interrupted, quarantine dirty fixtures and require a fresh reset. Never silently resume halfway through a response pair.

Cancellation is idempotent. Stop admission, signal the worker, unblock pending routes, close contexts, clean fixtures and terminate the owned process tree after a bounded grace period. Persist cleanup failure even if cancellation succeeds. Preserve partial evidence without grading it. A disconnected client can reattach by job ID. A cancelled polling request has no effect on the experiment.

### The experiment contract

**Example.** The developer names search A and B by action checkpoint and query value. Both use the same synthetic tenant and known recipe revision. The result must eventually represent B and remain B after A finishes and the app signals render completion. If intermediate stale rendering matters, declare a separate continuous observation. An eventual assertion alone can miss it.

* Before every attempt acquire an isolated fixture or restore a snapshot. Verify revision, principal role, expected records, feature flags, clock policy and ready state. A login redirect is a failed prerequisite. Release and verify cleanup even after browser failure. Keep setup privileges outside the browser test interface.
* Execute the same test in separate runner invocations with retries disabled, fixed project and worker count, and explicit attempt IDs. Reject ambiguous test selection, untracked setup dependencies and conflicting routing. Attach observation before navigation. Check native versus instrumented behavior because [Playwright routing](https://playwright.dev/docs/api/class-browsercontext#browser-context-route) disables HTTP caching and service workers can bypass interception. Mark unsupported fidelity requirements explicitly.
* Use two projections of each event. The worker keeps a transient request ID and exact matching data locally. The domain receives operation ID, checkpoint, method, route template, declared business discriminators, attempt lineage and redacted equivalence tokens. Permit ignoring a field only within a reviewed operation after a differential test establishes that distinct business inputs stay distinct. Preserve tenant, pagination and meaningful dates. An ordinal alone never disambiguates concurrent retries.
* Before treatment, require unique expected operation matches, equivalent relevant response data, passing controls and consistent causal order up to intervention. Compare by declared operations, independent of incidental polling. Surface unexpected traffic. If it may affect the assertion and cannot be classified, abstain. Compare relevant response content after capture as well. Never require identical post-intervention behavior, which could erase the defect.
* For both schedules wait for A to be pending, then trigger B without waiting for A's result. Verify overlap and capture both answers. Release A then B for the forward control and B then A for treatment. Record release, browser completion, cancellation and application observation separately using monotonic sequence numbers. A route command alone proves no render. Where observable, verify B rendered before releasing A. Record hold durations and match delay budgets. Add a same-delay forward sham to isolate delay sensitivity. If it fails too, report timing sensitivity without attributing it to inversion.
* If A is legitimately cancelled, report the observed cancellation and mark reversal inapplicable. Test cancellation as a separate contract if requested. A missing response, ambiguous match, uncontrolled reset or unmet barrier invalidates that attempt. Never turn a runner timeout into an application hang. For recovery use a declared deadline, evidence the fault occurred and an explicit allowed recovery state.

**Adjudication.** First run three fresh forward controls. Any failed control blocks causal grading and is reported separately. After a valid violating treatment, require three further valid paired replications with passing forward controls and the same assertion failure in all three. Counterbalance pair order across resets. Fix budgets before running and retain every failed or invalid trial. A mixed outcome is intermittent, an unexplained diff is suspected, an invalid prerequisite is inconclusive, and valid passing treatments are “no violation observed” with counts. Three successes are a reproducibility rule, not a statistical guarantee. For fix verification repeat at least the original treatment count. Report “no longer reproduced” only when comparable valid trials meet that floor. A changed assertion, missing workflow or expired evidence cannot resolve a finding.

**Evidence.** Store source revision and dirty digest, runner/browser/OS versions, build and fixture IDs, test and assertion hashes, normalized plan, environment flags, seed, trace of checkpoints, expected versus observed order, assertion result, control links, timings and cleanup. Identify a finding by stable workflow, contract, operation roles and schedule family. Store build separately. Compare histories only after compatibility checks, listing allowed differences such as the app revision. A replay reconstructs the recipe and rechecks preconditions. It cannot guarantee identical browser scheduling.

Every failure carries phase, stable code, expected condition, safe observation, affected attempt, evidence reference and remediation. For example, OPERATION_AMBIGUOUS reports two matching reads at B and suggests reviewing retry lineage. CONTROL_FAILED points to the failed native assertion. FIXTURE_DRIFT names the changed revision. Keep denominator counts for requested, supported, started, reached, control-valid, applied, evaluated and confirmed, with mutually exclusive first-stop reasons.

## 5. MCP as a first-class client

Provide a locally installed, version-pinned stdio entry point with an explicit project root. Follow the [MCP stdio transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). Reserve stdout for protocol messages and use sanitized stderr for diagnostics. Negotiate capabilities. Require only ordinary tools and bounded JSON results with a concise text fallback. Treat notifications, resources, interactive prompts and extended task support as optional. No model provider dependency.

| Proposed tools | Inputs and outputs |
|---|---|
| project_doctor, workflow_list, workflow_validate | Project-bound IDs and schema version. Return readiness, supported schedules, missing contracts, effective plan digest and approval state. Static inspection only. |
| workflow_propose | Stage a data-only draft referencing a known test. Return a review diff. Local developer approval registers it. No arbitrary code, path or command fields. |
| run_start, run_status, run_cancel | Approved workflow and schedule IDs, digest and idempotency key. Return job ID immediately, then phase, counts, deadline, terminal reason and event cursor. Enforce ownership. |
| run_list, coverage_get, findings_list, finding_get | Paginated project-scoped history and structured dispositions with assertion IDs, control counts, applied schedules, confidence basis and next action. |
| evidence_get, runs_compare | Opaque evidence IDs or two authorized run IDs. Return bounded sanitized excerpts, compatibility differences, new, persistent, absent and unevaluable findings. |

Generate example launch configurations for Codex, Claude Code and Google Antigravity from one resolved executable, argument vector and project root after testing each client. Verify actual installed versions with a fourth generic MCP harness. Test spaces in paths, Windows process startup, initialization, schema fallback, reconnect, cancellation and denied requests. Publish a dated compatibility matrix. This is a target, not a claim of current client support.

**Authority stays local.** Start read-only. A human reviews the project code, exact synthetic fixture, developer-owned loopback origin, allowed read operations, schedule, budgets, evidence policy and expiry outside the agent channel. Bind approval to the resolved digest including executable test/config dependencies. Changes invalidate the grant. Allow preapproved bounded CI runs with equivalent scope. Project files, client assertions of consent and page text cannot grant authority. No arbitrary URLs, shell commands, browser primitives, credentials, raw storage state or general filesystem reads in MCP.

Project tests and setup execute code. Browser request checks alone cannot constrain the Node process. Run approved fixtures in a restricted local environment with explicit network isolation, limited mounts and a minimal environment. Deny unrelated destinations and redirects, enforce scope independently of scheduling, and disable agent execution when isolation cannot be established. Use disposable local data even for GETs. Keep privileged fixture setup developer-controlled. Require separate review for any future write support.

Project safe fields into evidence by allowlist before persistence. Default off for raw payloads, screenshots, DOM, traces and console text. Keep opt-in raw artifacts private, time-limited and outside MCP. Redact error paths, exclude session files, treat application text as untrusted data and support deletion with an expired-evidence marker. Test every projection with seeded sensitive values. The coding agent may draft a test patch, explain evidence and suggest a fix. It cannot approve its own patch, choose new targets, change labels or certify the fix.

## 6. Validation that could disprove the recommendation

All numbers below are proposed gates. No V2 performance has been measured. Freeze the supported envelope, effort budget, sample, labels, grading rules and exclusions before evaluating a release candidate. Publish a flow table including refusals and unsupported workflows. Do not shrink the denominator after seeing failures.

### Experimental design

1. An independent evaluator pins authorized local OSS revisions and synthetic data. Verify a historical buggy/fixed pair with a separate harness, independent observation and issue or patch evidence. Require three reproducible trials per side for the deterministic cohort. Keep intermittent cases in a separate prospective cohort. Include same-build healthy schedules, correct cancellations, valid retries, legitimate alternative results and injected harness failures. A healthy schedule alone cannot certify a fix.
2. Use Mealie as an open calibration case. Keep Jellyfin as a reach and recovery challenge until a verified pair exists. Add independently selected applications with polling, dynamic keys, SPA dialogs, slow hydration, background refresh and session expiry. Reproduce only in disposable, explicitly authorized developer-owned environments. No live OSS services.
3. Have maintainers unfamiliar with internals supply ordinary tests and expected outcomes before seeing product output. Split by application family, including forks, rather than by route. Hold back entire applications and labels from engine authors. Once debugged, move a case to regression and replace it. Keep a sealed reserve for retests.
4. Run native, instrumented control, sham and treatment from fresh equivalent fixtures in randomized blocks. Blind reviewers to build labels. Require agreement on the precise broken contract. Two reviewers adjudicate unexpected findings with an independent rerun and document disagreements. A different genuine defect cannot earn credit for the seeded one.
5. Compare V1 automatic, V1 guided and V2 with the same task brief, time ceiling and hardware. Report existing-test and from-scratch cohorts separately. Include authoring, install, reset and diagnosis time. Record both first attempt and eventual success. Run a no-agent arm to measure product value independently.

### Release scorecard

Use at least 12 held-out application families, 50 distinct paired defect workflows and 150 distinct verified negative cases including the fixed counterparts. Cap any family at 20% of each cohort. If the corpus is unavailable, ship a narrower preview and disclose the counts. These sizes are evidence requirements for broad claims, not a timetable.

| Metric | Proposed gate and denominator |
|---|---|
| Reach and replay | At least 90% of preregistered in-scope workflows reach the named checkpoint on first setup. At least 98% of scheduled clean control attempts reach the checkpoint and pass across ten fresh attempts per workflow. Report per-app tails and repeated failures. |
| Intervention fidelity | At least 95% of planned applicable treatments have independent order or fault receipts. Zero confirmed findings on deliberate no-op, ambiguous, cancelled-before-delivery or corrupt-evidence controls. |
| Inconclusive rate | At most 10% of in-scope workflow/schedule cases lack a valid verdict within budget, including setup, partial, infrastructure and unexpected unsupported failures. Publish out-of-scope demand separately and show all-request yield. |
| False negatives | At least 80% end-to-end confirmed recall across all known positives, counting unreached, intermittent-only and inconclusive positives as missed. At least 90% conditional recall among valid evaluated positives. Show both confusion tables and reasons for the gap. |
| False positives | Zero false confirmations in at least 150 evaluated distinct negatives. Replace no failed attempts in the published cohort. Report false confirmations divided by evaluated negatives, abstentions separately, and finding-level precision of at least 95% after deduplication. Publish suspected alerts per workflow. |
| Independent reproduction | A second operator reproduces at least 90% of confirmed cases from the saved recipe on a fresh machine. At least 95% of fixed counterparts complete the matched schedule with no violation. Missing trials never count as fixes. |
| Portability | Test clean packaged installs on Windows, macOS and Linux with each supported Node/Playwright combination and pinned Chromium. Require every critical smoke case on each OS, including paths with spaces, teardown and reattachment. Publish unsupported combinations. |
| Onboarding | At least 24 of 30 first-time maintainers with an existing test reach a valid comparison within 30 minutes without staff help. Start at install, include failures and report median and p90 with timeouts. Track users without tests separately. |
| Beta and operations | At least ten independent teams over four weeks, seven repeating on a later revision, at least five independently verified actionable findings or regression checks adopted. Zero observed scope escapes, sensitive exports or orphan workers in the release matrix. Require cancellation p95 under ten seconds over 100 forced cancellations across phases. |

Report raw counts, micro and per-application macro rates, 95% intervals and application-cluster bootstrap sensitivity. Replays are nested observations. They cannot inflate the number of independent defects. With zero false positives in 150 independent negatives the one-sided 95% binomial upper bound is about 1.98% using 1 − 0.05^(1/150). Correlated cases weaken that reassurance. Never market a universal error bound. Predeclare a stop for any unauthorized execution, privacy failure or confirmed verdict without receipts. If reach improves but onboarding fails, reduce adapter friction before widening scope. If blinded conditional recall stays low, revisit the oracle and intervention model before investing in more clients.

## 7. Technology and rewrite decision

**Keep TypeScript, Node.js and Playwright, initially Chromium only.** Their fit is demonstrated by the existing browser control pair, typed contracts and packaged runtime. The dominant losses occur at semantic boundaries. Changing runtime languages would leave them intact. Use runtime schema checks at all process boundaries. Pin and test the adapter against an explicit runner range. Use SQLite locally for transactions, leases and history, with large content-addressed artifacts outside the database. Validate crash recovery and packaging before committing to a driver.

| Strategy | Judgment |
|---|---|
| Incremental changes throughout V1 | Lowest immediate churn, but each new experiment still crosses CLI, bridge, runner branches and detector accounting. Hard to establish a single source of truth while preserving old output semantics. |
| Full parallel V2 product | Clean isolation but duplicates packaging, dashboard, policy and regression maintenance for a three-person team. Parallel development is useful as a migration technique only. |
| **Partial engine rewrite behind a parallel V2 entry point** | **Choose this.** Replace experiment orchestration, replay protocol, comparability and persistence together. Bring over tested primitives through explicit ports and compare evidence against V1 before switching defaults. |
| Complete rewrite | Discards hard-earned browser cleanup, conservative grading, redaction tests and working distribution without evidence that those foundations prevent success. |

Reuse scope policy and sanitized projections only after adversarial input and privacy regression checks. Port browser primitives, fixture tests, comparison rules, report components and package smoke checks individually. Do not wrap the old CLI as the new service. Consider a different browser backend only after repeated independent cases demonstrate an observation gap. Consider a native supervisor only if measured cleanup failures survive process isolation. Avoid a cloud coordinator until local concurrency is a measured bottleneck.

## 8. Master roadmap for three developers

Each phase consumes the prior gate. Developer C owns evaluation infrastructure while independent maintainers retain withheld labels. Rotate cross-review of the experiment rules and runner. No developer grades their own new fixtures as external evidence.

| Phase and dependency | Developer A | Developer B | Developer C | Deliverable and exit gate |
|---|---|---|---|---|
| 0. Freeze claims before coding | Specify test-selection and checkpoint interface | Define decisions, evidence schema and invalid states | Pin controls, recruit independent authors and freeze scoring | Reviewed protocol, known Mealie pair, one unrelated local pair and invalid controls. Independent harness demonstrates both pairs 3/3 each side. |
| 1. Prove one vertical slice after protocol | Integrate one ordinary Playwright test, fixture reset and forward/reverse barriers | Implement pure validity rules, receipts and local CLI service | Compare native, sham and treatment evidence with independent harness | Both open pairs satisfy confirmation and matched fixed reruns. Zero confirmations on missing overlap, expired session, lost response and changed fixture. No app names in core logic. |
| 2. Generalize after causal proof | Add operation lineage, polling and recovery checkpoints | Add ledger, lease recovery, process supervision and diagnostic codes | Test reset drift, package paths, cancellation and fresh independent tests | At least 9/10 new development workflows reach valid comparisons. All forced interruption cases retain partial records and release or quarantine fixtures. |
| 3. Integrate after stable service | Build isolation profiles and adapter compatibility checks | Add stdio tools, IPC, approval digest and history diff | Wire dashboard and CLI to same projections, test named clients | Identical decisions and coverage for the same stored run in all clients. All four client harnesses pass lifecycle checks. No unauthorized starts or seeded secret exports. |
| 4. Challenge before default switch | Fix portability on open corpus | Audit grading, evidence migration and reproducibility | Coordinate sealed evaluation and external onboarding | Frozen candidate meets section 6 laboratory and onboarding gates. A failed holdout becomes development data. Retest on fresh applications. |
| 5. Release after field evidence | Maintain runner matrix and troubleshooting | Finalize rollback, retention and version policy | Operate beta and publish anonymized scorecard | Four-week beta gates met, independent review of scope and evidence complete, rollback rehearsed. Otherwise retain preview status. |

**Migration.** Freeze V1 feature work except critical fixes. Keep the V1 binary and reports readable. Introduce opt-in V2 with separate storage and explicit schema versions. Import legacy reports as historical observations with unknown fields preserved. Convert supported guided plans to drafts with a list of missing semantics. Never import sessions or permissions, silently rerun a project, or mark a V1 finding fixed from a V2 absence. Dual-run only approved disposable controls. Diff reach, applied schedules and verdicts separately. Switch defaults after the gates, retain a documented V1 fallback and remove legacy execution only after users can export history.

**Major risks and responses.** Test-runner hooks may alter timing, so require native equivalence checks. Fixture resets may dominate cost, so measure reset latency before parallelizing. Operation aliases may merge distinct requests, so maintain collision controls. Approval fatigue may encourage excessive grants, so offer narrow reusable profiles with expiry. Suite upgrades may invalidate stored recipes, so version every adapter and reject unsupported replays. Keep setup time visible alongside detection quality.

**Postpone** other runners, browser families, remote workers, autonomous discovery, generalized recording, service-worker-dependent flows, write experiments, adaptive compound schedules and AI summaries. **Abandon** universal URL-only assurance, global removal of volatile fields, screenshot differences as proof and leaderboard improvements as a release objective.

## 9. Final judgment

1. **Five biggest mistakes.** Treating page actions as workflows, using browser progress as application readiness, treating fresh contexts as sufficient fixture isolation, confusing transport recurrence with business identity, and measuring detector success without requiring independent end-to-end coverage.
2. **Viable?** Yes, as a controlled regression tool for named behaviors. The evidence does not support a general autonomous bug finder.
3. **Rewrite?** Yes. Rewrite the experimental core and keep proven primitives.
4. **From scratch?** A local typed service with an isolated test worker, explicit experiment state machine, pure adjudicator and versioned evidence ledger.
5. **Primary workflow?** Start with a passing developer test, register one contract, verify controls, change one schedule and rerun against the fix.
6. **MCP's role?** Make that service available to agents through approved jobs and structured evidence. Keep authority and grading outside the model.
7. **Hardest problem?** Establishing that two executions exercise the same business operation and differ in the intended way despite evolving state, retries and timing.
8. **First implementation?** One end-to-end forward and reversed read pair attached to an existing test, including an intentionally invalid treatment that must abstain.
9. **Stop spending effort where?** More scanner heuristics, broader perturbation search and polished explanations for experiments that never became valid.
10. **Production-ready when?** Independent maintainers can install it, reproduce a real failure, distinguish a fix from lost coverage and repeat the process safely across supported systems at the published gates.
