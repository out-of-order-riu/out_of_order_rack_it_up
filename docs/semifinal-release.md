# Semifinal release notes · unreleased

This candidate adds the packaged V2 read module, isolated static showcase, accessible scenario navigation, mobile layout fixes, recorded calibration, optional report policy and clearer Adaption recovery. The detector, adjudication rules and demo selectors are unchanged. The candidate integrates PR #12 at a88dcbea. Nine read-only tools share project-bound V2 evidence with the CLI and dashboard. The coordinator can service live reads and clients can reconnect. See [client evidence](v2/mcp-compatibility.md) and the [mobile setup panel](images/mcp-375.png).

## How to demonstrate it

From the static overview, choose **Try Stale Search**, then try buggy and patched behavior. Open the [recorded finding](sample-report/), or choose V2 → control-impatient. That case also failed with matched delay. It cannot isolate ordering as the cause. The [benchmark](BENCHMARK.md) explains which controls reached evaluation.

![Illustrative late reply](images/stale-search.png)

## Adaption

In the local workspace open the Stale Search report and find Adaptive QA Planner. Inspect the local priorities. Expand the example or preview the outgoing summary. **Analyze Coverage** sends only the projected evidence and any separately selected context to Adaption. Keep keys server-side. See [operator settings](distribution.md#operator-settings). Stop waiting cancels the client wait but cannot recall transmitted data. Review the prerequisite, expected observation and uncertainty before using a proposal. Groq explanation is separate.

![Offline planner with synthetic example](images/planner.png)

This screenshot shows the offline example. One live synthetic verification returned a 502 through the client. No provider output is claimed. The built-in example and local priorities require no provider. Mock responses exercise accepted and rejected plans.

## Delivery checks

- Use a fresh output directory for the static build. Verify with `node --test dashboard/test/showcase.test.mjs dashboard/test/step04.test.mjs` after building both dashboards. Confirm no local execution controls or network calls other than static files. Only the search illustration supports both variants.
- After approval, publish only the validated static directory on the approved static origin, with no API proxy or listing. Check desktop, mobile, hard reload, one-click demo and recorded V1/V2 navigation in a clean session. Record deployed commit and asset hashes. Restore the previous reviewed static files if checks fail.
- Keep npm and GHCR separate from static hosting. Use the [distribution release process](distribution.md). The existing package version is already published. A new approved version, reviewed main ancestry and separate publication authorization are required. Rebuild and retest any changed revision.
- Verify the production install with `npm run test:package` and the independent MCP client with `npm run test:mcp:clients`. The combined Windows tarball passed both independent protocol versions and two Codex 0.178.0-alpha.5 app-server sessions. Claude Code and Antigravity results refer to earlier branch checks.
- Local tests cover a Windows development environment and Linux amd64 containers. Native Linux npm, macOS, remote hosting and additional MCP clients need their own verification. CI checks the reviewed report only. It cannot certify the underlying application.
