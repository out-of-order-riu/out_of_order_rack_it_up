# OutOfOrder judge walkthrough

**Pitch** — OutOfOrder helps web developers reproduce timing bugs on authorized local fixtures, see the rule that failed and hand the evidence to whoever will fix it.

## One minute

A shopper types `re`, then `react`. React Notebook appears. A late response replaces it with the desk tray from the earlier search. Every request succeeded, yet the screen is wrong. A normal browser test can miss this because the failure depends on response order.

OutOfOrder records a baseline, changes timing in a controlled browser and checks whether the intended schedule actually happened. The shop supplies an expectation that visible results follow the latest query. A repeatable violation can support confirmation. Without the expectation, the same difference may only warrant investigation. A comparison that could not run tells us even less.

Open the evidence to compare the two states and see which checks ran. A developer can review the rule and reproduction count, export the evidence and decide what to verify next. AI assistance is optional.

## Before presenting

For this candidate start with the [one-click showcase walkthrough](semifinal-release.md). Label the interactive illustration, saved evidence and local runs separately.

The public registry currently serves `1.0.0` (while `v1.1.0` is prepared pending final QA and release approval). Use the [source setup](../README.md#try-it-locally) from this branch for the new guidance, V2 Playwright preview, read-only MCP setup, and local priority preview. Stop any previous demo before reusing the ports.

**Published Linux amd64 image (`1.0.0`)** with Chromium and a persistent report volume

```sh
docker pull ghcr.io/out-of-order-riu/outoforder:1.0.0
docker run --rm --init -p 127.0.0.1:5174:5174 -v outoforder:/data ghcr.io/out-of-order-riu/outoforder:1.0.0
```

**Published npm package (`1.0.0`)** on Windows or Linux with Node.js 24+ and [Chromium dependencies](distribution.md)

```sh
npm install -g outoforder@1.0.0
outoforder setup
outoforder demo
```

Open http://127.0.0.1:5174. Enter http://127.0.0.1:5173/shop in the dashboard. Docker resolves that address inside the container. Keep the dashboard on loopback. Use only authorized synthetic data. A full scan can take several minutes. Prepare the saved files first and identify each source aloud.

## Three minutes

| Time | Show | Explain |
| --- | --- | --- |
| 0–30 s | Show the [shop search example](../demo-app/README.md) with the input and stale result together. | The latest query should win. Label any recording. |
| 30–60 s | Point to the read-only Paper & Grain preset and target. Explain permission before selecting Run Scan. | A supplied rule binds the input to the expected output. Only show a live result if it has completed. |
| 60–105 s | Switch explicitly to a **saved checkout example**. Import all three JSON files and both PNGs from [offline-demo](../dashboard/offline-demo/). Open the confirmed finding. | One checkout action should produce one order. The isolated backend recorded duplicates in 3/3 reproductions. Compare screenshots and the request timeline. The screenshots alone cannot prove persistence. |
| 105–135 s | Show the Playwright preview. Return to the report and open Export for Coding Agent. | Source generation is separate from running the test. The evidence export supports review even when an executable test is unavailable. |
| 135–170 s | Import the QA sample below and show the local priority. If available, compare a genuine consented plan and export its review state. | State exactly what came from the report, the developer and the provider. |
| 170–180 s | Close on the paired search control. | A reliable fix keeps React Notebook visible after the older response settles. Verify the same order was exercised. |

## QA planner

1. Import [qa-coverage-gap.json](../samples/qa-coverage-gap.json) alone with **Choose report files**. This is the synthetic planner test fixture. J1 has no correctness checks and zero completed comparisons. The local priority is **Define the expected result**. No provider is needed.
2. For a consented demonstration, configure ADAPTION_API_KEY and ADAPTION_MODEL on the server only. Supply the public [music example](../dashboard/test/planner-cases.mjs) as developer intent. The latest song search should determine the displayed tracks. Explicitly include that context and inspect the payload before choosing **Analyze Coverage**.
3. Compare the returned J1 proposal with the local priority. Does it specify a manual action, a visible result a reviewer can distinguish, a prerequisite and something still unknown? Reject advice that simply restates the category or assumes a diagnosis. Confirm the expectation with the application owner.
4. Mark a suitable check **Reviewed**, then **Download QA Plan**. Point out outstanding work and any pending items. Review never executes the proposal or changes a finding.

No genuine provider output accompanies this sample. If credentials, consent or a valid response are missing, stop at the local priority. Describe the remaining steps as unverified. Browser tests use mock responses.

## Questions to expect

- **Why use this alongside Playwright?** Playwright drives the browser. OutOfOrder coordinates the baseline, schedule checks, repeated rule evaluation and evidence packaging. A normal end-to-end suite remains useful for maintaining specific assertions.
- **Can it discover unknown defects in arbitrary apps?** Application intent often requires a supplied rule. [Mealie](../MEALIE_MILESTONE.md) was guided reproduction of a known defect on v3.31.0 with synthetic data and a v3.32.0 fixed control. The workflow was supplied.
- **How strong is the benchmark?** [RaceBench](BENCHMARK.md) is self-authored. Keep assisted results separate from unassisted results. Misses and inconclusive runs matter. The [partial planner input](../dashboard/test/advisor-examples.json) records one ineligible trial and zero comparisons.
- **What can I export?** Executable tests require supported Paper & Grain contracts and complete evidence. Review the whole report for sensitive details before sharing Markdown or JSON.
- **What remains unresolved?** Preserve the earlier repository and initial import records. Be ready to identify their relationship, when individual files were written and who authored them. Commit timestamps alone cannot settle those questions. Do not claim OxCode eligibility without qualifying evidence.
