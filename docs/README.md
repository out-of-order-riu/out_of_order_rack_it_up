# Documentation Index

Guide to OutOfOrder's active documentation, V2 preview specifications, benchmark artifacts, and preserved historical engineering records.

## Product, Installation & Releases

| Document | Purpose |
| --- | --- |
| [README](../README.md) | Product overview, workflow, architecture, evidence summary, and quick start |
| [`outoforder race`](race.md) | Run existing Playwright tests with replies out of order: usage, real-app results, limits |
| [Distribution & release runbook](distribution.md) | Public npm/Docker installs (`v1.1.0` published), source builds, operator settings, and OIDC release checklist |
| [Changelog](../CHANGELOG.md) | Versioned release history (`v1.1.0` published) |
| [Semifinal release notes (v1.1.0)](semifinal-release.md) | Detailed `v1.1.0` changes, showcase walkthrough, Adaption notes, and delivery checks |
| [Judge demo guide](judge-demo-guide.md) | One-minute and three-minute walkthrough script, offline demo bundle, and QA planner demo |
| [Sample report bundle](sample-report/README.md) | Recorded V1 Paper & Grain buggy scan (`docs/sample-report/`) and importer instructions |
| [Report-only CI](report-ci.md) | Manual GitHub Actions consumer (`scripts/report-policy.mjs`) for trusted V2 projections |

## Subpackages & Operator Guides

| Document | Purpose |
| --- | --- |
| [Dashboard guide](../dashboard/README.md) | Live scan bridge, Guided QA presets, offline report import, Adaption planner, and regression export |
| [Demo shop (Paper & Grain)](../demo-app/README.md) | Vanilla (`:5173`) and React (`:5175`) buggy/fixed demo servers and scanner routes |
| [Playwright V2 adapter (private preview)](../adapters/playwright/README.md) | `@outoforder/playwright` fixture (`ooo.pending`, `ooo.rendered`, `ooo.settled`), `outoforder.v2.json`, and `outoforder test` CLI |
| [V2 ground-truth harness](../harness/v2-ground-truth/README.md) | Standalone Playwright reference harness, Mealie v3.31.0/v3.32.0 calibration, and frozen `calibration-v1.json` |

## V2 Preview Specifications & MCP

| Document | Purpose |
| --- | --- |
| [V2 experiment protocol](v2/protocol.md) | Seven-stage funnel, attempt roles (`native`, `control`, `treatment`, `sham`, `confirm-*`), validity checks, and dispositions |
| [V2 evaluation & grading](v2/evaluation.md) | Frozen label schema, scorecard metrics, stop rules, and release gates |
| [V2 operations & rollback](v2/operations.md) | Versioning rules, append-only ledger/evidence retention, crash recovery, and rollback policy |
| [Local coordinator reads](v2/coordinator-reads.md) | Private Windows named pipe / Unix socket read protocol and interrupted-job recovery |
| [V2 MCP compatibility & remaining checklist](v2/mcp-compatibility.md) | Nine read-only stdio tools, Codex/Claude Code/Antigravity launch configs, verification matrix, and remaining G5/G6 gates |

## Benchmarks & Acceptance Testing

| Document | Purpose |
| --- | --- |
| [Benchmark evidence](BENCHMARK.md) | Controlled measurements at baseline `402b285` (16 Dec 2026) across RaceBench, Paper & Grain, V2 calibration, and MCP checks |
| [Benchmark data (JSON)](benchmark-results.json) | Machine-readable rows for `BENCHMARK.md` |
| [Blind functional acceptance](../FUNCTIONAL_ACCEPTANCE.md) | Step-by-step protocol for reviewed checks, independent expectations, and accessibility audits |
| [Mealie external milestone](../MEALIE_MILESTONE.md) | Guided stale-search reproduction on Mealie v3.31.0 vs v3.32.0 |

## Governance, Security & Provenance

| Document | Purpose |
| --- | --- |
| [Contributing](../CONTRIBUTING.md) | Local CI reproduction commands, PR hygiene, and review expectations |
| [Security policy](../SECURITY.md) | Vulnerability reporting and safe local testing boundaries |
| [Code of conduct](../CODE_OF_CONDUCT.md) | Community and review standards |
| [Provenance statement draft](provenance-statement-draft.md) | **Unresolved** internal fact sheet and `[FILL IN]` questions requiring human team input on pre-import code history and OxCode eligibility |

## Preserved Historical Engineering Records

These documents are retained unmodified (with dated context headers where needed) to preserve authorship, timestamps, failed experiments, and design rationale:

| Document | Date / Context | Scope |
| --- | --- | --- |
| [V2 architecture assessment](../V2_ARCHITECTURE_ASSESSMENT.md) | 15 Dec 2026 | Astra's independent diagnosis of V1 misses, causal funnel, and V2 architecture proposal |
| [V2 architecture addendum](../OutOfOrder_V2_Architecture_Addendum.md) | 15 Dec 2026 | Team ratification additions, security caveats, and preview vs stable release gates |
| [V2 final architecture plan](../V2_FINAL_ARCHITECTURE_PLAN.md) | 15 Dec 2026 | Pre-implementation Stage 0–5 plan and two-person split |
| [Person A handoff](v2/HANDOFF-A.md) | 16 Dec 2026 | Execution, adapter, coordinator, CLI, and stdio MCP implementation snapshot |
| [Person B handoff](v2/HANDOFF-B.md) | 16 Dec 2026 | Adjudication, SQLite ledger, evidence store, grading, and calibration snapshot |
| [Journey reliability report](../JOURNEY_RELIABILITY_IMPLEMENTATION_REPORT.md) | `codex/journey-reliability` (`9404889`) | Input activation, focus checks, and guided baseline stabilization |
| [Robustness validation](../ROBUSTNESS_VALIDATION.md) | `feat/robustness-generalization` (`1ec9dab`) | Action ranking and slow-route wait validation across 10 fixture matrix patterns |
| [Practical reliability log](../PRACTICAL_RELIABILITY.md) | `codex/journey-reliability` (`10dc830`) | Local OSS and Paper & Grain diagnostic runs |
