# OutOfOrder V2 MCP client compatibility

## 17 December 2026

Windows 11 NT `10.0.26300`, Node `24.14.0`, npm `11.9.0` and a locally built `outoforder@1.0.0` tarball. The tarball SHA-512 was `5d7117c84f6f4152309b2f353f48c10101c9106eca9ea82b4d8ba4979bb503915640e4c55c2c49f9b8cdc954b0a425a853b85a2d7513cb630eb30d2e323edef4`. The check installs only production dependencies in a temporary project with spaces in its path. Client checks use the same Node executable, installed CLI entry point, absolute manifest and disposable `OUTOFORDER_HOME` within each run. The fixture contains a confirmed run, a matching fix-verification run and a leased live job.

| Client | Version | Negotiated protocol | Observed result |
| --- | --- | --- | --- |
| Independent JSON-RPC harness | 1.0.0 | `2025-11-25`, `2024-11-05` | Passed discovery and all nine calls with matching JSON text and structured content on the newer protocol and text fallback on the older one. Verified the comparison, denied input and start, pending read cancellation with the live lease intact, reconnect and clean EOF. |
| Codex app-server | 0.178.0 and 0.178.0-alpha.5 | Unreported by app-server | Both versions discovered all nine tools, completed the project, history, coverage, evidence and comparison reads, denied `run_start` and reconnected. The final stable Codex-only rerun exited 0 with both connections closing cleanly. Earlier runs with both versions sometimes exceeded the 30-second EOF deadline. Codex cancellation and fallback remain unverified. |
| Claude Code | 2.1.349 | Unreported by `mcp list` | Connected twice using a temporary profile. The profile reported signed out, so in-session tool calls and cancellation remain unverified. |
| Google Antigravity CLI | 1.5.32 | Unreported by headless CLI or ACP | Discovered all nine tools, completed project, history, coverage, evidence and comparison reads in two separate headless processes, and reported the missing-job denial. ACP cancelled a pending live read and read the same job again with its lease intact. The desktop App 2.1.4.0 remains untested. |

The client matrix covers Windows on the versions above. Linux and macOS G6 client combinations remain untested. **G6 remains blocked** on consistent Codex shutdown and cancellation evidence, authenticated Claude Code workflow verification, and G5. The G5 package smoke passed locally on Windows and Debian Linux. **G5 remains blocked** on hosted results for Windows, macOS and Linux, including native macOS packaging and lifecycle evidence. [Distribution runbook](../distribution.md)

## Rerun the packaged check

Install the root, dashboard and demo dependencies from their lockfiles and use Node 24. Run from the repository root.

```sh
npm run test:mcp:clients
npm run test:mcp:clients -- --codex "/absolute/path/to/codex" --claude "/absolute/path/to/claude" --agy "/absolute/path/to/agy"
```

Pass any subset of the client flags. Pass `--tarball "/absolute/path/to/outoforder-1.0.0.tgz"` to reuse an existing local archive. The harness prints the tarball SHA-512, uses temporary client settings and removes the fixture when it exits. The independent harness and Codex app-server calls run without a model turn. Claude Code's `mcp list` checks server connectivity. On Windows, the Antigravity flag uses the local CLI's available credentials and runs headless and ACP model turns against synthetic data in a temporary profile. See the [distribution runbook](../distribution.md) for the separate `npm run test:package` check with Chromium.

For a full client run, record the advertised nine tools, call `project_doctor`, and use `run_list` to get the job IDs. Read the confirmed job with `coverage_get` and `finding_get`, then use one of the finding's attempt IDs with `evidence_get`. Compare the confirmed and fixed jobs using `runs_compare` and expect `absent` for the matched finding. Verify that `run_start` is denied. Cancel a pending live read using the client's cancellation control, read the live job again, and then close and reopen the client. Record which protocol and result formats are observable in that client.

## Launch configuration

Use the absolute paths to Node 24, `node_modules/outoforder/dist/engine/cli.js` in the installed package, and the operator-selected manifest. Each argument is a separate array item, including when it contains spaces. Set `OUTOFORDER_HOME` to the store you intend the client to read. The examples use a disposable store.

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
