# Practical local reliability testing

> **Historical test log (`codex/journey-reliability`, `10dc830`).** Preserved as local engineering evidence. References to `runs/stable`, `runs/showcase/`, and port `5204` reflect that isolated test setup.

Tested feature branch codex/journey-reliability at 10dc830e5584802653b422e542a690686d1070dc. Use this checkout (runs/stable), not the historical dashboard. Local evidence is ignored by Git.

## Demonstration

Open [the feature dashboard](http://127.0.0.1:5204/). On Overview choose Open existing report. Select all files from **one** folder in `runs/showcase/` (local gitignored evidence directory). Expand Workflow screenshots or open a finding. Each folder has a report, scope audit and referenced PNGs. Chromium verified all nine imports. The existing dashboard at 5194 belongs to the earlier validation checkout.

From the original outoforder folder, if services have stopped, use PowerShell.

```powershell
pwsh -File .\runs\oss\start.ps1
Set-Location .\runs\stable
pwsh -File .\runs\start-practical.ps1
```

The first command reuses Docker Desktop containers and the original fixtures. The second script starts the feature preview on 5204 and bridge on 5205. This installation uses existing local dependency junctions and built dashboard assets. Run npm.cmd --prefix dashboard run build after UI changes.

|Folder|Fixture and observation|
|---|---|
|01 and 02|[Buggy orders](http://127.0.0.1:5183/orders) and [fixed](http://127.0.0.1:5176/orders). Both guided healthy baselines passed 3/3. Aborting the final GET left the buggy loader visible, confirmed 3/3. Fixed offered recovery, zero findings.|
|03 and 04|[Mealie 3.31.0](http://127.0.0.1:9919/g/testkitchen) and [3.32.0](http://127.0.0.1:9918/g/testkitchen). Both guided searches reached Apple Pie then Banana Bread in the dialog 3/3. The final GET failed the recurring identity gate. Zero fault comparisons.|
|05|[Jellyfin Web 10.11.5](http://127.0.0.1:8097/web/#/details?id=a416f069de25a20c439234146d087b27). Guided More → Edit subtitles reached the editor. Step 3 was refused because Search is a form submit control. The read-only guard also blocked background mutation traffic. No subtitle fault injected.|
|06 and 07|Synthetic CLI regression fixtures, saved after their temporary server stopped. Three successful baselines each. Targeted abort confirmed the stuck state 3/3, recovered control had no findings.|
|08 and 09|Automatic read-only orders scans. Buggy confirmed four rows and suspected one. History 500, abort and timeout each reproduced 3/3. The fourth was a search timeout. Fixed had zero findings. Both evaluated 3 of 7 detector journeys. No declared workflow oracle.|

Synthetic credentials remain in the protected %LOCALAPPDATA%\oss-reliability folder (account.json for Mealie, jelly.json for Jellyfin). Keep session files outside reports. Historical independent ground truth remains distinct. Mealie 3.31.0 previously showed Apple Pie after banana when responses were inverted. 3.32.0 retained Banana Bread. The new ordered check deliberately waits for the first result and does not test that inversion. Changing query seeds are a likely reason for ineligibility. Jellyfin previously cleared the spinner on empty success but retained it through 116 seconds during a delayed response. Neither upstream defect was detected by this product run.

## Run the product

From runs/stable, with authorized synthetic fixtures only.

```powershell
npm.cmd run outoforder -- guided http://127.0.0.1:5183/orders --workflow samples/guided-orders.json --authorized-local-qa --evaluate
npm.cmd run outoforder -- scan http://127.0.0.1:5183/orders --detect --dependent --out runs/local-demo
node --import tsx src/engine/cli.ts guided http://127.0.0.1:9919/g/testkitchen --workflow runs/search.json --storage-state "$env:LOCALAPPDATA/oss-reliability/9919.json" --authorized-local-qa --evaluate
node --import tsx src/engine/cli.ts guided 'http://127.0.0.1:8097/web/#/details?id=a416f069de25a20c439234146d087b27' --workflow runs/subtitle.json --storage-state "$env:LOCALAPPDATA/oss-reliability/8097.json" --authorized-local-qa --evaluate
```

Use 5176 or 9918 and its corresponding session file for fixed controls. The OSS JSON files are fixture-specific local inputs. No engine selector is application-specific. For new reports select detection-report.json and scope.json together. Copy referenced screenshots into the same import folder if desired. The CLI prints its output directory. Exit 2 indicates inconclusive workflow or reliability evaluation. Exit 0 does not mean defect-free.

- Guided plans support up to eight click/input steps by simple id, visible class or button dataId. The expectation specifies a GET path, exact visible text and id, class or dialogClass. Optional previousText requires two distinct consecutive values on one field and checks the previous result before the last input. No arbitrary browser code, form submission, remote addresses or mutation opt-in.
- Without --evaluate the legacy baseline check remains available. With --evaluate the existing detector runs three healthy baselines, then considers one final-step GET abort. No setup perturbation. Identity recurrence, safety, budgets, validation, classification and 3/3 confirmation remain in the existing detector. The dashboard separates guided baseline evidence, fault comparisons, applied attempts, confirmed and suspected rows. Screenshots also work on inconclusive runs.
- --dependent is opt-in read-only IPv4 loopback discovery. It retains up to three prerequisites and replays them within the action budget, checking live controls and limiting newly exposed children to simple IDs. This is bounded exploration, not arbitrary SPA navigation. Background activity can still generate candidates. A completed replay alone never verifies the intended outcome.

## Verification

Automatic completion of the original five dependent patterns improved from 0/5 to 5/5 on the controlled harness. Direct and click-dependent controls stayed at 2/2 each. All eight explicit baselines and all 24 guided executions passed. The heartbeat case still generated an unrelated journey. Only the dependent menu choice reached /done. See runs/workflow-1797093809406 and runs/dep-final.log. OSS guided bundles were produced during implementation before the final import validation and automatic prefix hardening, then verified on the feature build.

- node --import tsx dashboard/test/journey-reliability.mjs and node dashboard/test/guided-cli.mjs passed. CLI cases include missing authorization, blocked POST, destructive label, duplicate controls, unchanged output, recovery and stuck state.
- npm.cmd run build, typecheck and lint passed. npm.cmd test -- tests/scope.test.ts tests/safety.test.ts tests/runner.test.ts tests/explorer.test.ts tests/journeys.test.ts tests/conformance.test.ts tests/guided.test.ts tests/hardening-engine-resilience.test.ts passed 90/90.
- Demo npm.cmd test passed 22/22. Dashboard build passed. Report, bridge and export tests passed 28/28. Dashboard browser tests passed 9 with two optional saved-bundle skips. No AI calls.
- Logs are under runs/practical*.log, runs/practical.txt and runs/showcase.log. The two original automatic controls used standard scan --detect without --dependent for comparability.

Next prioritize stable target identity evidence and a controlled two-response schedule before claiming race coverage. Keep form and mutation restrictions intact.
