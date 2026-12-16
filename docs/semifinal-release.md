# Release notes · v1.1.0 (unreleased candidate)

> **Release status:** Prepared for review, **not yet published** to npm or GHCR. The currently published registry version remains [`v1.0.0`](https://github.com/out-of-order-riu/out_of_order_rack_it_up/releases/tag/v1.0.0). Final publication waits for application QA completion and explicit maintainer release approval.
>
> **V2 readiness:** The V2 Playwright Preview and read-only MCP server are **engineering preview** features — not production-ready. Held-out external validation gates ([`docs/v2/evaluation.md`](v2/evaluation.md)) have not run.

## What changed since v1.0.0

- **V2 Playwright Preview (`outoforder test` / `outoforder runs`):** Project-scoped coordinator, SQLite job ledger (`node:sqlite`), immutable attempt evidence store, pure seven-stage adjudicator, and matched-delay sham control paired with the private `@outoforder/playwright` adapter.
- **Read-only MCP stdio server (`outoforder test mcp`):** Serves nine read-only, project-scoped tools (`project_doctor`, `workflow_list`, `workflow_validate`, `run_list`, `coverage_get`, `findings_list`, `finding_get`, `evidence_get`, `runs_compare`) over stdio using `@modelcontextprotocol/sdk`, with private Windows named-pipe / Unix-socket reads for live coordinators (`docs/v2/coordinator-reads.md`).
- **Isolated static showcase & dashboard V2 panel:** Standalone showcase (`npm --prefix dashboard run build:showcase`), opt-in `03 / V2 results` view (`OUTOFORDER_V2_MANIFEST`), accessible scenario navigation, and mobile (`375px`) layout fixes (`docs/images/mcp-375.png`).
- **Report-only CI consumer:** `scripts/report-policy.mjs` (`docs/report-ci.md`) validates trusted V2 projections in CI with deterministic exit codes (`0`–`4`).
- **Adaptive QA Planner improvements:** Clearer Adaption recovery/cancellation handling, deterministic local priorities without API keys, and strict schema/prose validation in `dashboard/server/adaption.mjs`.
- **Packaging & hygiene:** Bumped package metadata to `1.1.0`, added `docs/README.md` and `CHANGELOG.md`, consolidated `mcp_remaining.md` into `docs/v2/mcp-compatibility.md`, and removed superseded `docs/readme-opening.md` and unreferenced `6b16e6c942c78_rackitup-2026-ppt-template.pptx`.

## How to demonstrate the candidate

From the static overview (`dashboard/showcase-dist/`), choose **Try Stale Search**, then compare buggy and patched behavior. Open the [recorded finding](sample-report/), or choose **V2 → control-impatient** (that control also failed under matched delay, so ordering alone cannot explain it). See [BENCHMARK.md](BENCHMARK.md) for all calibration rows.

![Illustrative late reply](images/stale-search.png)

## Adaption

In the local workspace, open the Stale Search report and find **Adaptive QA Planner**. Inspect the local priorities, expand the synthetic example, or preview the outgoing summary. **Analyze Coverage** sends only the projected evidence and any separately selected context to Adaption. Keep keys server-side (`docs/distribution.md#operator-settings`). Stop waiting cancels the client wait but cannot recall transmitted data. Review the prerequisite, expected observation, and uncertainty before acting on a proposal. Groq explanation is separate.

![Offline planner with synthetic example](images/planner.png)

This screenshot shows the offline example. One live synthetic verification returned a `502` through the client, so no live provider output is claimed. The built-in example and local priorities require no provider; automated dashboard tests use mock responses.

## Release artifact & integrity checklist (before tagging `v1.1.0`)

Use the existing protected [release workflow](../.github/workflows/release.yml); do not invent a separate publication pipeline.

- [ ] Application QA fixes and Claude Code MCP compatibility verification merged to `main`.
- [ ] `package.json` (`1.1.0`) and `package-lock.json` (`packages[""].version === "1.1.0"`) verified on `main`.
- [ ] Hosted **Functional checks** (`windows-latest`, `macos-latest`, `ubuntu-latest` packaged smoke + `local-fixtures`) green on the release commit of `main`.
- [ ] Unresolved provenance questions in [provenance-statement-draft.md](provenance-statement-draft.md) reviewed by the human team (separate from technical packaging).
- [ ] After tagging `v1.1.0` on `main`, verify `SHA256SUMS`, npm tarball integrity (`sha512`), npm `latest` dist-tag (`outoforder@1.1.0`), GHCR `1.1.0` / `latest` / `sha-<commit>` digests, and GitHub Release `v1.1.0` (while preserving `v1.0.0` intact).

## Delivery checks & scope boundaries

- **Static showcase:** Build to a fresh output directory (`npm --prefix dashboard run build:showcase`) and verify with `node --test dashboard/test/showcase.test.mjs dashboard/test/step04.test.mjs` after building both dashboards. Publish only the static directory if hosting, with no API proxy or listing.
- **Packaged install & MCP:** Verify `npm run test:package` and `npm run test:mcp:clients`. On `402b285` / `a88dcbea`, the combined Windows `1.0.0` tarball passed the independent harness (`2025-11-25` and `2024-11-05`) and two Codex `0.178.0-alpha.5` sessions; Antigravity CLI passed on an earlier branch (`1.5.32`), while authenticated Claude Code in-session calls and native macOS smoke remain pending ([`docs/v2/mcp-compatibility.md`](v2/mcp-compatibility.md)).
- **Platform coverage:** Local tests cover Windows development environments and Linux `amd64` containers. Native Linux npm, macOS, remote hosting, and additional MCP clients require separate verification. Report-only CI checks saved projections only and cannot certify the underlying application.
