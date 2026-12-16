# Report-only CI for V2 recordings

From a trusted source checkout with Node 24+ and root dependencies installed, run

```sh
node --test scripts/report-policy.test.mjs
node scripts/report-policy.mjs dashboard/src/showcase/samples/results.json 1
```

The second command deliberately exits **2**. This saved calibration includes one confirmation, two abstentions and two unresolved signals. A job running it should be red. It never starts a browser, evaluates a target or contacts a provider.

Supply one trusted V2 recording in the exact [projection format](../dashboard/src/showcase/samples/results.json). Use a forward-slash relative JSON path beneath the working directory, no symlinks, at most 1 MiB and 500 cases. The optional positive integer is the minimum confirmed case count to block, default 1. Verify the revision and expected case inventory independently. The consumer checks internal consistency and cannot detect a removed case if the totals were rewritten to match. V1 files, raw ledgers and manifests are unsupported.

| Exit | Meaning |
|---|---|
| 0 | All recorded cases resolved, confirmations below the chosen threshold |
| 1 | Resolved coverage and threshold reached |
| 2 | No coverage, incomplete or unsupported evaluation, abstention, suspected, intermittent or timing-sensitive signal. Takes priority over confirmations |
| 3 | Missing, malformed or inconsistent input, unsafe path or invalid threshold |
| 4 | Read or infrastructure failure inside the consumer |

Legacy scan and guided commands keep their existing exit meanings. Only this script uses the table. Treat any process startup failure as an infrastructure failure.

## Manual GitHub Actions example

Save this in a trusted repository as a manually dispatched workflow. Select a reviewed branch. The included input demonstrates the incomplete outcome. To gate another run, supply its reviewed projection and keep the final exit unchanged. No upload or secrets are required.

```yaml
name: Review saved QA evidence
on: workflow_dispatch
permissions:
  contents: read
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci --ignore-scripts
      - run: node --test scripts/report-policy.test.mjs
      - run: node scripts/report-policy.mjs dashboard/src/showcase/samples/results.json 1
```
