# OutOfOrder

**Reproduce timing bugs in a browser and see which application rule failed.** OutOfOrder helps frontend developers and QA engineers investigate local web apps when the same clicks sometimes produce different results.

Type `re`, then `react`. The notebook appears, then the older response replaces it with a desk tray. Both requests succeeded. A test that always receives them in order can miss the bug. Paper & Grain’s search rule says the results should match the latest query. OutOfOrder compares a baseline with a changed response order and records whether the violation repeats.

## Quick start

Use the bundled synthetic shop or [inspect a saved checkout report](dashboard/offline-demo/) without running a scan. In **Choose report files**, select the three JSON files and both screenshot PNGs. See the [three-minute walkthrough](docs/judge-demo-guide.md) and [distribution runbook](docs/distribution.md).

### Docker (Linux amd64, bundled demo)

```sh
docker pull ghcr.io/out-of-order-riu/outoforder:latest
docker run --rm --init -p 127.0.0.1:5174:5174 -v outoforder:/data ghcr.io/out-of-order-riu/outoforder:latest
```

Open **http://127.0.0.1:5174**. Use **http://127.0.0.1:5173/orders** as the Paper & Grain target in the dashboard. Container loopback stays inside Docker. Only publish the dashboard as shown. Reports persist under `/data/runs` in the volume. Press Ctrl+C to stop. Repeat both commands to update.

### npm (Windows and Linux, Node.js 24+)

Prefer native npm for authorized local development fixtures. Linux needs [Chromium system libraries](docs/distribution.md).

```sh
npm install -g outoforder
outoforder setup
outoforder demo
```

Setup installs and verifies the matching Chromium headless shell. Docker includes it. Open the same dashboard URL. Use `outoforder dashboard` alone for an existing fixture. Stop with Ctrl+C. To update, repeat installation and setup. Dashboard reports go in `%LOCALAPPDATA%\outoforder\runs` or `~/.local/share/outoforder/runs` by default. Set `OUTOFORDER_HOME` to change the data directory.

AI is optional. Set server environment variables `GROQ_API_KEY` and optionally `GROQ_MODEL`, or both `ADAPTION_API_KEY` and `ADAPTION_MODEL`. Keep private evidence local unless you consent to sharing the projected data.

For the search example, select **Paper & Grain · read-only semantic scan**, enter `http://127.0.0.1:5173/shop`, confirm authorization and choose **Run Scan**. Use only disposable local fixtures you control. Even GET requests can have side effects.

## Features and evidence

- Explore visible actions or replay a reviewed workflow. Functional checks, timing experiments and the six-rule accessibility audit have separate outcomes.
- Inspect the rule, reproduction count, request timeline, screenshots and baseline differences. [This saved report](dashboard/offline-demo/detection-report.json) records duplicate persisted orders in 3/3 attempts. Compare the [baseline](dashboard/offline-demo/screenshots/journey-repeat-click-act-4-create-demo-order-baseline-1.png) and [failing screenshot](dashboard/offline-demo/screenshots/journey-repeat-click-act-4-create-demo-order-dup-1-7.png).
- Export Markdown or JSON for developer review. Inspect the redacted text before sharing. Playwright source export requires a matching reviewed Paper & Grain search, checkout or history contract and sufficient evidence. Generating source does not execute it.

## How it works and architecture

The React dashboard submits an explicitly authorized job to a local Node bridge. The bridge validates scope and launches the TypeScript CLI with fixed arguments. Playwright drives Chromium. The engine records a baseline, selects supported timing changes, checks what actually happened and repeats candidate failures. The dashboard can also read saved JSON and PNG files offline.

**Confirmed** means the report records a violated rule with a confirmed verdict. **Suspected** means a divergence needs review. An inconclusive comparison leaves the outcome open. Missing or unrecognized verdict evidence can remain unclassified. A baseline describes observed behavior and may itself be wrong. Check the intended result with the application owner.

### AI-assisted workflow

