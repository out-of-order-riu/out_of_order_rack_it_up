# Journey reliability stabilization

Official [main](https://github.com/out-of-order-riu/out_of_order_rack_it_up) was d8409e73a06e2a851e218e3cb719678f545ee853 at checkout, identical to the investigation. Separate clone in runs/stable on codex/journey-reliability. Tested implementation **94048896e8de5233273942aff79f9e638cbcb545**. Later documentation commits do not change runtime behavior. Existing dependency junctions reuse the previous local validation install. Original OSS runs and worktrees preserved. No AI analysis, external scans, pushes, merges or tags.

## Scope and files

- 8ae0990 adds optional activateInput in src/contracts.ts, marks new text probes in src/engine/explorer.ts, propagates it in src/detect/journeys.ts and activates before filling in src/engine/runner.ts. Replay requires a unique focused target and fails closed on focus transfer. Retains fill for legacy actions and selectOption for selects. This corrects the demonstrated activation dependency. It does not replicate every per-key event.
- c8832e1 adds per-journey baseline diagnostics in src/detect/engine.ts and a workflow summary in src/engine/cli.ts. Discovery counts interactions, attempts count journeys started, and completed replays count baseline executions. Their denominators differ. Existing comparison dispositions, findings, verdicts, request identities and confirmation thresholds are unchanged. Automatic scans without a declared workflow outcome explicitly report inconclusive functional coverage even when detector checks completed. This conservative label does not invalidate a rule-backed finding.
- src/engine/guided.ts validates the guided file and checks observation evidence. The CLI uses the same authorization, audit, base safety policy, ordered browser executor, shared limiter and read-only request guards. The GET designation restricts the supported workflow to reads. Actual non-read requests remain blocked by the runner. No detector scheduling, injected failure, grading or export in this mode.
- b080a7a adds import validation and separates workflow results from detector checks in dashboard/src/features/report/report.ts and ReportView.tsx. No guessed provenance for legacy imports. Tests in tests/guided.test.ts, dashboard/test/journey-reliability.mjs (adapted from the investigation), dashboard/test/guided-cli.mjs and dashboard/test/report.test.mjs.

## Guided local pilot

From the feature clone, with an explicitly authorized synthetic fixture already running, use the following example for a page whose Show button fetches GET /done and changes the result element to READY.

```json
{"steps":[{"action":"click","id":"go"}],"expect":{"path":"/done","id":"result","text":"READY"}}
```

```powershell
npm.cmd run outoforder -- guided http://127.0.0.1:8080/fixture --workflow fixture.json --authorized-local-qa
```

Only canonical HTTP 127.0.0.1 URLs with port and simple path. Use one regular JSON file up to 8192 bytes, 1–8 click or input steps by simple ID. Input requires a value. Plain buttons and text/search fields outside forms only. No credentials, scripts, navigation commands, selectors, remote origins, arbitrary flags for mutation or supplied output paths. Use synthetic values only. Runner checks live control type, uniqueness, visibility and destructive labels. Fixture operators must still ensure GET endpoints are read-only.

Three fresh contexts must each complete replay, observe exactly one matching successful final-step GET and see the declared visible text become true. An already-satisfied outcome is rejected. First inconclusive attempt stops the check. Exit 0 means three observations, 2 means inconclusive, and invalid invocation fails before execution. Open detection-report.json and scope.json together from runs/guided-*/ in the feature dashboard. The report includes step, status, request count, changed state and screenshot references. Step diagnostics are one-based, requestStep follows the zero-based event contract. No guided finding is created.

## Controlled regression evidence

Original characterization in ../oss/runs/workflow-1797089885030. Final local artifacts below are relative to this clone. Tests use ephemeral loopback servers and synthetic data.

An intermediate string-based Playwright focus check in b080a7a rejected valid inputs. See runs/workflow-1797090596233 and runs/final5183, where only one detector journey was fully evaluated. Commit 9404889 restores a typed callback. Do not use the intermediate results as acceptance evidence.

### Accepted results on 9404889

node --import tsx dashboard/test/journey-reliability.mjs exited 0. See runs/workflow-1797090663536/summary.json and missing.json. Eight explicit controls remained green. Three fresh guided executions for each of eight patterns all met the expected GET and visible outcome (24/24).

|Controlled case|Prior automatic|Current automatic|Guided|
|---|---|---|---|
|Dialog, menu, reveal, focus transfer, dependent chain|No journeys|No journeys|15/15|
|Menu plus heartbeat|0/1|0/1|3/3 with menu choice|
|Click-activated input|0/2|2/2|3/3|
|Direct input|2/2|2/2|3/3|

Omitting the dialog opener caused replay failure at step 1. The heartbeat still generated a detector journey. It did not complete the intended action. In runs/verified-cli.log all CLI and dashboard checks passed including the unchanged UI negative case. The fixture received no prohibited POST or destructive action. Guided mode uses distinct provenance even for empty reports.

npm.cmd run typecheck, npm.cmd run lint and npm.cmd run build passed. npm.cmd test -- tests/scope.test.ts tests/safety.test.ts tests/runner.test.ts tests/explorer.test.ts tests/journeys.test.ts tests/conformance.test.ts tests/guided.test.ts passed 59/59. Logs in runs/verified.txt and runs/root-verified.log.

Paper & Grain read-only command was npm.cmd run outoforder -- scan http://127.0.0.1:5183/orders --detect --out runs/verified5183 and equivalent fixed 5176. Both exited 0. Buggy took 48.0 s, 36 runs, history 500/abort/timeout confirmed 3/3 each, plus a confirmed search timeout and one suspected finding. Fixed took 22.8 s, 21 runs and zero findings. Both retained three unsafe skips and 3/7 fully evaluated detector journeys. No explicit automatic workflow outcome was assumed. Chromium opened both reports and two original bundles (raw5183, auth9919) with their scope JSON using node runs/verified-imports.mjs. See runs/verified-imports.log and import screenshots.

## Integration notes

- Dashboard build via npm.cmd --prefix dashboard run build. From dashboard run node --experimental-strip-types --test test/report.test.mjs test/bridge.test.mjs test/export.test.mjs (28 passed) and npm.cmd run test:browser (9 passed, 2 optional saved React/checkout bundles skipped). No AI suites invoked. These checks ran on b080a7a with identical dashboard sources. See runs/build-dashboard.log, unit-final.log and browser-final.log.
- npm.cmd --prefix demo-app test passed 22/22 against the unchanged demo package (runs/demo-final.log).
- node dashboard/test/guided-cli.mjs starts a disposable local fixture and dashboard preview. It checks explicit authorization before first contact, a valid 3/3 observation, a matching GET without UI change, attempted POST, destructive label and duplicate IDs. Only the valid case may complete. It imports every generated report with its scope audit in Chromium.
- The original OSS Mealie and Jellyfin findings remain historical NOT REACHED. Opening saved files tests compatibility only. No evidence of improved autonomous coverage of either application.

## Remaining limits and next stage

Guided mode exercises only explicitly supplied baseline expectations. It cannot confirm a defect or generate a regression export. The runner observes a final-step request and a visible outcome transition, which is stronger than network activity alone but cannot prove causation if unrelated work produces both exact signals. Simple fields only. No recorder, modal discovery, arbitrary scripts, select operations, keyboard shortcuts or conditional waits added. Existing automatic discovery still misses dependent controls. Keep detector verdicts and functional reach separate.

Next add a bounded target-only experiment to guided mode after checking stable identities across baselines. Verify that setup steps stay unperturbed and missing requests remain ineligible. Preserve strict confirmation. Revalidate OSS targets separately only after the correct workflows can be exercised safely.
