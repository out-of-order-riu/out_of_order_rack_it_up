# Blind functional acceptance

Use Node 22.12+ and an explicitly authorized, disposable local QA instance with synthetic data. Keep the application running separately. No AI keys or application-specific configuration file are required.

## Start from the repository root

```sh
npm ci
npm --prefix dashboard ci
node node_modules/playwright/cli.js install chromium --only-shell
npm run build
npm --prefix dashboard run bridge
```

In another terminal at the repository root run `npm --prefix dashboard run dev`. Open [the dashboard](http://127.0.0.1:5174/). The bridge listens on 5175. Restart it after rebuilding the engine.

## Run one check at a time

1. Before scanning, identify a seeded record, a different input that should produce an empty state, or a known detail view. Record the exact expected strings from the seed and the intended UI contract. Verify manually if the wording is uncertain. Do not adopt the scanner's output as ground truth.
2. In **Automatic testing**, enter a simple `http://127.0.0.1:PORT/path` URL, confirm permission and use the standard scan. Alternatively import matching `explore.json`, `scope.json` and `detection-report.json`. Discovery can finish with zero comparisons.
3. In **Review discovered checks**, inspect the source page and action number. The list shows up to 12 controls, prioritizing text transitions and single GETs, plus up to 12 source pages. Link counts, changed text and GETs are observations. A page check loads the URL directly and cannot establish that a link works.
4. Select an ID-based button or text/search input. Enter the synthetic input when needed and a new, unique, exact visible result. Add a second required string to check both identity and count. A page check can verify stable text already on that page. Use printable ASCII without double quotes or backslashes. Confirm both independent review and authorization, then **Evaluate reviewed check**.
5. For an eligible GET, choose the GET-bound functional check or explicitly request an abort comparison. A text-only check makes no network assertion. Three successful clean replays verify one declared check. An incorrect expectation stops the run and does not establish a defect. Review screenshots and module outcomes. Use **Review another check from the previous discovery** for a different input. Include a deliberately wrong expectation as a negative control.
6. For accessibility, choose **Guided QA → Accessibility only** on the authorized page. Inspect the six selected axe rules, violation counts and incomplete rules separately. A redirect leaves the requested page unaudited.
7. Use **Download JSON** or **Download Markdown** for compact deterministic evidence. Keep raw reports, screenshots, traces and sessions private. Optionally configure Adaption in the bridge as described in [the dashboard guide](dashboard/README.md). Preview the projection, include only explicitly consented synthetic context and select **Analyze Coverage**. Review suggestions against the fixture before entering any check. **Download QA Plan** exports proposals separately. Groq remains optional for finding interpretation.

## Limits and interpretation

- A completed comparison is one evaluated schedule. A confirmed finding requires the existing reproduction checks. Zero comparisons, no findings or a clean accessibility result cannot establish overall reliability.
- Unsupported means the control or operation is outside the supported contract. Keep it manual. Inconclusive means evidence was insufficient, for example ambiguous text, absent GET, missing overlap or unstable request identity. Failed means execution could not complete normally. Check the URL, session, availability and control uniqueness. Record unrequested modules separately and use unknown for absent legacy evidence.
- The dashboard starts fresh sessions. It cannot run arbitrary locators, scripted setup, Enter-to-submit searches, POST forms or multi-step reviews. Discovery can miss debounced responses, generated IDs, repeated content, hash routes and controls behind authentication. Direct page checks do not compare entire lists. A single observed GET can be unrelated to an action. Confirm its purpose independently.
- For an authenticated fixture, use the existing CLI with a private synthetic Playwright storage state. Example from the repository root, replacing the target and paths with authorized local values:

```sh
node dist/engine/cli.js guided http://127.0.0.1:8080/items --workflow runs/check.json --authorized-local-qa --storage-state runs/private-state.json
```

An example declaration for a local filter is `{"steps":[{"action":"input","id":"filter","value":"xy"}],"expect":{"visibleOnly":true,"text":"No matches"}}`. Use empty steps for a direct page assertion. Replace `"visibleOnly":true` with `"path":"/api/items"` to require a final-step GET. Add `"alsoText":"Quartz"` inside the expectation for a second independent result. Only GET-bound action workflows can use `--evaluate`. Paired ordering checks retain their [existing CLI contract](MEALIE_MILESTONE.md). Never commit a storage state.

## Acceptance matrix

Use one row per workflow and version. Include the branch SHA, fixture seed, expectation source, module statuses and redacted evidence references. Count each distinct workflow once, even if replayed three times.

| App/version and check | Discovery status / interactions | Control candidates / single GET | Reviewed checks | Clean baselines | Verified checks | Async comparisons / findings | Axe rules violated / elements | Blocker or evidence |
|---|---|---|---|---|---|---|---|---|
| Example version, local empty state | complete / 2 | 1 / 0 | 1 | 3/3 | 1 | not requested | not requested | synthetic seed |

For a reproducible smoke test after both builds, run `node test/review-live.mjs` from `dashboard`. It starts temporary local services and exercises review, a local filter, detail text, a wrong expectation and same-path bootstrap traffic.

## Development checks

| Fixture | Prior evidence | This branch |
|---|---|---|
| Navidrome | 37 interactions, five async, 21 completed replays, zero comparisons. Earlier guided form refusal. | Guided CLI with explicit read-only GET form, synthetic session, exact count “1-1 of 1” and title “Gamma Drift”. 3/3 clean checks, one verified workflow, one GET abort comparison, zero findings. No claim about other searches or reversed delivery. |
| Kanboard | 777 interactions, 727 links, 50 inputs, zero eligible journeys. Three manual checks. Separate historical axe result of one rule affecting 16 elements. | Historical import exposed 32 compatible source URLs. Probe details unknown. Fresh task-detail check redirected to sign-in, zero verified checks, no reliability requested, accessibility inconclusive. No active session or local fixture credentials found. |
| Paper & Grain | Known buggy and fixed Orders controls. | Fresh runs each passed 3/3 controls and completed one abort comparison. Buggy confirmed 3/3. Fixed had no finding. |
| Mealie 3.31 / 3.32 | [Saved comparison](MEALIE_MILESTONE.md) confirmed the stale result on 3.31 and retained the latest result on 3.32. | Fresh profile searches returned no expected result on either instance. Zero verified baselines and comparisons. The active fixture lacked the expected seeded results. Historical evidence only for the version contrast. |

The real-world comparisons above reuse historical discovery and new directed checks. They do not measure an increase in automatic coverage.
