# OutOfOrder dashboard

The dashboard opens saved reports and starts read-only scans of local targets by default. Explicit Paper & Grain presets also support semantic search and authorized disposable checkout. For the full three-terminal demo setup, see the [root README](../README.md). From the repository root, build the engine and install the dashboard once:

```powershell
npm.cmd run build
cd dashboard
npm.cmd ci
```

## Adaptive QA Planner

Set `ADAPTION_API_KEY` and `ADAPTION_MODEL` in the ignored `dashboard/.env` file or the bridge environment.
Use the verified hosted model `gemma-4-26b-a4b-it` or a configured `stack:<slug>`.
Keep both variables server-side. Restart `npm.cmd run bridge` after changes.
Run `npm.cmd run dev` in a second dashboard terminal, open http://127.0.0.1:5174 and choose
`offline-demo/detection-report.json` with **Choose report files**. Find **Adaptive QA Planner** and click **Analyze Coverage**.

Each click makes one potentially billable [Responses API](https://docs.adaptionlabs.ai/api/resources/responses/methods/create) request when configured.
Preview the anonymous evidence before sending. All recorded journeys contribute to reason counts. Up to six representative rows are sent. The mapping to local journey IDs stays in the browser.
Optionally enter a short public description and intended behavior, then select **Include context**. Edits clear consent. Avoid any private details.
The request [overrides stack defaults](https://docs.adaptionlabs.ai/inference-stacks/generate-a-model-response/) to disable tools, memory and self-improvement and sets storage off.
Switching reports discards pending advice. An already submitted request may still incur charges.
The dashboard computes recorded journey coverage locally. The bridge chooses applicable categories and evidence references. The model proposes manual checks, expectations, prerequisites and unknowns. Validation cannot establish factual accuracy.
Use **Reviewed** to record review only. **Copy QA Plan** and **Download QA Plan** include the submitted context and review status. Save the plan before navigating away or analyzing again. The coding-agent export stays independent.

### Optional live verification

From `dashboard`, run `node --env-file=.env test/adaption-live.mjs` to send three requests.
Append `defect`, `control` or `partial` to send just one. With shell credentials omit `--env-file=.env`.
The planner cases are `missing`, `baseline`, `music` and `accessibility`. Each selected case sends one request.
The script prints the returned model (or configured fallback), elapsed milliseconds, token usage when available and validated advice.
The fixtures in `test/advisor-examples.json` are projections of three saved guided reliability reports.

| Example | Evidence | Review the recommendation for |
| --- | --- | --- |
| defect | One confirmed finding and one comparison | Regression coverage for the observed behavior |
| control | One evaluated journey and no findings | Additional orders or timing variations without asserting a defect |
| partial | One partial journey and zero comparisons | A comparable baseline and observable outcome before drawing conclusions |

Normal tests use simulated provider responses and never require a key.

Run `npm.cmd run bridge` and `npm.cmd run dev` in separate terminals from `dashboard/`. Start the buggy demo with `npm.cmd run dev` from `demo-app/`. Open `http://127.0.0.1:5174/`, enter `http://127.0.0.1:5173/orders`, select the authorization checkbox, and choose **Run Scan**. The bridge listens on port 5175 and the demo on port 5173. Live scans accept loopback HTTP targets only. The engine still verifies scope and enforces its limits. Standard scans block non-read-only HTTP methods; GET may still have side effects. Only the explicitly authorized disposable checkout preset enables mutation flags. One scan can run at a time. Status and bounded diagnostics appear on the overview, and a successful report opens automatically. A failed scan leaves the error visible. Keep the bridge local; it is not a public service.
You can switch to **Scan report** while a scan runs. Its status and diagnostics stay visible there, and the new report opens when the scan completes. Returning to Overview does not start a second scan.

## Guided QA

Overview separates **Automatic testing** from **Guided QA**. With the demo, bridge and UI running, choose **Guided QA**, keep the **Orders baseline** preset, use `http://127.0.0.1:5173/orders`, confirm authorization and choose **Run Guided QA**. The baseline replays the existing `samples/guided-orders.json` workflow three times and checks the expected order-history GET and visible result. **Orders failure recovery** uses the same workflow with the existing GET-abort evaluation. A completed guided report opens in the normal report view and records its testing mode, run status, workflow coverage, findings and any inconclusive reason.

The Overview presets use shipped workflows and fixed flags. Scan reports also offer [reviewed checks](../FUNCTIONAL_ACCEPTANCE.md) for eligible source pages and controls. Confirm the target, independent expectation and authorization for each run. The bridge accepts bounded fields and sends a declarative check to the engine over standard input. The browser cannot supply filesystem paths, arbitrary selectors, scripts, commands, session files or extra flags. One scan or guided run can execute at a time.

If Playwright reports a missing Chromium executable, install its headless shell from the repository root with `node node_modules/playwright/cli.js install chromium --only-shell`, then restart the bridge. This workspace also has a Chromium install under `$env:TEMP/outoforder-c0-browsers`; the bridge now uses it automatically when no default installation or explicit `PLAYWRIGHT_BROWSERS_PATH` is present. To choose an installation yourself, set `$env:PLAYWRIGHT_BROWSERS_PATH` in the **bridge terminal before** running `npm.cmd run bridge`.

Choose **Open existing report** and select or drop JSON files from one scan. To view screenshots, include the referenced PNG files from that run's `screenshots/` directory in the same selection.

- Use `detection-report.json` for confirmed findings, suspected divergences and run diagnostics. You can also open `findings.json` by itself or select it with the full report when the confirmed findings match.
- Include `scope.json` for the recorded target, verification method, time and limits. Include `explore.json` for the exploration time and action counts. These can be opened without a detection report.
- When only findings are imported, the dashboard displays a recorded journey URL if one is available. This is historical evidence, not a currently running target or a scope verification.
- Single finding files are supported. The repository’s three `samples/finding-*.json` examples open under **Unclassified findings** because they lack a verdict.

Confirmed findings require the engine’s `CONFIRMED` verdict and at least one named invariant. Severity is derived from an explicit rule map, with the highest applicable rule shown. The current engine's idempotency rule scores Critical, UI recovery and exception rules High, and wrong-page effects Medium. Unsupported rules are **Unscored**. Suspected and unclassified entries have no severity and remain in collapsed sections. These labels describe the demonstrated rule, not a universal impact assessment.

An import may contain up to four JSON files (20 MiB each) and 40 explicitly selected PNG screenshots (10 MiB each). Screenshots render only when a selected PNG matches a referenced `runs/<run>/screenshots/<name>.png` path. Live scan screenshots are served only from the completed run's canonical screenshot directory when referenced by its report. Missing or corrupt images show unavailable evidence. The browser never fetches image paths from imported JSON. Completion stays unknown for saved artifacts without a trustworthy final run status; a successful live bridge run displays Completed. The detail view shows journey steps, the minimal perturbation, baseline/failing diffs, console and page errors when present, and stacked request timelines on a shared relative millisecond scale. Pending requests show no inferred duration. Delivery inversions are highlighted as evidence, not proof of a bug.

## Regression export

A finding detail offers a `.spec.ts` download and code preview when a **confirmed** rule, journey, perturbation and targeted request evidence match the local Paper & Grain contract. Supported cases are bound stale search reordering, isolated-backend duplicate checkout, and order-history HTTP 500 or aborted-request recovery. Other rules and failure modes show an unavailable reason. Suspected and unclassified findings never export. The demo-only test checks `/healthz` at runtime; the supplied `TARGET_URL` must be an authorized, isolated buggy or fixed demo origin. Each Playwright test starts with a fresh browser context. Checkout uses a fresh demo session, and history verifies Retry. No downloaded test is run by the dashboard.

Install the standard `playwright` package and Chromium in the test project, then run a downloaded file there with `TARGET_URL` set to the test demo origin. The generated source imports `playwright/test`; it has no OutOfOrder runtime import. For the repository's recorded scan evidence, `node --disable-warning=ExperimentalWarning --experimental-strip-types test/run-generated.mjs` generates, typechecks and runs all three cases against both demo modes. It expects an assertion failure on buggy and success on fixed. Set `PLAYWRIGHT_BROWSERS_PATH` if Chromium is installed outside the default location. `test/scan-search-evidence.mjs` reproduces the local programmatic search-binding scan after the root engine build. The CLI accepts --bindings; the demo-assisted preset supplies the reviewed configuration. Unbound search divergences stay suspected.

## Agent evidence export

Every open report also has an **Export for Coding Agent** panel. It offers **Copy Markdown**, **Download Markdown**, **Copy JSON**, and **Download JSON**. The export is built entirely in the browser from the imported report: it needs no API key, LLM, bridge call, filesystem read, or external request. The output is deterministic for the same report.

The compact brief keeps engine classifications, severity, reproduction counts, observed diffs, request status and timing summaries, console/page error counts and redacted text, guided workflow results, scope metadata, and coverage limitations. It uses a strict allowlist and stable references such as `artifact:detection-report.json`, `finding:<id>`, `runs/<run>/screenshots/<file>.png`, and `finding:<id>#request/failing/<index>`.

Selectors, input values, request headers, cookies, authentication data, request query strings and fragments, request identity keys, absolute filesystem paths, unsafe screenshot references, email addresses, and common secret patterns are omitted or redacted. The panel lists these rules, and capped text is marked `[truncated]` in the export. Legacy reports without workflow or coverage data still export and are labelled as unknown completeness.

The panel shows the original imported JSON and both compact artifacts as estimated input tokens. All three use `ceil(characters / 4)`, the same rough estimate as AI insights, not a tokenizer count. The displayed reduction is context size only; it is not a prediction or measurement of coding-agent token, cost, or time savings. Very small reports can produce a compact brief larger than the original JSON.


## Checks

```powershell
npm.cmd test
npm.cmd run build
node node_modules/playwright/cli.js install chromium --only-shell
npm.cmd run test:browser
```

With the demo, bridge and UI running, `node --test test/live.test.mjs` performs an optional real scan through the dashboard. Set `PLAYWRIGHT_BROWSERS_PATH` to the installed Chromium location if needed. The scan can take several minutes.

The default browser suite covers synthetic data, local import, evidence rendering, errors and the narrow layout. To also check saved scans, set the two environment variables below before running `npm.cmd run test:browser`. Paths are relative to `dashboard/`. Set `PLAYWRIGHT_BROWSERS_PATH` if using an existing custom Chromium installation.

```powershell
$env:OUTOFORDER_C2_REAL_RUN = '../runs/c11-react-1796721143115-buggy-estimate'
$env:OUTOFORDER_C2_CHECKOUT_RUN = '../runs/c11-react-1796721143115-buggy-checkout'
```

The estimate test opens the full report, matching findings array, scope audit and exploration artifact together. The checkout test opens the findings array by itself, then opens the repository’s legacy search example.

## C6 offline fallback and current limits

`offline-demo/` contains a saved **real buggy checkout scan**: `detection-report.json`, `scope.json`, `explore.json`, and the two referenced PNGs. With the dashboard running, choose all five files together to inspect the confirmed 3/3 idempotency finding, scope audit, request timeline, and screenshots without a scanner. The target port and timestamps are historical; a saved report does not establish that the target is currently reachable. This is real local demo evidence, not a synthetic fixture.

The default bridge mode is read-only. Select Paper & Grain semantic scan for / or /shop (or /orders for failure recovery). Select disposable checkout only on /checkout of a dedicated instance started with DEMO_RESET=1, and explicitly acknowledge that all sessions may be erased. The manifest is a compatibility declaration, not proof of isolation; the runner checks the same-origin reset before each experiment. The bridge keeps jobs in memory; reload or restart requires reopening saved reports. Unsupported rules and timeouts remain unavailable for regression export. C6 passed for the v0.2.0 product checkpoint; see the root `CHECKPOINT_V0.2.0.md` for measured results and optional test skips.

For the recorded C6 verification, after building all packages, run `node test/c6-live.mjs` from `dashboard/` with ports 5174 and 5175 free. It starts and closes the demo, bridge, UI and browser, and repeats buggy/fixed scans plus reload/import twice. `node test/c6-checkout.mjs`, `node test/c6-history.mjs`, and `node test/c6-search.mjs` run the targeted real checkout, React history, and explicitly bound search matrices. Set `PLAYWRIGHT_BROWSERS_PATH` when using a custom Chromium install. Their unique run directories remain local under ignored `runs/`.

## Live preset acceptance

Run `node test/c6-presets.mjs` after building the root engine and dashboard. It repeats targeted buggy/fixed search, checkout and history scans via the actual dashboard, checks rule-backed 3/3 findings and downloads supported regressions. Run `node test/c6-live.mjs` separately for the full-site standard scan. Both acceptance scripts passed twice for the v0.2.0 checkpoint; see the root checkpoint for exact outputs and caveats.
