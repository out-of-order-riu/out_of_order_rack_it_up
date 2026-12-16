# OutOfOrder V2 — Architecture Decision Addendum

**Status:** Recommended architecture for team ratification; implementation design subject to acceptance gates  
**Date:** 15 December 2026  
**Companion document:** `V2_ARCHITECTURE_ASSESSMENT.md` (Astra's independent assessment)  
**Assessment baseline:** upstream `main` at `0032ebebb67daeaf9de5cb7fb65ede40de97c4e1`, as recorded in that assessment.

## 1. Decision

Adopt Astra's architecture assessment as the primary V2 design. Its central recommendation is sound: **replace the experimental core with a parallel V2 implementation, retain proven V1 components, and make developer-authored tests the primary entry point.**

This addendum records the changes and clarifications needed before implementation. It is not a competing architecture or a second audit. Where it explicitly changes a decision, this addendum takes precedence after team approval. Neither document demonstrates V2 reliability yet.

The product goal is not universal automatic bug discovery. It is dependable reliability evaluation of named application behaviors in developer-owned test environments, with actionable evidence and a low-friction coding-agent integration. An incomplete evaluation must never look like a clean bill of health.

## 2. Architecture decisions to lock in

| Area | Decision |
|---|---|
| Rewrite scope | Replace orchestration, replay integration, fixture lifecycle, request comparability, diagnostics and experimental state management. Reuse only independently verified primitives. |
| Migration | Parallel V2 entry point in the existing repository; keep V1 usable and preserve historical report readability. No big-bang cutover. |
| Stack | TypeScript, Node.js, Playwright Test, initially Chromium; React dashboard retained. No language or browser-engine migration without evidence. |
| Workflow | Existing developer-authored Playwright tests first; reviewed agent-assisted authoring and recording later. No new general-purpose testing language. |
| Core | Shared local service, explicit job lifecycle, supervised workers, pure adjudication, versioned evidence. |
| Storage | SQLite for durable metadata and job state, filesystem for private artifacts; select the concrete driver only after packaging and recovery checks. |
| Interfaces | CLI first, read-only MCP early, dashboard and CI consume the same service and evidence contracts. |
| AI | Optional assistance; neither provider nor coding agent determines verdicts or grants execution authority. |
| Initial supported scope | Authorized, disposable local test fixtures; explicitly documented Playwright and Chromium versions and supported workflow patterns. |

V1's dependency graph, noise filtering, fingerprinting, minimization and comparison logic are **candidates for reuse**, not architectural commitments. Keep only the portions whose contracts remain valid in V2; postpone adaptive search and minimization until basic reliability is proven.

## 3. Additions to Astra's proposal

### A. Treat Playwright integration as a hypothesis to prove first

Astra correctly proposes using an opt-in fixture/adapter instead of trying to reconstruct entire workflows from DOM actions. However, “works with existing Playwright tests” is not yet an established capability.

The first engineering spike must demonstrate a normal developer-authored test that still works without OutOfOrder, an explicitly opted-in evaluation, and a clear comparison of their behavior. Test fixture composition, runner lifecycle, assertion reporting and ordinary failure handling before committing to a public adapter API. Define unsupported features and versions rather than silently accepting them. A reporter alone is not a substitute for a verified integration.

**Gate:** two independently authored, authorized local control pairs (Mealie as calibration, one unrelated pair), plus invalid and negative controls. No application-name-specific branches in the core. If integration substantially alters ordinary test behavior or requires replacing most of a test, reconsider the adapter design before proceeding.

### B. Make the failure funnel a first-class product metric

Astra's causal diagnosis is the most important insight in the assessment: improving detection cannot recover workflows that never reached a valid experiment.

Record and expose these counts independently: requested → supported → reached → control-valid → intervention verified → evaluated → confirmed. Every requested case needs a final disposition and, when it stops, a typed reason, actionable remediation and evidence reference. Report unsupported demand, infrastructure failure, invalid comparisons and actual application outcomes separately.

Track first-attempt success as well as eventual success after configuration changes. Do not hide setup failures or exclude inconvenient cases from end-to-end recall. This funnel should appear in the CLI, reports and MCP from the beginning.

### C. Preserve correctness and statistical discipline

A passing baseline is an observation, not proof of correct behavior. Developer-owned assertions must express the intended behavior; a model may draft an assertion but cannot establish its truth. Failed controls, missing evidence and unsupported conditions must abstain rather than confirm.

Use the experimental protocol and independent-control requirements already specified in Astra's assessment. Treat repeated trials as evidence of repeatability, not independent defect samples or a universal error probability. Pre-register the supported envelope, case labels, budgets, outcome rules and exclusion policy. Count all invalid attempts in the operational record.

Keep job state separate from scientific outcome. A completed job can contain inconclusive cases; a cancelled or interrupted job cannot imply correctness. A finding that disappears because a test, assertion or relevant coverage changed is **unevaluable**, not fixed.

### D. Develop MCP earlier, without expanding execution authority

MCP is a product interface, not a new testing engine. Begin after the first evidence schema stabilizes, in parallel with runtime development. The first MCP milestone is **read-only**: project readiness, registered workflow metadata, sanitized findings, coverage gaps, run history and comparable evidence. Use project-scoped opaque identifiers, bounded responses and the official SDK's local stdio transport. Validate the actual installed Codex, Claude Code and Antigravity clients before publishing instructions; pin package and adapter versions.

Coding agents can inspect their own repository, propose test or assertion changes for human review, explain existing evidence, suggest repairs and compare reports. Any eventual execution integration must be restricted to locally approved, ordinary project tests, with independently verified isolation and explicit authorization. The model cannot self-approve a proposed test, change scope or interpret arbitrary application content as instructions. No arbitrary URL, shell, low-level network control, raw credential, browser primitive or general filesystem interface through MCP.

**Security caveat:** a project test is executable code, not inert configuration. Browser scope rules do not sandbox a Node process. Do not claim cross-platform process containment until it has been independently verified. Leave MCP execution disabled when that boundary cannot be established. Prefer a restricted, read-only MCP that works reliably to an unrestricted interface that merely appears convenient.

### E. Do not make a full coordinator a prerequisite for the first result

Use the service boundaries in Astra's design from the beginning, but implement the minimum infrastructure needed for a single complete experiment. Prove the core interfaces before committing to a permanent daemon, comprehensive IPC, generalized fixture infrastructure or distributed execution.

A minimal first slice needs a typed plan, one supervised local job, explicit fixture readiness/cleanup evidence, a pure adjudicator and a durable report. The full product subsequently needs recovery, leases, bounded queuing, idempotency, cancellation, interrupted-job handling and private persistence before it supports unattended jobs. Do not confuse a prototype lifecycle with production readiness.

### F. Keep a path for developers without existing tests

Existing Playwright tests are the initial target, not the entire eventual market. After the core is proven, provide two additional onboarding paths: a guided workflow/recording draft and an agent-assisted test authoring workflow. Both must converge on the same reviewed contract and execution service; neither creates a second engine or silently supplies business intent.

Do not prioritize URL-only automatic scanning, broad crawler heuristics, additional runners or browsers, or new AI integrations ahead of reliable execution and onboarding. Preserve V1's report viewer and genuinely useful tooling where possible.

## 4. Implementation sequence and ownership

Use Astra's phased roadmap with the following dependency order. Advance by acceptance gates, not by calendar dates or code volume.

| Stage | Member 1 — execution | Member 2 — evaluation | Member 3 — product/integration |
|---|---|---|---|
| 0. Contracts and baseline | Adapter feasibility, fixture lifecycle interfaces | Outcome model, evidence schema, evaluation protocol | Independent corpus logistics, harness and packaging baseline |
| 1. Vertical slice | Prove normal test integration and lifecycle on open control cases | Pure validity and verdict rules; compare with independent evidence | Minimal CLI/report path and independent acceptance checks |
| 2. Robust runtime | Supervision, synchronization, cleanup and supported-pattern compatibility | Comparability and diagnostics; independently review reused primitives | Read-only MCP, evidence projections, packaged-client checks |
| 3. Shared product | Worker and isolation hardening | Persistent coordinator, recovery, compatible run comparison | Dashboard, CLI/CI and MCP integration using shared contracts |
| 4. External validation | Fix demonstrated compatibility issues on development cases | Audit grading and frozen metrics | Coordinate held-out evaluation and independent onboarding |
| 5. Beta and stable release | Supported runner/platform maintenance | Evidence integrity, release and rollback policy | Beta feedback, documentation and distribution |

All three members must review the common contracts before coding against them. Cross-review critical changes; independent evaluators should own held-out labels. Member 3 should not be expected to independently grade all fixtures they implement. Keep test-authoring and release decisions separate where feasible.

**First action:** freeze V1 as the reference, establish the Stage 0 protocol, and write one scoped implementation specification for Stage 1. Avoid handing the entire roadmap to one coding agent for autonomous implementation.

## 5. Preview versus stable release

Astra's validation requirements are suitable for broad production-readiness claims, not a prerequisite to share an explicitly experimental build. Use three milestones:

- **Engineering preview:** the vertical slice and invalid/negative controls pass; scope and untested areas are documented. No broad accuracy or reliability claims.
- **Developer beta:** supported installation and test integration work on fresh projects; lifecycle and evidence safeguards pass; read-only MCP works on the documented clients. Invite external maintainers and collect opt-in feedback.
- **Stable V2:** meet the predeclared held-out and field-validation gates below, with independent review and a tested rollback. Failed gates block broad claims and default migration from V1; a narrower preview may still be appropriate if clearly labeled.

### Stable acceptance gates (adopt Astra's scorecard)

| Metric | Target |
|---|---:|
| Held-out application families | ≥12 |
| Distinct paired defect workflows | ≥50 |
| Evaluated distinct verified negative cases | ≥150, zero false confirmations |
| In-scope workflow reach, first setup | ≥90% |
| Clean replay success | ≥98% |
| Applicable interventions independently verified | ≥95% |
| Inconclusive in-scope cases, including operational failures | ≤10% |
| End-to-end confirmed recall, all known positives | ≥80% |
| Conditional recall, valid evaluated positives | ≥90% |
| Deduplicated finding precision | ≥95% |
| Independent reproduction success | ≥90% |
| Fixed counterparts evaluated without original violation | ≥95% |
| Independent onboarding with existing tests | ≥24/30 within 30 minutes |
| External beta | ≥10 teams over four weeks, ≥7 repeat users, ≥5 independently verified useful findings or adopted regression checks |
| Cancellation | p95 <10 seconds over 100 forced cancellations across phases |
| Portability | Critical packaged smoke checks pass on supported Windows, macOS and Linux combinations |
| Scope, privacy, verdict integrity | Zero observed violations of the declared boundaries in the release matrix; any such violation blocks release |

Retain Astra's corpus composition, family caps, sampling, independent labels, comparison cohorts and raw-count reporting requirements. Repeated attempts are nested observations, not independent negatives. These are proposed targets, not existing V2 measurements or guarantees. Zero false confirmations in 150 independent negatives still permits a one-sided 95% binomial upper bound of roughly 2%; correlated cases further limit inference. Do not advertise a universal accuracy guarantee.

## 6. Decisions not yet final

The **architectural direction is final for planning**, subject to team agreement. The following choices must remain provisional until tested:

- Exact Playwright adapter API and compatibility matrix.
- SQLite driver, local process/IPC design and OS-specific isolation mechanism.
- Final schema fields and migration strategy for older reports.
- Concrete lifecycle and performance budgets for different application classes.
- Whether later reviewed recording or authoring paths can achieve acceptable onboarding success.
- Which V1 detector primitives actually survive comparative tests.

Any architectural reversal should require new evidence, not preference or a desire to rewrite for its own sake. Review these decisions at the relevant gate.

## 7. Non-negotiable exclusions

No autonomous external scanning, arbitrary agent-controlled execution, public general-purpose scanner endpoints, hidden application-specific compatibility hacks, unreviewed AI-generated verdicts, or claims of reliability based solely on passing unit tests or the original synthetic benchmark. Keep evaluation confined to explicitly authorized, disposable environments. Do not make release gates easier after seeing the held-out results.

## 8. What the team should ratify

1. Agree that V2 is a developer-integrated reliability tool first, not an autonomous scanner.
2. Approve the partial rewrite, parallel migration and shared service architecture.
3. Agree on the Stage 0/1 boundaries, ownership and independent acceptance criteria.
4. Agree that read-only MCP is an early milestone and that any execution capability is separately gated.
5. Adopt the preview/beta/stable distinction and the frozen release scorecard.

After ratification, produce the Phase 0 engineering specification and start implementation. Another broad architecture assessment is unnecessary unless the feasibility spike contradicts the design.

---

**Evidence basis:** Astra's `V2_ARCHITECTURE_ASSESSMENT.md`, especially sections 1–2 (diagnosis and component decisions), 4–5 (architecture and MCP), 6 (validation), and 7–8 (rewrite and roadmap). The V1 failure evidence is historical. The additions above are design recommendations; no new repository inspection, benchmark execution, client compatibility test or V2 implementation was performed for this addendum.
