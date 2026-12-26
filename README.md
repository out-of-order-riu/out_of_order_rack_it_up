# OutOfOrder

**Your tests pass because your network is fast.** OutOfOrder runs your existing Playwright tests again with the replies arriving in the other order, and shows you what breaks.

Type `apple`, then `banana`. If the `apple` reply arrives last, many apps show apples under the word "banana". Every request returned 200, and every test passed.

![Homebox 0.27.1: the search box says banana, the result is Apple peeler](docs/images/homebox-stale.png)

*Found by `outoforder race` in Homebox 0.27.1, and reproduced 3/3 without it.*

```text
$ npx outoforder race

CONFIRMED        item search shows the latest query
  /api/v1/entities?q=apple  then  /api/v1/entities?q=banana
  reversed replies broke it 4/4; the same delay in order passed 3/3
  homebox.spec.ts:12
    Error: expect(locator).toHaveCount(expected) failed
```

- **No setup:** no changes to your tests or app, no config file. Your own assertions decide what is wrong.
- **Not just "slow":** every failure is repeated with the same delay in the original order. If that fails too, it is not reported as a race.
- **Tried on real apps:** across four open-source apps it confirmed three stale searches, including both known ones in Mealie 3.31.0, and none in Mealie 3.33.0, Gitea or Vikunja. [Results, method and limits](docs/race.md).

## Try it locally

`race` is on this branch and not in the published `1.1.0` yet. From a checkout, with Node.js 24+:

```sh
npm ci && npm run build
npx playwright install chromium
npm --prefix adapters/playwright ci
cd adapters/playwright
node ../../dist/engine/cli.js race race/race.spec.ts    # small buggy, fixed and control pages
```

For your own project, run `node <checkout>/dist/engine/cli.js race` in its folder while the app runs on localhost.

### The scanner and dashboard (published)

OutOfOrder also has a scanner that explores a local app without tests, with a report dashboard and a demo shop:

```sh
npm install -g outoforder@1.1.0
outoforder setup
outoforder demo      # dashboard on http://127.0.0.1:5174, demo shop on http://127.0.0.1:5173
```

In the dashboard select **Paper & Grain · read-only semantic scan**, enter `http://127.0.0.1:5173/shop`, confirm authorization and click **Run Scan**. For Docker, the static showcase and source builds see [distribution](docs/distribution.md). For the optional AI planner see the [dashboard guide](dashboard/README.md). Never expose the dashboard to a non-local network.

---

## Capabilities at a glance

| Capability | Status | What it does |
|---|---|---|
| **[`race`](docs/race.md)** | On this branch, not yet released | Replays your existing Playwright tests with replies out of order and judges them with your own assertions. |
| **V1 Explorer & Guided QA** | Shipped (`1.0.0`+) | Discovers visible controls or replays Chrome Recorder / JSON workflows (`scan`, `guided`, `a11y`), confirms timing/abort/double-submit rules (`3/3`), audits 6 bounded `axe-core` rules, and exports redacted coding-agent briefs or supported Paper & Grain `.spec.ts` files. |
| **V2 Playwright Preview** | **Engineering preview** *(not production-ready)* | Pairs a developer-owned `@playwright/test` (`1.65.2`) test with the private `@outoforder/playwright` fixture (`ooo.pending`, `ooo.rendered`, `ooo.settled`) and a 7-stage coordinator (`requested → supported → reached → control-valid → intervention-verified → evaluated → confirmed`), including a matched-delay sham control. |
| **Read-only MCP Server** | **Engineering preview** | `outoforder test mcp --manifest <abs-path>` exposes **9 read-only tools** over stdio (`project_doctor`, `workflow_list`, `workflow_validate`, `run_list`, `coverage_get`, `findings_list`, `finding_get`, `evidence_get`, `runs_compare`). Cannot run tests, start scans, edit files, or drive browsers. |
| **Adaptive QA Planner** | Optional (key optional) | Computes deterministic local coverage priorities (`priorities()`) offline. When `ADAPTION_API_KEY` + `ADAPTION_MODEL` are configured server-side and the user consents, Adaption proposes structured manual checks validated by `validateAdvice`. |

