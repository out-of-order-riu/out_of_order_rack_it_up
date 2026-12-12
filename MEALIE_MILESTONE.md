# Mealie external reliability milestone

**Developer-guided detection confirmed the historical stale search defect on v3.31.0.** The same schedule on v3.32.0 produced the correct result. Automatic discovery remains unvalidated for this workflow. The previous standalone Chromium regression supplies independent ground truth only.

|Local fixture|Forward controls|Reversed delivery|Detector result|
|---|---|---|---|
|[v3.31.0](http://127.0.0.1:9919/user/profile/)|3/3 Banana Bread|Banana Bread changed to Apple Pie with banana still entered|One confirmed race-reorder, initial trial plus 3/3 confirmations, 40.46 s|
|[v3.32.0](http://127.0.0.1:9918/user/profile/)|3/3 Banana Bread|Banana Bread remained visible|One evaluated reversal, no finding, 25.42 s|

The first buggy reversal delivered banana at 4154 ms and apple at 4221 ms. Fixed delivered banana at 4470 ms and apple at 4563 ms. Times are measured from each execution start. One passing schedule cannot establish overall correctness.

## Inspect locally

Open [dashboard](http://127.0.0.1:5204/) and choose **Open existing report**. Select every file in one [milestone folder](runs/milestone/). Expand **Query delivery evidence** and **Workflow screenshots**. Bundles 01 and 02 are Mealie, 03 and 04 are synthetic inconclusive controls, 05 and 06 are the Paper & Grain buggy/fixed abort checks. All six imports verified in Chromium. Original run folders are [buggy](runs/guided-1797096331197/) and [fixed](runs/guided-1797096333234/).

From runs/stable if stopped, run these PowerShell commands with Docker Desktop running.

```powershell
docker start oss-mealie-31 oss-mealie-32
pwsh -File .\runs\start-practical.ps1
```

Use the existing synthetic sign-in from %LOCALAPPDATA%\oss-reliability\account.json. From the profile page open global search. Normal loopback speed need not reproduce the race. The CLI uses the existing private synthetic sessions. To repeat both evaluations from this checkout run

```powershell
foreach ($port in 9919,9918) {
  node --import tsx src/engine/cli.ts guided "http://127.0.0.1:$port/user/profile/" --authorized-local-qa --workflow samples/guided-mealie-search.json --storage-state "$env:LOCALAPPDATA/oss-reliability/$port.json" --evaluate --latest-query search --repeatable-date
}
```

## Implementation and limits

Engine 0917648cf3e4282eae7f30d7c3e0cbbd0b37e263, dashboard d0d78006c5a887bc2f6772790c59ff32de7ec34f. The former ordered check waited for the previous result before issuing the latest query. Its abort test was also ineligible. Browser observations showed changing time-based search seeds and a changing home feed request even with stable search URLs (runs/seed-check.log and different.log).

Both builds now start on the ordinary profile page with the same global dialog. A declared pie warm-up lets initial ratings traffic settle before the apple/banana pair. The optional repeatable-date flag uses Playwright fixed browser Date values one second apart for those inputs, captured once per evaluation. Network timing uses the host clock. No URL rewriting, key removal, traffic exclusion, site changes or eligibility overrides. This controlled date environment is unsuitable for drawing conclusions about time-sensitive application logic.

The runner waits for dispatch of the first GET. Equal 1250 ms control latency establishes real overlap. The existing engine swaps the last two deliveries only when the dependency graph permits it and the full schedule passes recurring identity checks. The explicit binding requires the latest input to remain present and maps exact declared result text. Reverse trials require evidence of the latest result before releasing the older reply. The detector still handles classification, minimization and confirmation. Extra traffic, missing results, unstable identities and unsupported schedules can leave the check inconclusive. No remote targets or mutation rights added.

## Verification

- node dashboard/test/latest-query.mjs exercised the actual CLI on temporary synthetic fixtures. Buggy confirmed 3/3, fixed evaluated with zero findings. Missing first request and nonrecurring timestamp both exited 2 with no injected trial. See runs/check2.log.
- Root build, typecheck and lint passed. Eight focused engine suites passed 90/90. Controlled dependency harness retained 5/5 automatic dependent workflows, 8/8 explicit and 24/24 guided checks. Demo passed 22/22. Paper & Grain abort confirmed 3/3 on buggy and produced no finding on fixed.
- Dashboard build, guided CLI integration and 29 focused unit checks passed. Browser suite passed nine with two optional saved-bundle skips. See runs/ext-results.txt, last-tests.log, last-browser.log and last-import.log. No AI calls or external network tests.