Groq can explain selected finding evidence. The Adaptive QA Planner ranks coverage gaps locally. Adaption can propose manual checks for those priorities after you request analysis. Preview the evidence, opt in separately to sharing context, review the proposed expectation and export the plan. Neither provider decides verdicts or executes checks. See the [synthetic example](docs/judge-demo-guide.md#qa-planner).

### Choosing a testing approach

| Approach | What it provides | Where OutOfOrder fits |
| --- | --- | --- |
| Playwright or Cypress | Browser automation, assertions and network interception | OutOfOrder uses Playwright and adds experiment selection, replay checks and evidence reports. |
| Toxiproxy | Network faults between services | Browser observations connect a changed schedule to a visible application rule. |
| Conventional end-to-end suites | Repeatable checks of specified paths | Use the report to decide which timing case to add to a maintained suite. |
| Manual QA | Human judgment about intent and unfamiliar workflows | Review ambiguous differences and unsupported paths with the recorded evidence. |

## Testing, benchmarks and limitations

[RaceBench](benchmarks/racebench/runner.ts) compares confirmations against self-authored synthetic scenarios with buggy and control cases. Confirmed recall counts known buggy cases with a matching confirmation divided by known buggy cases. Suspicions do not count. The independent review reported **4/19 unassisted (21.1%) and 19/19 assisted**. These are historical review figures without a bundled run summary. The assisted track supplies scenario invariants or bindings, such as which result belongs to which query. These figures cannot estimate field accuracy.

### Reproduce the control cases

From a configured source checkout, run `node dashboard/test/latest-query.mjs`. This [guided synthetic test](dashboard/test/latest-query.mjs) starts its own loopback fixture and prints each run directory. Open its detection JSON to inspect the comparison.

| Case | Recorded outcome in the refinement check | Interpretation |
| --- | --- | --- |
| Buggy | One finding, reproduced 3/3 | Reversing delivery violated the supplied latest-result expectation. |
| Fixed | Evaluated, zero findings | The same check completed without that violation. |
| Missing or unstable | Inconclusive, zero trials | Neither run establishes correctness. |

The separate [binding integration test](tests/bindingsConfig.test.ts) distinguishes a suspected unbound search difference from a confirmed rule violation on Paper & Grain.

For a paired control, repeat the same local shop check with [FIXED=1](demo-app/README.md). Check the actual response order in both runs. A missed schedule is inconclusive. No confirmed finding establishes only what was observed in scope. Future validation should freeze the rules, use independently authored held-out workflows and report misses, false alarms and inconclusive trials separately.

Run `npm test -- --no-file-parallelism`, `npm --prefix dashboard test` and `npm --prefix demo-app test` after setup. Build the dashboard before `npm --prefix dashboard run test:browser`. See [Contributing](CONTRIBUTING.md) for development and review.

## Source development

OutOfOrder scans authorized running websites and displays the results in a local dashboard. The current dashboard accepts loopback HTTP targets.

See [Blind functional acceptance](FUNCTIONAL_ACCEPTANCE.md) for discovery, reviewed read-only checks, separate reliability and accessibility outcomes, and the comparison matrix.

## Journey reliability and real-world validation

- **Automatic discovery** explores visible controls. On authorized read-only IPv4 loopback fixtures, the CLI's optional `--dependent` flag also probes controls revealed by earlier actions. Discovery and successful replay alone do not confirm a defect.
- **Guided testing** uses a developer-supplied workflow on a disposable loopback fixture with `--authorized-local-qa`. The CLI checks baseline replay first. With `--evaluate`, supported checks include request aborts and reversed search responses. The [Mealie workflow](samples/guided-mealie-search.json) declares the queries and expected results.
- **Demonstrated result** — OutOfOrder reproduced a known stale search defect in Mealie v3.31.0 with three confirmations. The same reversal on v3.32.0 produced the expected result. Both used synthetic recipes, controlled browser dates and overlapping requests. Automatic discovery of this workflow remains unverified.

See the [Mealie milestone](MEALIE_MILESTONE.md) for the schedule and limitations. Its run folders, helper scripts and private sessions are local to the original test setup and are excluded from the checkout.

## Recorded guided checks

Export JSON from [Chrome Recorder](https://developer.chrome.com/docs/devtools/recorder/reference) on a disposable local fixture. Keep recordings and session data under ignored `runs/`. From the root with Paper & Grain running:

```powershell
npm.cmd run outoforder -- guided http://127.0.0.1:5173/orders --authorized-local-qa --recording samples/orders.recorder.json --workflow samples/orders.expect.json --evaluate
```

Use one matching navigation and 1–8 main-page primary clicks or text changes with a unique simple CSS ID alternative. Remove an incompatible viewport step in Recorder (fixed desktop 1280×800). Click offsets and alternate locator hints are metadata. Playwright operates on the validated element. Frames, scripts, key presses and additional navigations are rejected. Supply the GET path, result locator and exact expected text independently. For paired search changes, supply `previousText` and use `--evaluate --latest-query <parameter>`. Without evaluation the result covers baseline expectations only.

Add `--axe` for a separate read-only replay after three successful baseline checks. [axe-core via Playwright](https://playwright.dev/docs/accessibility-testing) checks the main document for button and link names, image alternatives, labels, page title and document language. The scan has a five-second limit. An unavailable check is inconclusive. Open `detection-report.json` in the dashboard to see rule impacts and up to 20 local targets per rule (240 characters each). Agent exports retain rule IDs, impact and counts and omit selectors. A clean result covers only those rules.

### Independent accessibility check

Accessibility does not need a guided workflow or a passing baseline. Check one authorized loopback page directly:

```powershell
npx tsx src/engine/cli.ts a11y http://127.0.0.1:5173/shop --authorized-local-qa
```

It loads the page once (read-only; out-of-scope and non-GET requests are blocked) and runs the same six bounded axe-core rules. `runs/a11y-<time>/detection-report.json` keeps axe rule IDs, impact, version, affected counts, passed and undecided rules, and a per-module outcome (`completed`, `partial`, `unsupported`, `inconclusive`, `failed` or `not-requested`). Violations are separate from async reliability findings. No AI or API key is used. In the dashboard, choose **Accessibility only** under Guided QA, or open the JSON with **Choose report files**.

With `guided --axe`, a failed workflow baseline no longer skips accessibility: the page is audited on its own and the report marks that audit as an independent page load. Exit code 2 still means some module was not fully evaluated.

### Read-only search inputs inside forms

Guided QA refuses controls that belong to an HTML form. A fixture can opt in for one search input by adding `"readOnlySearchForm": true` to the expectations file (also accepted with `--recording`). It then accepts a focus click and typing on a text or search input only when its form uses `method="get"`, submits to the same origin and has no password or file input. Submit buttons, POST forms, cross-origin actions and every other form control stay refused, the scanner never presses Enter or submits the form, and non-GET requests are still blocked. Refused workflows are reported as `unsupported`. Check with `node dashboard/test/search-form-cli.mjs`.

For an evaluated workflow, add `--trace` to capture the first attempted perturbation only. Open it locally with `node node_modules/playwright/cli.js show-trace .outoforder/traces/<run-name>.zip` after substituting the run folder name. Traces can contain private DOM, cookies and network data. Keep them out of imports, uploads and shared evidence. No perturbation means no trace.

## Run the dashboard with the demo shop

Use PowerShell and Node.js 24 or newer. From this repository root, install dependencies and build the scanner once:

```powershell
npm.cmd ci
npm.cmd run build
node node_modules/playwright/cli.js install chromium --only-shell
cd demo-app
npm.cmd ci
cd ../dashboard
npm.cmd ci
```

Return to the repository root with `cd ..`. Run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Start-Demo.ps1` and open [the dashboard](http://127.0.0.1:5174/). Choose **Guided QA** for an Orders baseline or failure recovery check. Stop script-owned services with `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Stop-Demo.ps1`.

For manual startup, use three terminals:

| Terminal | Commands | Address |
| --- | --- | --- |
| Demo shop | `cd demo-app` then `npm.cmd run dev` | `http://127.0.0.1:5173/` |
| Scan bridge | `cd dashboard` then `npm.cmd run bridge` | `http://127.0.0.1:5175/` |
| Dashboard UI | `cd dashboard` then `npm.cmd run dev` | `http://127.0.0.1:5174/` |

Run each terminal's commands from the repository root. Open the dashboard UI, enter `http://127.0.0.1:5173/orders`, confirm authorization, and select **Run Scan**. You can switch to **Scan report** while it runs; the status remains visible and the report opens when complete. A scan may take several minutes. Use **Open existing report** to inspect a saved JSON report instead.

If the scanner says Chromium is missing, restart the bridge after installing it with the command above. If you use a custom browser installation, set `$env:PLAYWRIGHT_BROWSERS_PATH` in the bridge terminal before `npm.cmd run bridge`.

See [dashboard/README.md](dashboard/README.md) for report import, regression export, checks and current limitations. See [demo-app/README.md](demo-app/README.md) for the buggy/fixed demo modes.

## Scan modes

- Standard: read-only black-box scan (default).
- Paper & Grain semantic: target `/shop` or `/` for bound search, or `/orders` for failure recovery. Only the selected page is explored.
- Paper & Grain disposable checkout: start a dedicated demo instance with `$env:DEMO_RESET='1'` in its PowerShell terminal, target `/checkout`, and explicitly confirm disposable authorization. Resets erase every demo session. Do not use this preset on shared or production data.

For the React demo, set `PORT=5176` (PowerShell: `$env:PORT='5176'`) to avoid the dashboard bridge's default port 5175. C6 acceptance passed for the v0.2.0 product checkpoint; the historical test matrix was recorded in the local, untracked CHECKPOINT_V0.2.0.md.
