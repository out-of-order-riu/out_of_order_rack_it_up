# Changelog

All notable changes to OutOfOrder are documented in this file.

## [Unreleased]

### Added
- `outoforder race`: replays a project's existing Playwright tests with replies out of order ([docs/race.md](docs/race.md)), with runnable real-app examples in `examples/race`.
- Manual workflow to publish the static showcase to GitHub Pages.

### Fixed
- Screenshots of hung requests showed the page after the recovery probe had navigated away and back. They now show the hung page.
- A timing-dependent runner test that failed on several pull requests.

### Changed
- CI runs the engine tests in three parallel shards and installs the adapter, so the V2 coordinator tests no longer skip themselves.
- RaceBench is documented as a simulation. The example Adaption model is one that answers within the time limit.

---

## [1.1.0] - 2026-12-17

[v1.1.0](https://github.com/out-of-order-riu/out_of_order_rack_it_up/releases/tag/v1.1.0) shipped on 17 December 2026 as `outoforder@1.1.0` and `ghcr.io/out-of-order-riu/outoforder:1.1.0`. Both registries point `latest` to this release. [Release CI](https://github.com/out-of-order-riu/out_of_order_rack_it_up/actions/runs/50049685328) passed installed-package smoke tests on Windows, Linux and macOS with Node.js 24.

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

### Known limitations
- `@outoforder/playwright` (`adapters/playwright/`) remains `"private": true` and unpublished.
- V2 remains an engineering preview; held-out external validation gates (`docs/v2/evaluation.md`) have not been run.
- Authenticated Claude Code 2.1.346 called all nine tools on Windows in a pre-release test. Interactive cancellation in Claude Code and cancellation and fallback in Codex remain unverified. See [MCP compatibility](docs/v2/mcp-compatibility.md).

---

## [1.0.0] - 2026-12-13

Published as `outoforder@1.0.0` and `ghcr.io/out-of-order-riu/outoforder:1.0.0`. Both version pins remain available.

### Included in 1.0.0
- **V1 Explorer & Guided QA:** Loopback-restricted Playwright scanner (`init`, `scan`, `guided`, `a11y`), dependent-control exploration (`--dependent`), Chrome Recorder JSON import, read-only GET search form opt-in, and six-rule bounded `@axe-core/playwright` audits.
- **Dashboard & Production Launcher:** React dashboard + local Node bridge (`outoforder setup`, `outoforder dashboard`, `outoforder demo`), offline report/PNG import, Paper & Grain vanilla & React demos, deterministic Markdown/JSON coding-agent brief export, supported Playwright `.spec.ts` export, and optional Groq finding explanation.
- **Distribution Pipeline:** Multi-stage Linux `amd64` Docker image, `scripts/distribution.sh`, `scripts/release-check.mjs`, and protected `.github/workflows/release.yml` OIDC trusted-publishing workflow.
