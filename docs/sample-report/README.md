# Sample report: recorded scan of the buggy demo

A real OutOfOrder scan of the bundled **buggy** Paper & Grain demo shop (`http://127.0.0.1:5173/shop`), recorded on 2026-12-13 from the dashboard. It is **a recording, not a live evaluation**: opening it re-displays saved evidence and runs nothing.

## What it shows

| Finding | Class | Rule | Reproduced |
|---|---|---|---|
| Delivering search responses in order `[1, 0]` during rapid re-input left stale results on screen (`race-reorder`) | confirmed, unscored | `input-output-binding:demo-shop-search-results` | 3/3 |
| Injecting a timeout on the search request left the UI stuck on a loading indicator (`unhandled-failure`) | confirmed, High | `ui-recovery-on-http-failure` | 3/3 |

- 0 suspected, 0 unclassified findings.
- The report is marked **assisted**. The stale-search finding relies on a declared semantic binding for the demo shop. It was not discovered from page structure alone.
- The `race-reorder` finding supports the executable regression export. The `unhandled-failure` finding does not, because the exporter only knows the reviewed demo contracts. The dashboard says so on the finding page.
- Only the `/shop` page was explored. Checkout and orders were **not** part of this scan.

## Open it in the dashboard

1. Start the dashboard (`outoforder dashboard`, or the Docker command in the README).
2. On the Overview page, under **Open a report**, choose **Choose report files**.
3. Select **all seven files** in this folder together (3 JSON, 4 PNG). The importer accepts at most four JSON files and requires every PNG to be referenced by the report.

## For a hosted or static viewer

`manifest.json` lists exactly the files that belong to the bundle. A viewer can fetch each listed file, wrap it in a `File`, and pass the array to the dashboard's existing `openReport(files)` (`dashboard/src/features/report/report.ts`). No bridge or scanner is needed for this. Label such a page as a **recorded sample**.

`dashboard/test/sample-report.test.mjs` opens this bundle with the real importer and checks that it contains no local paths or e-mail addresses. Run it with the dashboard's usual Node flags:

```sh
cd dashboard
node --disable-warning=ExperimentalWarning --experimental-strip-types --test test/sample-report.test.mjs
```

To refresh the bundle, copy `detection-report.json`, `scope.json`, `explore.json` and only the screenshots referenced by the findings from a scan folder under `runs/`, update `manifest.json`, and re-run the test.
