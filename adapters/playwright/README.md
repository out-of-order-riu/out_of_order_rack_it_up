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

The nine read-only tools are `project_doctor`, `workflow_list`, `workflow_validate`, `run_list`, `coverage_get`, `findings_list`, `finding_get`, `evidence_get` and `runs_compare`. Use the installed `outoforder` binary.

`project_doctor` takes `{}` and reports static readiness, supported schedules, plan digests and local approval status. It checks Playwright package metadata inside the selected project root. Chromium, test selection and live fixture readiness are reported as `unchecked`. Use the interactive terminal commands for live checks and approvals.

MCP and the V2 dashboard load their operator-selected manifest at startup. Restart the corresponding process to load a changed manifest. History and approvals are scoped to the canonical project directory and manifest project slug. Legacy jobs can be inspected with `outoforder test status <jobId>` in the terminal. Renew approvals created before root scoping with `outoforder test approve`.

The terminal, MCP and the dashboard use the same read tools for stored history and can reattach to an active job by ID. [Local coordinator reads](../../docs/v2/coordinator-reads.md)

```text
outoforder runs list --manifest outoforder.v2.json --limit 20
outoforder runs show <jobId> --manifest outoforder.v2.json
outoforder runs show <jobId> --case <caseId>
outoforder runs show <jobId> --attempt <attemptId>
outoforder runs show <jobId> --findings
outoforder runs compare <beforeJobId> <afterJobId>
```

Each command writes a JSON result with `ok` and either `data` or `error`. Errors exit with status 1. Pass the returned `data.nextCursor` as JSON to `runs list --cursor` to continue paging. A `null` cursor marks the last page. Coverage shows pending and unavailable cases explicitly. Comparison uses each job's saved case snapshot and reports `unevaluable` when a job is incomplete or the required evidence is missing. Shared reports display registered case IDs and protocol stop conditions and remedies. Raw titles, operation paths and failure observations stay in the local records.

The stdio server negotiates MCP through `2025-11-25`. Successful tool calls contain JSON text and, on `2025-06-18` and later supported revisions, the matching structured result. Requests are limited to 1 MiB of UTF-8 before the newline delimiter. Oversized lines are discarded through the next newline. Tool payloads are capped at 64 KiB before framing, and complete stdout frames are capped at 256 KiB including JSON escaping, both result formats and the final newline. Cancelling a request suppresses its reply. A read already in progress can finish locally without changing the job.

See the [V2 MCP compatibility matrix and client setup](../../docs/v2/mcp-compatibility.md) for local tarball verification, launch examples and pending checks.

## Build and pack

`npm run build` bundles `index.ts`, together with OutOfOrder's shared contracts, into `dist/index.js`. The package therefore has no imports outside itself. `npm pack` builds first. The package is marked `private` until the team decides to publish it.
