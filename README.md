# OutOfOrder

**Catch asynchronous timing and race-condition bugs in real browsers before they ship.**

A shopper types `re`, then `react`. Both HTTP requests return `200 OK`, yet a slow response from `re` arrives last and overwrites the `react` results on screen. Conventional functional tests rarely see this because fast local responses mask timing windows. OutOfOrder drives Chromium via Playwright against authorized loopback targets, deliberately delays, reorders, or fails requests, checks explicit rules across repeated runs, and separates **confirmed** defects from **suspected** divergences and **inconclusive** trials.

![Interactive search demo and recorded evidence in the standalone showcase](docs/images/showcase-1280.png)

> **Release & maturity status:** Public registries currently serve [`v1.0.0`](https://github.com/out-of-order-riu/out_of_order_rack_it_up/releases/tag/v1.0.0). Release `v1.1.0` is **prepared on this branch (unreleased)** pending final QA and maintainer approval. The **V2 Playwright Preview** and **read-only MCP server** are **engineering previews**, not production-ready.

---

## How it works (3-step workflow)

1. **Explore & Preview** — Open the standalone static showcase (or run the bundled **Paper & Grain** demo) to compare buggy vs. patched stale-search behavior and inspect [recorded V1/V2 evidence](docs/sample-report/) with zero setup.
2. **Verify Locally** — Run **V1 Explorer / Guided QA** (`scan`, `guided`, `a11y`) or the **V2 Playwright Preview** (`outoforder test run`) against an authorized loopback target. V2 verifies overlap, runs a matched-delay sham control to separate ordering bugs from general slowness, and requires 3/3 paired reproductions to confirm.
3. **Inspect & Hand Off** — Review baseline vs. failing screenshots, request timelines, and failure funnel diagnostics in the React dashboard, export deterministic redacted Markdown/JSON briefs (or supported `.spec.ts` regressions), query run evidence from coding agents via **read-only MCP**, or review local coverage gaps in the **Adaptive QA Planner**.

| Side-by-side stale search (`docs/sample-report/`) | |
|---|---|
| ![Normal run showing Results for react](docs/sample-report/journey-rapid-reinput-act-1-search-baseline-1.png) | ![Reversed response run showing stale results while input reads react](docs/sample-report/journey-rapid-reinput-act-1-search-reorder-1-0-7.png) |
| **Normal run:** Input reads `react`, results show `React Notebook`. | **Responses reversed:** Input still reads `react`, late `re` reply overwrites results (`race-reorder`, confirmed 3/3). |

---

## Architecture

```mermaid
flowchart LR
  UI["Operator / Browser UI\n(React Dashboard · Static Showcase)"]
  CLI["CLI & Local Bridge\n(127.0.0.1:5174 · Loopback Scope Gate)"]
  V1["V1 Engine\n(Explorer · Guided QA · axe-core)"]
  V2["V2 Preview Coordinator\n(SQLite Ledger · Private Pipe/Socket · Sham Control)"]
  PW["Playwright + Chromium\n(@outoforder/playwright private preview)"]
  STORE["Evidence Store & Allowlisted Projections\n(Runs · Screenshots · Sanitized JSON/MD)"]
  MCP["Coding Agent\n(Read-Only MCP stdio · 9 Tools)"]
  AI["Optional AI Advisors\n(Adaption Planner · Groq Explainer)"]

  UI --> CLI
  CLI --> V1
  CLI --> V2
  V1 --> PW
  V2 --> PW
  PW --> STORE
  STORE --> UI
  STORE --> MCP
  STORE -. "Consented summary only" .-> AI
```

---

## Capabilities at a glance

| Capability | Status | What it does |
|---|---|---|
| **V1 Explorer & Guided QA** | Shipped (`1.0.0`+) | Discovers visible controls or replays Chrome Recorder / JSON workflows (`scan`, `guided`, `a11y`), confirms timing/abort/double-submit rules (`3/3`), audits 6 bounded `axe-core` rules, and exports redacted coding-agent briefs or supported Paper & Grain `.spec.ts` files. |
| **V2 Playwright Preview** | **Engineering preview** *(not production-ready)* | Pairs a developer-owned `@playwright/test` (`1.65.2`) test with the private `@outoforder/playwright` fixture (`ooo.pending`, `ooo.rendered`, `ooo.settled`) and a 7-stage coordinator (`requested → supported → reached → control-valid → intervention-verified → evaluated → confirmed`), including a matched-delay sham control. |
| **Read-only MCP Server** | **Engineering preview** | `outoforder test mcp --manifest <abs-path>` exposes **9 read-only tools** over stdio (`project_doctor`, `workflow_list`, `workflow_validate`, `run_list`, `coverage_get`, `findings_list`, `finding_get`, `evidence_get`, `runs_compare`). Cannot run tests, start scans, edit files, or drive browsers. |
| **Adaptive QA Planner** | Optional (key optional) | Computes deterministic local coverage priorities (`priorities()`) offline. When `ADAPTION_API_KEY` + `ADAPTION_MODEL` are configured server-side and the user consents, Adaption proposes structured manual checks validated by `validateAdvice`. |

---

## Try it locally

> **Registry vs. source:** The public registry serves **`1.0.0`** (which predates the V2 preview and MCP integration). Use the **source candidate build (`1.1.0` prepared)** below to run V2 preview, read-only MCP, and the static showcase. See [docs/distribution.md](docs/distribution.md) for full operator settings, Linux Chromium system dependencies, and `v1.1.0` publication commands (for use only after `v1.1.0` release approval).

### Option A: Candidate build from source (`v1.1.0` prepared, Node.js 24+)

```sh
npm ci
npm --prefix dashboard ci
npm --prefix demo-app ci
npm pack
npm install -g ./outoforder-1.1.0.tgz   # or use a disposable npm prefix
outoforder setup
outoforder demo
```

Open `http://127.0.0.1:5174` (Paper & Grain demo runs on `http://127.0.0.1:5173`). Select **Paper & Grain · read-only semantic scan**, enter `http://127.0.0.1:5173/shop`, confirm authorization, and click **Run Scan**.

### Option B: Published `1.0.0` (Docker Linux `amd64` or npm)

```sh
# Docker (bundled Paper & Grain demo at http://127.0.0.1:5173/orders inside container)
docker pull ghcr.io/out-of-order-riu/outoforder:1.0.0
docker run --rm --init -p 127.0.0.1:5174:5174 -v outoforder:/data ghcr.io/out-of-order-riu/outoforder:1.0.0

# Or native npm (Node.js 24+)
npm install -g outoforder@1.0.0 && outoforder setup && outoforder demo
```

### Option C: Standalone static showcase (no scanner/bridge)

No public hosted URL or demo video is published in this repository yet. To preview the interactive Stale Search illustration and recorded V1/V2 findings locally as static HTML:

```sh
npm --prefix dashboard run build:showcase
python -m http.server 8080 --bind 127.0.0.1 --directory dashboard/showcase-dist
```

Open `http://127.0.0.1:8080/`. Never expose the local dashboard bridge, container, or Vite dev proxy to a non-loopback network.

---

## Read-only MCP & coding agent setup

After installing the candidate package (`v1.1.0` prepared) and running a local V2 test, open **V2 Playwright Preview → Connect a coding agent** in the dashboard or copy a stdio config from [docs/v2/mcp-compatibility.md](docs/v2/mcp-compatibility.md) for [Codex](docs/v2/mcp-compatibility.md#codex), [Claude Code](docs/v2/mcp-compatibility.md#claude-code), or [Google Antigravity](docs/v2/mcp-compatibility.md#google-antigravity).

![V2 MCP setup panel in the dashboard](docs/images/mcp-1280.png)

- Use the same project directory and `OUTOFORDER_HOME` as your local run (plus `OUTOFORDER_V2_MANIFEST` for the dashboard `03 / V2 results` tab).
- Clients launch `node .../dist/engine/cli.js test mcp --manifest /abs/path/outoforder.v2.json` over stdio; live coordinators attach via private per-user Windows named pipe or Unix socket ([docs/v2/coordinator-reads.md](docs/v2/coordinator-reads.md)).
- Only connect trusted clients; tool summaries may be sent to that client's model provider. See [mobile setup view](docs/images/mcp-375.png) and [mobile showcase view](docs/images/showcase-375.png).

---

## Adaption & AI assistance

![Offline Adaptive QA Planner showing synthetic coverage priorities](docs/images/planner.png)

- **What Adaption actually contributes:** OutOfOrder computes coverage gap priorities locally (`priorities()` in `dashboard/src/features/report/advisorEvidence.mjs`) with zero API keys. When `ADAPTION_API_KEY` and `ADAPTION_MODEL` are configured server-side and the operator opts in to sharing the previewed projection (plus optional synthetic developer intent), `dashboard/server/adaption.mjs` calls Adaption's Responses API (with tools, memory, self-improvement, and storage disabled) to propose structured manual follow-up checks (`check`, `expectation`, `prerequisite`, `uncertainty`). Strict server-side validation (`validateAdvice`) blocks invented verdicts, shell commands, URLs, or pass claims.
- **Groq explainer (separate):** Setting `GROQ_API_KEY` enables natural-language explanations of selected finding evidence.
- **Honest provider notes:** Neither provider executes checks or decides verdicts. Automated dashboard tests use mock provider responses. One live synthetic verification of Adaption returned HTTP `502` through the client, so no live hosted provider output is claimed in the offline screenshot above ([docs/semifinal-release.md](docs/semifinal-release.md#adaption)).

---

## Empirical evidence summary

Measured on baseline [`402b285`](https://github.com/out-of-order-riu/out_of_order_rack_it_up/commit/402b2858b96aaa4c39863e2fa1fa03ebb5bddfb4) (16 December 2026, Windows 10.0.26300, Node 26.13.1, Playwright 1.65.2, Chromium 159.0.8154.6). Full tables, misses, timings, and Wilson intervals are in [docs/BENCHMARK.md](docs/BENCHMARK.md) and [docs/benchmark-results.json](docs/benchmark-results.json).

| Suite / Check | Recorded Result | Scope & Honest Caveat |
|---|---|---|
| **RaceBench** (34 synthetic scenarios, 6 configs) | **14–19/19** assisted confirmations vs. **4/19** unassisted; **0/11** no-bug false confirmations | Self-authored synthetic scenarios; 2 assisted configs (`risk-guided`, `adaptive`) emitted 1 extra finding; 12 inconclusive experiments per config (3 expected + `intermittent-failure`). Does not estimate field accuracy. |
| **Paper & Grain paired checks** | Search `2/17` buggy vs `0/11` fixed; Checkout `1/17` vs `0/14`; History `3/19` vs `0/10` | Generated Playwright regressions failed `4/4` on buggy and passed `4/4` on patched fixtures (`27.5 s`). Separate preset UI test timed out before running. |
| **V2 labelled calibration** (8 frozen labels) | **2/2** positives confirmed (`12/12` valid each); **2/2** fixed clean (`5/5`, `11/11`); **0/4** false confirmations on evaluated negatives | Includes local controls + Mealie `v3.31.0` / `v3.32.0` (`6 → 6 → 6 → 4 → 4 → 4 → 1` local funnel). `control-abort` inapplicable, `control-no-overlap` inconclusive, `control-impatient` timing-sensitive, `control-unnamed` suspected. **Calibration only** (breaks family caps; not held-out validation). |
| **MCP & bridge parity** (`a88dcbea` / `63cfece`) | **32/32** V2 MCP/projection/endpoint tests + **2/2** bridge parity tests; **9/9** tools on `2025-11-25` & `2024-11-05` + Codex `0.178.0-alpha.5` `2/2` | Antigravity CLI `1.5.32` verified on earlier branch; authenticated Claude Code in-session calls, full Codex cancellation, and native macOS package smoke remain pending ([docs/v2/mcp-compatibility.md](docs/v2/mcp-compatibility.md)). |

---

## CI integration

- **Repository CI ([functional.yml](.github/workflows/functional.yml) & [release.yml](.github/workflows/release.yml)):** Runs cross-OS (`windows-latest`, `macos-latest`, `ubuntu-latest`) packaged smoke checks (`npm run test:package`), fixture/dashboard/demo suites, Docker image smoke (`scripts/distribution.sh`), and protected tag-triggered npm OIDC + GHCR releases.
- **Report-only V2 CI consumer ([docs/report-ci.md](docs/report-ci.md)):** `node scripts/report-policy.mjs <results.json> [minConfirmed]` evaluates saved V2 projections without launching browsers or AI providers:

```sh
node --test scripts/report-policy.test.mjs
node scripts/report-policy.mjs dashboard/src/showcase/samples/results.json 1   # exits 2 (incomplete/mixed calibration)
```

Exit codes: `0` (resolved, below threshold), `1` (resolved, threshold reached), `2` (incomplete coverage, abstention, suspected, or timing-sensitive signal), `3` (invalid input/path), `4` (consumer error).

---

## Supported workflows & honest limitations

- **Loopback & explicit authorization only:** Live scans target `127.0.0.1` / `localhost` with explicit authorization; mutations require `--allow-mutations`, `--disposable-backend`, `--environment isolated-disposable|mock-synthetic`, and a same-origin reset endpoint.
- **No universal bug discovery:** Semantic races require an operator-declared expectation (`--bindings`, `--workflow`, or V2 test assertions). Unassisted discovery confirms only structural failures (e.g., stuck loading spinners, HTTP errors).
- **V2 preview boundaries:** `@outoforder/playwright` is `private` and unpublished; V2 v1 protocol supports `read-pair-reorder` on `GET`/`HEAD` reads in `@playwright/test` `1.65.2` + Chromium. Held-out external validation (≥12 families, ≥50 pairs, ≥150 negatives) has not run.
- **Regressions & evidence exports:** Executable `.spec.ts` export covers supported Paper & Grain search, checkout, and history contracts; other findings export as redacted Markdown/JSON briefs. Always inspect exports and keep traces/sessions out of Git.

---

## Documentation

Browse the full [Documentation Index (`docs/README.md`)](docs/README.md), or jump directly to:

- **Setup & Release:** [Distribution & release runbook](docs/distribution.md) · [Changelog](CHANGELOG.md) · [v1.1.0 candidate notes](docs/semifinal-release.md) · [Judge demo guide](docs/judge-demo-guide.md)
- **Subpackages:** [Dashboard](dashboard/README.md) · [Paper & Grain demo](demo-app/README.md) · [V2 Playwright adapter](adapters/playwright/README.md) · [Ground-truth harness](harness/v2-ground-truth/README.md)
- **V2 & MCP:** [V2 protocol](docs/v2/protocol.md) · [V2 evaluation](docs/v2/evaluation.md) · [V2 operations](docs/v2/operations.md) · [Coordinator reads](docs/v2/coordinator-reads.md) · [MCP compatibility & remaining checklist](docs/v2/mcp-compatibility.md)
- **Benchmarks & Acceptance:** [Benchmark evidence](docs/BENCHMARK.md) · [Blind functional acceptance](FUNCTIONAL_ACCEPTANCE.md) · [Mealie milestone](MEALIE_MILESTONE.md) · [Report-only CI](docs/report-ci.md)
- **Governance & Provenance:** [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Unresolved provenance draft](docs/provenance-statement-draft.md)

Built by [out-of-order-riu](https://github.com/out-of-order-riu/out_of_order_rack_it_up) · [MIT](LICENSE)
