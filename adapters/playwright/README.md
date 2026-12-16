# @outoforder/playwright

The OutOfOrder V2 fixture for Playwright Test. Inside one of your own tests, it holds the replies to two declared reads. It then delivers them in the order the OutOfOrder coordinator asks for: native, forward, reverse or sham. It also logs what happened, so the coordinator can tell a real ordering bug from a broken experiment.

It supports `@playwright/test` 1.65.2 with Chromium, and loopback targets only.

## Use it in a test

```ts
import { test, expect } from '@outoforder/playwright';

test.use({ baseURL: process.env.OUTOFORDER_ORIGIN ?? 'http://127.0.0.1:3000' });

test('search shows the latest results', async ({ page, ooo }) => {
  await page.goto('/');
  await page.getByLabel('Search').fill('apple');
  await ooo.pending('search-apple');          // the earlier read has left the page
  await page.getByLabel('Search').fill('banana');
  await ooo.pending('search-banana');         // the later read overlaps it
  await expect(page.getByText('Banana Bread')).toBeVisible();
  await ooo.rendered();                       // in reverse order, the earlier reply is released only now
  await ooo.settled();                        // both replies reached the page
  await page.waitForTimeout(300);             // give a late reply time to render
  await test.step('ooo:assert:results-show-latest', async () => {
    await expect(page.locator('#results li')).toHaveText(['Banana Bread']);
  });
});
```

How it works:
- **Without OutOfOrder:** a plain `npx playwright test` run, with no `OUTOFORDER_*` variables, only observes. Nothing is routed or logged, so the test behaves as usual.
- **Named assertions:** wrap the checks that define correct behaviour in `test.step('ooo:assert:<id>', …)`. A failure anywhere else is never reported as a finding.
- **Which test is meant:** under the coordinator, the manifest's copy of the case is used. It is part of the approved plan digest. `test.use({ oooCase })` is only a fallback for runs without the coordinator.

## The manifest (`outoforder.v2.json`)

Each case names one test and two reads:
- the test's file and exact title;
- the two reads (GET or HEAD), and which of them is issued earlier;
- the named assertions and an optional render signal;
- fixture commands, as argument arrays with no shell, run from the manifest's folder. `node` means the Node that runs OutOfOrder. `ready` may print the fixture revision as its last line.

Two examples ship with this package:
- `outoforder.v2.json`: a local buggy/fixed search page, with no Docker.
- `mealie-331.v2.json` and `mealie-332.v2.json`: the Mealie 3.31.0 / 3.32.0 pair, run with Docker through `fixtures/mealie.mjs`.

## Run it

```bash
outoforder test validate                     # schema and envelope; runs nothing
outoforder test doctor                       # Node 24, runner version, Chromium, exact test selection, approval
outoforder test plan                         # what would run, and the plan digest
outoforder test approve --case search-buggy  # interactive: you type the case id. Agents cannot approve
outoforder test run                          # every case; --case <id>, --verify-fix, --request-key <k>
outoforder test status [jobId]
outoforder test cancel <jobId>               # the running coordinator stops within about a second
outoforder test reset --case <id>            # re-run the fixture commands and release a quarantined fixture
outoforder test mcp                          # read-only results for an MCP client, over stdio
```

Data is kept outside the repository, in `~/.outoforder/v2`. Set `OUTOFORDER_HOME` to use another folder. The ledger, evidence and approvals live there.

## Connect an MCP client (read-only)

The server exposes 8 read-only tools: workflow_list, workflow_validate, run_list, coverage_get, findings_list, finding_get, evidence_get and runs_compare. None of them can start, cancel or approve a run. Use the installed `outoforder` binary. Do not use `npx`: it would fetch whatever package has that name from the registry if OutOfOrder is not installed.

```bash
# Claude Code
claude mcp add outoforder -- outoforder test mcp --manifest /absolute/path/outoforder.v2.json
```

```toml
# Codex (~/.codex/config.toml)
[mcp_servers.outoforder]
command = "outoforder"
args = ["test", "mcp", "--manifest", "/absolute/path/outoforder.v2.json"]
```

## Build and pack

`npm run build` bundles `index.ts`, together with OutOfOrder's shared contracts, into `dist/index.js`. The package therefore has no imports outside itself. `npm pack` builds first. The package is marked `private` until the team decides to publish it.
