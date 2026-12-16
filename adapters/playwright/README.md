# Playwright adapter · evaluation handoff

This private adapter uses the repository's V2 OperationSchema and EventSchema directly.
Run npm ci and npm run build in the repository root, then npm ci here. The tested peer
is Playwright Test 1.65.2 with Chromium installed.

Pass the operations and pair from a manifest case as test.use({ oooCase: caseDefinition }).
The pair's earlier and later IDs determine release order, independently of array order.
Use lowercase slugs. This spike supports two GET or HEAD operations with exact literal
paths and optional query discriminators. Each must match once. Only use a disposable
loopback target. The fixture checks baseURL and operation origin but does not isolate
developer code or prevent other browser traffic.

Without OUTOFORDER_* settings the fixture observes requests without routing or logging.
A logged native attempt also leaves routing off. Forward and reverse use context routing,
which disables browser HTTP caching. Service workers can bypass routes. The adapter
waits for requestfinished before releasing the second response. There is no intermediate
render barrier, sham timing, or fixture lifecycle coordinator yet.

## Local contract check

In PowerShell in adapters/playwright, start with no OUTOFORDER_* variables.

```powershell
npm test
New-Item -ItemType Directory -Force .attempts
function Test-AdapterLog($spec, $earlier, $later) {
  foreach ($mode in 'native','forward','reverse') {
    $id = [guid]::NewGuid().ToString()
    $env:OUTOFORDER_SCHEDULE = $mode
    $env:OUTOFORDER_ATTEMPT_ID = $id
    $env:OUTOFORDER_EVENT_FILE = ".attempts/$id.ndjson"
    $env:PLAYWRIGHT_JSON_OUTPUT_FILE = ".attempts/$id.json"
    try {
      npx playwright test $spec --workers=1 --retries=0 --reporter=list,json
      $runnerExit = $LASTEXITCODE
      node check-log.mjs ".attempts/$id.ndjson" $earlier $later
      if ($LASTEXITCODE) { throw "Invalid event log for $id" }
      Write-Output "$mode runner exit $runnerExit, report .attempts/$id.json"
    } finally {
      Remove-Item Env:OUTOFORDER_SCHEDULE,Env:OUTOFORDER_ATTEMPT_ID,Env:OUTOFORDER_EVENT_FILE,Env:PLAYWRIGHT_JSON_OUTPUT_FILE
    }
  }
}
Test-AdapterLog local.spec.ts a b
```

All three local tests should exit 0. The local case deliberately lists operations in
reverse order. The checker verifies schema, attempt boundaries, sequence, request
references, checkpoints and delivery order. It checks successful delivery logs only.
It does not grade cases. Named assertion outcomes are in Playwright's JSON steps.
Use one fresh event file per attempt. Optional OUTOFORDER_ROLE must match the schedule.
Pending checkpoint names are omitted for operation IDs over 56 characters because of
the schema's 64-character limit. The request events still carry the full IDs.

## Mealie comparison

Use the function above in the same PowerShell session. The seed script expects a fresh
3.31.0 instance with the default local account. Wait for /api/app/about before seeding.

```powershell
docker run -d --rm --name ooo-stage0-a -p 127.0.0.1:19931:9000 -e ALLOW_SIGNUP=true ghcr.io/mealie-recipes/mealie:v3.31.0
node seed.mjs
npx playwright test baseline.spec.ts mealie.spec.ts --workers=1
Test-AdapterLog mealie.spec.ts search-a search-b
docker stop ooo-stage0-a
```

On Windows with Node 26.13.1 the native and forward searches passed. Reverse delivered
Banana before Apple and failed ooo:assert:results-show-latest. All three event logs
validated. The original baseline and unlogged native comparison showed 173 resources
with zero transfer and positive decoded size and one worker registration each. Routed
runs showed zero such resources and one registration. These indicators cannot establish
timing equivalence or service worker behavior. Full protocol evaluation is pending.
