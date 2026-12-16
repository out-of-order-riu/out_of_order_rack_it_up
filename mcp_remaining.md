# OutOfOrder V2 MCP status and remaining work

**17 December 2026.** The read-only MCP server exposes all nine planned tools. The team reported G0–G4 complete on PR #12 (a88dcbea), covering baseline, project binding, SDK transport, evidence parity and coordinator attachment. The [client compatibility matrix](docs/v2/mcp-compatibility.md) records verified clients, launch examples and rerun commands.

| Area | Current implementation and evidence |
| --- | --- |
| Static project inspection | `project_doctor` reports manifest, plan and approval state without executing the selected project. The canonical project root and slug scope history and grants. [Project inspection](src/v2/mcp/project.ts) |
| MCP protocol | The official SDK serves the nine read-only tools over stdio. The generic packaged harness verified structured results with `2025-11-25` and text fallback with `2024-11-05`. It also checked cancellation, a second connection, denied calls and clean EOF. [Server](src/v2/mcp/server.ts) · [Packaged harness](scripts/packaged-mcp-clients.mjs) |
| CLI, dashboard and MCP parity | Shared projections serve stored results. A leased coordinator advertises a private live read endpoint using a current-user Windows pipe or Unix socket. Local tests cover interruption and recovery. [Coordinator reads](docs/v2/coordinator-reads.md) |
| G5 packaging | The install-and-run smoke passed on Windows and Debian Linux. On [PR #12](https://github.com/out-of-order-riu/out_of_order_rack_it_up/actions/runs/49894879191) Ubuntu packaging passed, Windows compared a short path with its long equivalent, macOS was cancelled and the fixture job measured a 999 ms probe against a 1000 ms minimum. The integration resolves both Windows paths and waits for the measured probe deadline unless cancelled. Hosted checks on the combined revision are pending. [Functional workflow](.github/workflows/functional.yml) · [Distribution](docs/distribution.md) |
| G6 client compatibility | On Windows the independent harness and Antigravity CLI workflows passed, Codex completed reads and reconnect, and Claude Code passed two connection checks. The client matrix records the outstanding lifecycle and workflow checks. Final G6 sign-off requires G5. [Client compatibility](docs/v2/mcp-compatibility.md) |

## Remaining MCP work

- [ ] Collect the hosted **Installed package smoke** matrix, including the native macOS run with Node 24 and Chromium. Run `npm run test:package` on a Mac to collect native evidence while the hosted workflow is pending.
- [ ] Complete the remaining client checks in the [compatibility matrix](docs/v2/mcp-compatibility.md). Record the exact executable and client versions, initialization and tool results, query cancellation, reconnect, shutdown and protocol or fallback evidence where exposed.
- [ ] Decide how to distribute the private Playwright adapter. [Execution handoff](docs/v2/HANDOFF-A.md)
- [ ] Keep agent execution gated. `workflow_propose` requires a separate scope decision for data-only drafts. Before any agent-triggered execution, require independent process isolation evidence and approval coverage for imported executable dependencies. [Final plan §5](V2_FINAL_ARCHITECTURE_PLAN.md#5-interfaces)

## V2 product gates

| Stage | Still needed |
| --- | --- |
| **0–1 · Independent controls** | Confirm formal protocol and schema sign-off. Select a second independent real buggy/fixed pair and reproduce it 3/3 on each side before running V2 confirmation and fix checks. [Ground-truth harness](harness/v2-ground-truth/README.md) |
| **2 · Robust runtime** | Show at least 9 of 10 new development workflows reach valid comparisons. Verify operation lineage, polling tolerance, recovery and the supported platform matrix. [Final plan §6](V2_FINAL_ARCHITECTURE_PLAN.md#6-stages-owners-and-exit-gates) |
| **3 · Developer beta** | Complete packaged client and platform verification and resolve adapter distribution. [Release milestones](OutOfOrder_V2_Architecture_Addendum.md#5-preview-versus-stable-release) |
| **4–5 · External validation and stable release** | Recruit outside maintainers and complete the sealed evaluation across at least 12 held-out families, 50 paired defect workflows and 150 verified negatives. Complete the four-week beta, independent review and supported-platform rollback rehearsal. [Evaluation](docs/v2/evaluation.md) · [Operations](docs/v2/operations.md) |