---

## Architecture

```mermaid
flowchart LR
  UI["Operator / Browser UI\n(React Dashboard · Static Showcase)"]
  CLI["CLI & Local Bridge\n(127.0.0.1:5174 · Loopback Scope Gate)"]
  RACE["race\n(Your Playwright tests, replies reversed)"]
  V1["V1 Engine\n(Explorer · Guided QA · axe-core)"]
  V2["V2 Preview Coordinator\n(SQLite Ledger · Private Pipe/Socket · Sham Control)"]
  PW["Playwright + Chromium\n(@outoforder/playwright private preview)"]
  STORE["Evidence Store & Allowlisted Projections\n(Runs · Screenshots · Sanitized JSON/MD)"]
  MCP["Coding Agent\n(Read-Only MCP stdio · 9 Tools)"]
  AI["Optional AI Advisors\n(Adaption Planner · Groq Explainer)"]

  UI --> CLI
  CLI --> RACE
  CLI --> V1
  CLI --> V2
  RACE --> PW
  V1 --> PW
  V2 --> PW
  PW --> STORE
  STORE --> UI
  STORE --> MCP
  STORE -. "Consented summary only" .-> AI
```

---

## Empirical evidence summary

Measured on baseline [`402b285`](https://github.com/out-of-order-riu/out_of_order_rack_it_up/commit/402b2858b96aaa4c39863e2fa1fa03ebb5bddfb4) (16 December 2026, Windows 10.0.26300, Node 26.13.1, Playwright 1.65.2, Chromium 159.0.8154.6). Full tables, misses, timings, and Wilson intervals are in [docs/BENCHMARK.md](docs/BENCHMARK.md) and [docs/benchmark-results.json](docs/benchmark-results.json).

| Suite / Check | Recorded Result | Scope & Honest Caveat |
|---|---|---|
| **RaceBench** (34 synthetic scenarios, 6 configs) | **14–19/19** assisted confirmations vs. **4/19** unassisted; **0/11** no-bug false confirmations | **Simulated, no browser.** Self-authored scenarios; 2 assisted configs (`risk-guided`, `adaptive`) emitted 1 extra finding; 12 inconclusive experiments per config (3 expected + `intermittent-failure`). Does not estimate field accuracy. |
| **Paper & Grain paired checks** | Search `2/17` buggy vs `0/11` fixed; Checkout `1/17` vs `0/14`; History `3/19` vs `0/10` | Generated Playwright regressions failed `4/4` on buggy and passed `4/4` on patched fixtures (`27.5 s`). Separate preset UI test timed out before running. |
| **V2 labelled calibration** (8 frozen labels) | **2/2** positives confirmed (`12/12` valid each); **2/2** fixed clean (`5/5`, `11/11`); **0/4** false confirmations on evaluated negatives | Includes local controls + Mealie `v3.31.0` / `v3.32.0` (`6 → 6 → 6 → 4 → 4 → 4 → 1` local funnel). `control-abort` inapplicable, `control-no-overlap` inconclusive, `control-impatient` timing-sensitive, `control-unnamed` suspected. **Calibration only** (breaks family caps; not held-out validation). |
| **MCP & bridge parity** (`a88dcbea` / `63cfece`) | **32/32** V2 MCP/projection/endpoint tests + **2/2** bridge parity tests; **9/9** tools on `2025-11-25` & `2024-11-05` + Codex `0.178.0-alpha.5` `2/2` | Authenticated Claude Code 2.1.346 called all nine tools on Windows in a pre-release test. Interactive cancellation in Claude Code and cancellation and fallback in Codex remain unverified. See the [client matrix](docs/v2/mcp-compatibility.md). |

---

## Read-only MCP & coding agent setup

After installing `outoforder@1.1.0` and running a local V2 test, open **V2 Playwright Preview → Connect a coding agent** in the dashboard or copy a stdio config from [docs/v2/mcp-compatibility.md](docs/v2/mcp-compatibility.md) for [Codex](docs/v2/mcp-compatibility.md#codex), [Claude Code](docs/v2/mcp-compatibility.md#claude-code), or [Google Antigravity](docs/v2/mcp-compatibility.md#google-antigravity).

![V2 MCP setup panel in the dashboard](docs/images/mcp-1280.png)

- Use the same project directory and `OUTOFORDER_HOME` as your local run (plus `OUTOFORDER_V2_MANIFEST` for the dashboard `03 / V2 results` tab).
- Clients launch `node .../dist/engine/cli.js test mcp --manifest /abs/path/outoforder.v2.json` over stdio; live coordinators attach via private per-user Windows named pipe or Unix socket ([docs/v2/coordinator-reads.md](docs/v2/coordinator-reads.md)).
- Only connect trusted clients; tool summaries may be sent to that client's model provider. See [mobile setup view](docs/images/mcp-375.png) and [mobile showcase view](docs/images/showcase-375.png).

---

## Supported workflows & honest limitations

- **`race`** has its own [limits](docs/race.md#limits).
- **Loopback & explicit authorization only:** Live scans target `127.0.0.1` / `localhost` with explicit authorization; mutations require `--allow-mutations`, `--disposable-backend`, `--environment isolated-disposable|mock-synthetic`, and a same-origin reset endpoint.
- **No universal bug discovery:** Semantic races require an operator-declared expectation (`--bindings`, `--workflow`, or V2 test assertions). Unassisted discovery confirms only structural failures (e.g., stuck loading spinners, HTTP errors).
- **V2 preview boundaries:** `@outoforder/playwright` is `private` and unpublished; V2 v1 protocol supports `read-pair-reorder` on `GET`/`HEAD` reads in `@playwright/test` `1.65.2` + Chromium. Held-out external validation (≥12 families, ≥50 pairs, ≥150 negatives) has not run.
- **Regressions & evidence exports:** Executable `.spec.ts` export covers supported Paper & Grain search, checkout, and history contracts; other findings export as redacted Markdown/JSON briefs. Always inspect exports and keep traces/sessions out of Git.

---

## Documentation

Browse the full [Documentation Index (`docs/README.md`)](docs/README.md), or jump directly to:

- **Start here:** [`outoforder race`](docs/race.md)
- **Setup & Release:** [Distribution & release runbook](docs/distribution.md) · [Changelog](CHANGELOG.md) · [v1.1.0 release notes](docs/semifinal-release.md) · [Judge demo guide](docs/judge-demo-guide.md)
- **Subpackages:** [Dashboard](dashboard/README.md) · [Paper & Grain demo](demo-app/README.md) · [V2 Playwright adapter](adapters/playwright/README.md) · [Ground-truth harness](harness/v2-ground-truth/README.md)
- **V2 & MCP:** [V2 protocol](docs/v2/protocol.md) · [V2 evaluation](docs/v2/evaluation.md) · [V2 operations](docs/v2/operations.md) · [Coordinator reads](docs/v2/coordinator-reads.md) · [MCP compatibility & remaining checklist](docs/v2/mcp-compatibility.md)
- **Benchmarks & Acceptance:** [Benchmark evidence](docs/BENCHMARK.md) · [Blind functional acceptance](FUNCTIONAL_ACCEPTANCE.md) · [Mealie milestone](MEALIE_MILESTONE.md) · [Report-only CI](docs/report-ci.md)
- **Governance & Provenance:** [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Unresolved provenance draft](docs/provenance-statement-draft.md)

Built by [out-of-order-riu](https://github.com/out-of-order-riu/out_of_order_rack_it_up) · [MIT](LICENSE)
