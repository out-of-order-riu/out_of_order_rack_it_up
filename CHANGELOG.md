# Changelog

All notable changes to OutOfOrder are documented in this file.

## [1.1.0] - Unreleased (Release Preparation)

> **Status:** Prepared for review on `chore/semifinal-release-prep`. Not yet tagged or published to npm or GHCR; awaits final application QA and explicit release approval.

### Added
- **V2 Playwright Preview (engineering preview, not production-ready):** Coordinator, SQLite job/attempt ledger (`node:sqlite`), immutable filesystem evidence store, pure seven-stage adjudicator (`requested → supported → reached → control-valid → intervention-verified → evaluated → confirmed`), matched-delay sham control, and local `outoforder test` / `outoforder runs` CLI subcommands.
- **Read-only MCP stdio server:** `outoforder test mcp --manifest <path>` built on `@modelcontextprotocol/sdk` (`1.32.2`), exposing nine project-scoped read-only tools (`project_doctor`, `workflow_list`, `workflow_validate`, `run_list`, `coverage_get`, `findings_list`, `finding_get`, `evidence_get`, `runs_compare`), plus private Windows named-pipe and Unix-socket live coordinator reads (`docs/v2/coordinator-reads.md`).
- **Dashboard V2 preview & isolated static showcase:** Opt-in `03 / V2 results` panel backed by `OUTOFORDER_V2_MANIFEST`, standalone static showcase build (`npm --prefix dashboard run build:showcase`), accessible scenario navigation, and mobile (`375px`) layout fixes.
- **Report-only CI gate:** `scripts/report-policy.mjs` (`docs/report-ci.md`) to evaluate trusted V2 projections in CI with explicit exit codes (`0`–`4`) without launching browsers or AI providers.
- **Documentation index & release hygiene:** Added `docs/README.md`, `CHANGELOG.md`, updated `docs/distribution.md` and `docs/semifinal-release.md`, consolidated `mcp_remaining.md` into `docs/v2/mcp-compatibility.md`, and removed superseded `docs/readme-opening.md` and unreferenced `6b16e6c942c78_rackitup-2026-ppt-template.pptx`.

### Changed
- **Adaptive QA Planner (Adaption):** Improved client recovery and cancellation messaging, retained deterministic local coverage priorities without keys, and enforced strict output validation (`dashboard/server/adaption.mjs`).
- **Packaged smoke & CI checks:** Added `npm run test:package` and `npm run test:mcp:clients`, canonical Windows path checks, and probe-deadline stabilization (`63cfece`).
- **Package metadata:** Bumped root, dashboard, and demo-app manifests/lockfiles to `1.1.0` (`adapters/playwright` remains `0.1.0` private) and added `homepage` and `keywords` to root `package.json`.

### Known Limitations (v1.1.0 Candidate)
- `@outoforder/playwright` (`adapters/playwright/`) remains `"private": true` and unpublished.
- V2 remains an engineering preview; held-out external validation gates (`docs/v2/evaluation.md`) have not been run.
- Native macOS packaged smoke (`npm run test:package`), full Codex cancellation/fallback, and authenticated Claude Code in-session MCP checks remain pending (`docs/v2/mcp-compatibility.md`).

---

## [1.0.0] - 2026-12-13

Published to npm (`outoforder@1.0.0`, `latest`) and GHCR (`ghcr.io/out-of-order-riu/outoforder:1.0.0` / `:latest`).

### Included in 1.0.0
- **V1 Explorer & Guided QA:** Loopback-restricted Playwright scanner (`init`, `scan`, `guided`, `a11y`), dependent-control exploration (`--dependent`), Chrome Recorder JSON import, read-only GET search form opt-in, and six-rule bounded `@axe-core/playwright` audits.
- **Dashboard & Production Launcher:** React dashboard + local Node bridge (`outoforder setup`, `outoforder dashboard`, `outoforder demo`), offline report/PNG import, Paper & Grain vanilla & React demos, deterministic Markdown/JSON coding-agent brief export, supported Playwright `.spec.ts` export, and optional Groq finding explanation.
- **Distribution Pipeline:** Multi-stage Linux `amd64` Docker image, `scripts/distribution.sh`, `scripts/release-check.mjs`, and protected `.github/workflows/release.yml` OIDC trusted-publishing workflow.
