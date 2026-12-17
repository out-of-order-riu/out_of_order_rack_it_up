# Release notes · v1.1.0

[v1.1.0](https://github.com/out-of-order-riu/out_of_order_rack_it_up/releases/tag/v1.1.0) shipped on 17 December 2026 as `outoforder@1.1.0` and `ghcr.io/out-of-order-riu/outoforder:1.1.0`. Both registries point `latest` to this release.
>
> **V2 readiness:** The V2 Playwright Preview and read-only MCP server are **engineering preview** features — not production-ready. Held-out external validation gates ([`docs/v2/evaluation.md`](v2/evaluation.md)) have not run.

## What changed since v1.0.0

- **V2 Playwright Preview (`outoforder test` / `outoforder runs`):** Project-scoped coordinator, SQLite job ledger (`node:sqlite`), immutable attempt evidence store, pure seven-stage adjudicator, and matched-delay sham control paired with the private `@outoforder/playwright` adapter.
- **Read-only MCP stdio server (`outoforder test mcp`):** Serves nine read-only, project-scoped tools (`project_doctor`, `workflow_list`, `workflow_validate`, `run_list`, `coverage_get`, `findings_list`, `finding_get`, `evidence_get`, `runs_compare`) over stdio using `@modelcontextprotocol/sdk`, with private Windows named-pipe / Unix-socket reads for live coordinators (`docs/v2/coordinator-reads.md`).
- **Isolated static showcase & dashboard V2 panel:** Standalone showcase (`npm --prefix dashboard run build:showcase`), opt-in `03 / V2 results` view (`OUTOFORDER_V2_MANIFEST`), accessible scenario navigation, and mobile (`375px`) layout fixes (`docs/images/mcp-375.png`).
- **Report-only CI consumer:** `scripts/report-policy.mjs` (`docs/report-ci.md`) validates trusted V2 projections in CI with deterministic exit codes (`0`–`4`).
- **Adaptive QA Planner improvements:** Clearer Adaption recovery/cancellation handling, deterministic local priorities without API keys, and strict schema/prose validation in `dashboard/server/adaption.mjs`.
- **Packaging & hygiene:** Bumped package metadata to `1.1.0`, added `docs/README.md` and `CHANGELOG.md`, consolidated `mcp_remaining.md` into `docs/v2/mcp-compatibility.md`, and removed superseded `docs/readme-opening.md` and unreferenced `6b16e6c942c78_rackitup-2026-ppt-template.pptx`.

## How to demonstrate the release

From the static overview (`dashboard/showcase-dist/`), choose **Try Stale Search**, then compare buggy and patched behavior. Open the [recorded finding](sample-report/), or choose **V2 → control-impatient** (that control also failed under matched delay, so ordering alone cannot explain it). See [BENCHMARK.md](BENCHMARK.md) for all calibration rows.

![Illustrative late reply](images/stale-search.png)

## Adaption

In the local workspace, open the Stale Search report and find **Adaptive QA Planner**. Inspect the local priorities, expand the synthetic example, or preview the outgoing summary. **Analyze Coverage** sends only the projected evidence and any separately selected context to Adaption. Keep keys server-side (`docs/distribution.md#operator-settings`). Stop waiting cancels the client wait but cannot recall transmitted data. Review the prerequisite, expected observation, and uncertainty before acting on a proposal. Groq explanation is separate.

![Offline planner with synthetic example](images/planner.png)

This screenshot shows the offline example. One live synthetic verification returned a `502` through the client, so no live provider output is claimed. The built-in example and local priorities require no provider; automated dashboard tests use mock responses.

## Release verification

The [distribution runbook](distribution.md) records the published integrity values. The release workflow verified the tested artifacts and published both registries from `6de48f3`.

- [ ] Unresolved provenance questions in [provenance-statement-draft.md](provenance-statement-draft.md) reviewed by the human team (separate from technical packaging).

## Delivery checks & scope boundaries

- **Static showcase:** Build to a fresh output directory (`npm --prefix dashboard run build:showcase`) and verify with `node --test dashboard/test/showcase.test.mjs dashboard/test/step04.test.mjs` after building both dashboards. Publish only the static directory if hosting, with no API proxy or listing.
- **MCP clients:** Authenticated Claude Code 2.1.346 called all nine tools on Windows in a pre-release test. Interactive cancellation in Claude Code and cancellation and fallback in Codex remain unverified. See the [client matrix](v2/mcp-compatibility.md) for builds and test scope.
- **Platform coverage:** [Release CI](https://github.com/out-of-order-riu/out_of_order_rack_it_up/actions/runs/50049685328) passed installed-package smoke tests on Windows, Linux and macOS with Node.js 24. The Linux amd64 Docker image also passed a public pull and dashboard startup check. Remote hosting requires separate validation.
