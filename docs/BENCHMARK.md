# What the fixtures showed

On 16 December 2026, [baseline 402b285](https://github.com/out-of-order-riu/out_of_order_rack_it_up/commit/402b2858b96aaa4c39863e2fa1fa03ebb5bddfb4) ran on Windows 10.0.26300, Node 26.13.1, Playwright 1.65.2 and Chromium 159.0.8154.6. These are saved measurements of controlled fixtures. They do not estimate accuracy on unfamiliar apps. [Machine-readable rows](benchmark-results.json) include the common metadata, misses, counts and timing.

## Integration checks are separate from detection results

| Synthetic check on the combined build | Observed result |
|---|---|
| MCP handlers, SDK, stdio, read endpoint and projections | 32/32 targeted tests passed |
| Local bridge and CLI/MCP parity | 2/2 tests passed, including live reads and stored evidence |
| Installed independent client | 9/9 tools checked on each of two protocol versions |
| Installed Codex app-server 0.178.0-alpha.5 | 2/2 processes completed discovery, reads, denial and shutdown |

These checks exercise the evidence path. They add no new benchmark cases. See [package digest and client limitations](v2/mcp-compatibility.md).

## RaceBench • matching confirmations per 19 labelled bugs

**RaceBench is a simulation.** It feeds scripted run results to the detection engine and never opens a browser, so it measures the decision logic only. For results on real apps in a real browser see [race](race.md#what-it-found).

| Strategy and seed | Assisted | Unassisted | Extra assisted findings |
|---|---:|---:|---:|
| Random 1337 | 18/19 | 4/19 | 0 |
| Random 2025 | 16/19 | 4/19 | 0 |
| Random 9001 | 19/19 | 4/19 | 0 |
| Pairwise 1337 | 14/19 | 4/19 | 0 |
| Risk-guided 1337 | 19/19 | 4/19 | 1 |
| Adaptive 1337 | 19/19 | 4/19 | 1 |

Run `npm run benchmark` in the source checkout. The [runner](../benchmarks/racebench/runner.ts) used 6 reorder and 120 total experiments as limits. Assisted mode supplies app rules such as which result matches the latest query. Each row covers the same 34 scenarios. There were no false confirmations among 11 no-bug scenarios in either track. Extra findings on a scenario count separately. Each configuration recorded 12 inconclusive experiments across three expected inconclusive scenarios and one unexpected case (intermittent-failure). Suspicions do not count as confirmations. Total shell time was 4.203 s.

## Paper & Grain • paired checks

| Synthetic workflow | Confirmed findings / engine runs, buggy | Patched | Pair elapsed |
|---|---:|---:|---:|
| Search binding and timeout | 2 / 17 | 0 / 11 | 55.184 s |
| Duplicate checkout | 1 / 17 | 0 / 14 | 37.411 s |
| Order history, each of vanilla and React | 3 / 19 | 0 / 10 | 69.147 s combined |

Run counts describe effort, not independent bugs or accuracy. The fixtures recorded no suspected, flaky, inconclusive or skipped comparisons in those checks. Generated Playwright assertions failed as intended on the buggy versions and passed on patched search (1/1), checkout (2/2) and history (1/1), 27.522 s combined. A separate preset UI test on this baseline timed out before any case ran. Its old locator failure is excluded. See the [search fixture](../dashboard/test/c6-search.mjs) and [export checks](../dashboard/test/run-generated.mjs).

## V2 • labelled calibration

| Case | Disposition | Valid attempts |
|---|---|---:|
| search-buggy | confirmed | 12/12 |
| search-fixed | no violation observed | 5/5 |
| control-abort | inapplicable, earlier request cancelled | 1/2 |
| control-no-overlap | inconclusive, no overlap | 1/2 |
| control-impatient | timing-sensitive | 6/6 |
| control-unnamed | suspected | 5/5 |
| Mealie v3.31.0 | confirmed | 12/12 |
| Mealie v3.32.0 | no violation observed | 11/11 |

The six local cases took 106.387 s. Requested → supported → reached → control-valid → intervention-verified → evaluated → confirmed was **6 → 6 → 6 → 4 → 4 → 4 → 1**. A matched delay preserves response order. The impatient control failed even with that delay (1/1), so ordering alone cannot explain it. The buggy search passed the sham (0 violations in 1 valid attempt). A missing sham is unavailable. Unsupported cases stop before evaluation and never establish a clean result.

The two disposable Mealie containers ran concurrently for 384.731 s wall time. With both added, [grading v1](../src/v2/domain/grading.ts) had all eight labels present and six evaluated cases. Two of two positives confirmed the named assertion, zero wrong-contract confirmations, two of two fixed counterparts evaluated cleanly. Among six labelled negatives, two abstained and two raised alerts. False confirmations were 0/4 **evaluated negatives** (95% Wilson interval 0–49%). One of eight was inconclusive, one inapplicable, none unsupported. The local-only scorecard omitted both Mealie rows and therefore had two missing labels. Three family concentration limits were exceeded on the combined set. This is a small related calibration set with [frozen labels](../harness/v2-ground-truth/labels/calibration-v1.json). See [protocol](v2/protocol.md) and [evaluation](v2/evaluation.md).
