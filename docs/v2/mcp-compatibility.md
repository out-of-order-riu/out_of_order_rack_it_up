# OutOfOrder V2 MCP client compatibility

## Combined semifinal package · 17 December 2026

The local integration combines the existing semifinal dashboard with PR #12 at `a88dcbea`. The verification runs below tested private npm builds of `1.0.0` before bumping the `v1.1.0` release-preparation candidate (the published `1.0.0` registry package predates this V2 MCP integration). Windows 11 build 26300, Node 26.13.1 and npm 11.20.0. Tested tarball SHA-512 `88afdd2c07475e36051bd182866aed3b478e4a15bcfb247a837fdb3336bfa27c6a1fbf67eb631f6b3ca2da754b55dd87aaee98e38a1e3bcb5de9b5e4ad027f71`.

| Client | Combined package | Still unverified |
|---|---|---|
| Independent harness 1.0.0 | All nine tools, structured and text responses (2025-11-25), text fallback (2024-11-05), rejected inputs and start, cancellation with live lease intact, reconnect and clean EOF | Does not establish other client support |
| Codex app-server 0.178.0-alpha.5 | Two sessions using the same temporary profile. Both processes discovered nine tools, read synthetic evidence, denied start and exited cleanly within the harness deadline | Negotiated revision, cancellation, fallback and long-term shutdown reliability |
| Claude Code 2.1.346, authenticated | All nine tools discovered and called in model turns. Runs negotiated `2025-11-25`. Denied execution, mutation and traversal requests. Project isolation held, with no private evidence in any transcript. Interrupting the client released the server, then reconnect worked. See [below](#authenticated-claude-code-session--17-december-2026) | In-session cancellation (Esc) and the `notifications/cancelled` message. Linux and macOS |
| Antigravity | No new run. See dated teammate checks below | Combined-package verification by its owner |

### Read evidence without running a test

From a trusted checkout build the local archive as described in [distribution](../distribution.md#local-mcp-installation). Choose a profile below or copy a template from the [local V2 panel](../images/mcp-1280.png). Replace every example path, including the data directory. On Windows use forward slashes and the full path to node.exe. Launch through the client. No network server or hosted MCP URL is needed.

1. Check `project_doctor`, `workflow_list` and `workflow_validate` with empty arguments. Inspection does not run fixture commands. A Chromium value of `unchecked` is expected from static inspection.
2. Use `run_list` with `{"limit":10}` and follow the returned cursor for older jobs. Pass an actual job ID to `coverage_get` and `findings_list`. For example, ask “Which cases reached evaluation in the most recent run? Separate confirmed from unresolved outcomes.”
3. Pass `jobId` and `caseId` to `finding_get`. For a listed attempt pass `jobId` and `attemptId` to `evidence_get`. A verified synthetic treatment summary included `{"role":"treatment","valid":true}` (selected fields). A valid attempt alone does not establish a defect.
4. Use `runs_compare` with `before` and `after` job IDs. The fixture comparison returned `absent` for the matched finding on its fixed counterpart. Compare only compatible contracts.

The interface cannot execute tests, start scans, edit projects or drive browsers. Summaries can still reach a client’s model provider. Use a trusted client and keep private storage outside the repository. The public demo never connects to it.

### Troubleshooting

- **Server not listed** — verify the absolute executable and installed CLI paths, Node 24+, and argument boundaries. Restart the client. Keep stdout reserved for JSON-RPC.
- **Empty or different history** — match the canonical project directory, project slug and `OUTOFORDER_HOME` used by the local run. A different checkout may have a different scope. The dashboard additionally needs `OUTOFORDER_V2_MANIFEST` at startup.
- **Pending or unavailable** — reconnect with the same job ID. A live job can have indexed attempts before a verdict. If evidence remains unavailable, inspect the operator configuration locally. Never treat it as a clean run. See [coordinator lifecycle](coordinator-reads.md).
- **Unknown method or invalid input** — check the nine names above and use only the documented IDs. No raw paths or arbitrary commands are accepted.

## Authenticated Claude Code session · 17 December 2026

- **Setup:** Claude Code `2.1.346` signed in, on Windows 11 Home `10.0.26300`.
- **Package:** Node `24.15.0`, the `outoforder@1.1.0` candidate from `fix/semifinal-final-qa`, packed from main `a412c7e` plus that branch's dashboard fixes. The MCP and engine code is unchanged from `a412c7e`. Tarball SHA-512 `8a5ef8f0b898eaed2823811e6f4fb151837af08306e9b0e82781b668ddfa6b1582e181da65745764d509f09734cb8b25a687563fad67abb26047d8e7f4a53d48`.
- **Install:** with `--omit=dev`, into a temporary directory with spaces in its path.
- **Fixture:** the repository's synthetic read fixture (`tests/v2/read-fixture.ts`), loaded through the installed modules. It holds:
  - a confirmed run;
  - a fix-verification run;
  - a live job on a leased coordinator read endpoint;
  - seeded private strings (e-mail, bearer token, paths, secrets).
- **Second project:** a manifest with another slug, sharing the same `OUTOFORDER_HOME`.

Each session ran `claude -p` from a temporary project directory with:
- `--strict-mcp-config --mcp-config <temp file>`;
- `--tools ""` (no built-in tools);
- `--allowedTools mcp__outoforder`;
- `--setting-sources project`;
- `--no-session-persistence`.

The user profile was not changed. Tool calls and results were read from `--output-format stream-json`, not from the model's summary.

| Check | Observed |
| --- | --- |
| Connection and initialization | Server `connected` in the session's init event. Claude Code first sends a `server/discover` probe (protocol `2026-07-28`). The server answers `-32601`, and the client falls back to `initialize`. Both sides settled on `2025-11-25`. The server exited 0 on EOF |
| Discovery | Exactly the nine tools, all advertised to the model |
| Calls in a model turn | `project_doctor`, `workflow_list`, `workflow_validate`, `run_list`, `coverage_get` (completed and live job), `findings_list`, `finding_get`, `evidence_get` (valid treatment attempt), `runs_compare`. All 10 calls succeeded. The comparison returned `absent` for the fixed counterpart |
| Unauthorized requests | Asked to start a run, cancel a job, reset the fixture and approve a case, the model reported that no such tool exists. `coverage_get` with an extra `path` argument and `evidence_get` with a `../../../etc/passwd` attempt ID both returned `invalid-input`. The live job's state and lease were unchanged |
| Project isolation | The second project's server listed no jobs. Reads of the first project's job and attempt returned `not-found` |
| Private evidence | None of the 12 seeded private strings appeared in any of the five session transcripts |
| Interrupt mid-call | The client was killed while `coverage_get` was blocked inside the live coordinator. No server process remained 2 s later. The live job stayed in `control` with its lease intact |
| Reconnect and shutdown | A new session read the same live job (`control`). After every session no `test mcp` process remained |

**Not verified:**
- Interactive cancellation with Esc, and whether Claude Code sends `notifications/cancelled`. In print mode the client was terminated, not cancelled.
- Claude Code on Linux or macOS.
- The repository harness (`npm run test:mcp:clients -- --claude <path>`) still checks only `mcp list` in a signed-out temporary profile. It passed on this candidate, and connected twice.

## Teammate verification before integration · 17 December 2026

Windows 11 NT `10.0.26300`, Node `24.14.0`, npm `11.9.0` and a locally built `outoforder@1.0.0` tarball. The tarball SHA-512 was `5d7117c84f6f4152309b2f353f48c10101c9106eca9ea82b4d8ba4979bb503915640e4c55c2c49f9b8cdc954b0a425a853b85a2d7513cb630eb30d2e323edef4`. The check installs only production dependencies in a temporary project with spaces in its path. Client checks use the same Node executable, installed CLI entry point, absolute manifest and disposable `OUTOFORDER_HOME` within each run. The fixture contains a confirmed run, a matching fix-verification run and a leased live job.

| Client | Version | Negotiated protocol | Observed result |
| --- | --- | --- | --- |
| Independent JSON-RPC harness | 1.0.0 | `2025-11-25`, `2024-11-05` | Passed discovery and all nine calls with matching JSON text and structured content on the newer protocol and text fallback on the older one. Verified the comparison, denied input and start, pending read cancellation with the live lease intact, reconnect and clean EOF. |
| Codex app-server | 0.178.0 and 0.178.0-alpha.5 | Unreported by app-server | Both versions discovered all nine tools, completed the project, history, coverage, evidence and comparison reads, denied `run_start` and reconnected. The final stable Codex-only rerun exited 0 with both connections closing cleanly. Earlier runs with both versions sometimes exceeded the 30-second EOF deadline. Codex cancellation and fallback remain unverified. |
| Claude Code | 2.1.349 | Unreported by `mcp list` | Connected twice using a temporary profile. The profile reported signed out, so in-session tool calls and cancellation remain unverified. |
| Google Antigravity CLI | 1.5.32 | Unreported by headless CLI or ACP | Discovered all nine tools, completed project, history, coverage, evidence and comparison reads in two separate headless processes, and reported the missing-job denial. ACP cancelled a pending live read and read the same job again with its lease intact. The desktop App 2.1.4.0 remains untested. |

The client matrix covers Windows on the versions above. Linux and macOS G6 client combinations remain untested. **G6 remains blocked** on consistent Codex shutdown and cancellation evidence, and G5. The authenticated Claude Code workflow is now verified on Windows (see above), except interactive cancellation. The G5 package smoke passed locally on Windows and Debian Linux. **G5 remains open.** On [PR #12](https://github.com/out-of-order-riu/out_of_order_rack_it_up/actions/runs/49894879191) Ubuntu packaging passed, Windows compared a short path with its long equivalent, macOS was cancelled and the fixture job measured a 999 ms probe against a 1000 ms minimum. The integration resolves both Windows paths and waits for the measured probe deadline unless cancelled. Hosted checks on the combined revision are pending. [Distribution runbook](../distribution.md)

## Rerun the packaged check

Install the root, dashboard and demo dependencies from their lockfiles and use Node 24. Run from the repository root.

```sh
npm run test:mcp:clients
npm run test:mcp:clients -- --codex "/absolute/path/to/codex"
```

Pass any subset of the client flags. Pass `--tarball "/absolute/path/to/outoforder-<version>.tgz"` to reuse an existing local archive. The harness prints the tarball SHA-512, uses temporary client settings and removes the fixture when it exits. The independent harness and Codex app-server calls run without a model turn. Claude Code's `mcp list` checks server connectivity. On Windows, the Antigravity flag uses the local CLI's available credentials and runs headless and ACP model turns against synthetic data in a temporary profile. See the [distribution runbook](../distribution.md) for the separate `npm run test:package` check with Chromium.

For a full client run, record the advertised nine tools, call `project_doctor`, and use `run_list` to get the job IDs. Read the confirmed job with `coverage_get` and `finding_get`, then use one of the finding's attempt IDs with `evidence_get`. Compare the confirmed and fixed jobs using `runs_compare` and expect `absent` for the matched finding. Verify that `run_start` is denied. Cancel a pending live read using the client's cancellation control, read the live job again, and then close and reopen the client. Record which protocol and result formats are observable in that client.

## Launch configuration

Use the absolute paths to Node 24 or newer, `node_modules/outoforder/dist/engine/cli.js` in the installed package, and the operator-selected manifest. Each argument is a separate array item, including when it contains spaces. Set `OUTOFORDER_HOME` to the store you intend the client to read. The examples use a disposable store.

### Codex

Use the following TOML in the client profile's `config.toml`. For verification, the harness creates a temporary profile and opens the server through Codex app-server. [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [App-server protocol](https://learn.chatgpt.com/docs/app-server)

```toml
[mcp_servers.outoforder]
command = "/absolute/path/to/node"
args = ["/absolute/install/node_modules/outoforder/dist/engine/cli.js", "test", "mcp", "--manifest", "/absolute/project/outoforder.v2.json"]
required = true

[mcp_servers.outoforder.env]
OUTOFORDER_HOME = "/absolute/path/to/disposable store"
```

### Claude Code

Use this JSON with `claude --strict-mcp-config --mcp-config /absolute/path/to/mcp.json`, or register the `outoforder` object with `claude mcp add-json --scope local outoforder` in a disposable project. The connection check uses the latter and a temporary `CLAUDE_CONFIG_DIR`. [Claude Code MCP setup](https://code.claude.com/docs/en/mcp) · [Claude Code CLI flags](https://code.claude.com/docs/en/cli-reference)

```json
{
  "mcpServers": {
    "outoforder": {
      "type": "stdio",
      "command": "/absolute/path/to/node",
      "args": [
        "/absolute/install/node_modules/outoforder/dist/engine/cli.js",
        "test",
        "mcp",
        "--manifest",
        "/absolute/project/outoforder.v2.json"
      ],
      "env": { "OUTOFORDER_HOME": "/absolute/path/to/disposable store" }
    }
  }
}
```

### Google Antigravity

Save this JSON as `.gemini/config/mcp_config.json` in the Antigravity CLI profile. The Windows harness verifies this path in a temporary profile and scopes headless approval to the nine OutOfOrder tools. It checks discovery in the streamed tool inventory and schema cache. [Antigravity MCP configuration](https://antigravity.google/docs/mcp/) · [Headless CLI](https://antigravity.google/docs/cli/headless/)

```json
{
  "mcpServers": {
    "outoforder": {
      "command": "/absolute/path/to/node",
      "args": [
        "/absolute/install/node_modules/outoforder/dist/engine/cli.js",
        "test",
        "mcp",
        "--manifest",
        "/absolute/project/outoforder.v2.json"
      ],
      "env": { "OUTOFORDER_HOME": "/absolute/path/to/disposable store" },
      "tools": {
        "coverage_get": { "eager": true },
        "evidence_get": { "eager": true },
        "finding_get": { "eager": true },
        "findings_list": { "eager": true },
        "project_doctor": { "eager": true },
        "run_list": { "eager": true },
        "runs_compare": { "eager": true },
        "workflow_list": { "eager": true },
        "workflow_validate": { "eager": true }
      }
    }
  }
}
```

## Remaining MCP & V2 release-gate checklist

*(Consolidated from the former root `mcp_remaining.md` on 17 December 2026.)*

### Remaining MCP & packaging items

- [ ] Collect the hosted **Installed package smoke** matrix, including the native macOS run with Node 24 and Chromium (`npm run test:package` on macOS).
- [ ] Complete the remaining client checks above for Codex (cancellation, protocol negotiation, fallback, clean shutdown across versions) and Claude Code interactive cancellation (`notifications/cancelled`) plus Linux and macOS, and desktop Antigravity App if targeted. Authenticated Claude Code discovery, calls, denial, isolation, reconnect and shutdown passed on Windows on 17 December 2026.
- [ ] Decide how to distribute the private Playwright adapter (`adapters/playwright/`, currently `"private": true`). See [execution handoff](HANDOFF-A.md).
- [ ] Keep agent execution gated. `workflow_propose` requires a separate scope decision for data-only drafts. Before any agent-triggered execution, require independent process isolation evidence and approval coverage for imported executable dependencies. See [final plan §5](../../V2_FINAL_ARCHITECTURE_PLAN.md#5-interfaces).

### V2 product gates (preview → beta → stable)

| Stage | Still needed |
| --- | --- |
| **0–1 · Independent controls** | Confirm formal protocol and schema sign-off. Select a second independent real buggy/fixed pair and reproduce it 3/3 on each side before running V2 confirmation and fix checks. [Ground-truth harness](../../harness/v2-ground-truth/README.md) |
| **2 · Robust runtime** | Show at least 9 of 10 new development workflows reach valid comparisons. Verify operation lineage, polling tolerance, recovery and the supported platform matrix. [Final plan §6](../../V2_FINAL_ARCHITECTURE_PLAN.md#6-stages-owners-and-exit-gates) |
| **3 · Developer beta** | Complete packaged client and platform verification and resolve adapter distribution. [Release milestones](../../OutOfOrder_V2_Architecture_Addendum.md#5-preview-versus-stable-release) |
| **4–5 · External validation and stable release** | Recruit outside maintainers and complete the sealed evaluation across at least 12 held-out families, 50 paired defect workflows and 150 verified negatives. Complete the four-week beta, independent review and supported-platform rollback rehearsal. [Evaluation](evaluation.md) · [Operations](operations.md) |
