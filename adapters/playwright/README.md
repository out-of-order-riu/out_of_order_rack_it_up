# Member A · Stage 0

This private spike runs from the checkout with Playwright Test 1.65.2 and Chromium.
It imports the repository's existing scope checks. Replace draft.ts after joint schema review.
Use only a fresh disposable local target. The fixture checks baseURL and operation origin.
It does not sandbox developer code or prevent other browser traffic.

## Run in PowerShell from adapters/playwright

Use a clean environment without OUTOFORDER_* variables. Chromium must already be installed.

```powershell
npm ci
npm test
docker run -d --rm --name ooo-stage0-a -p 127.0.0.1:19931:9000 -e ALLOW_SIGNUP=true ghcr.io/mealie-recipes/mealie:v3.31.0
# Wait until /api/app/about responds on the loopback port.
node seed.mjs
npx playwright test baseline.spec.ts mealie.spec.ts --workers=1
New-Item -ItemType Directory -Force .attempts
foreach ($mode in 'forward','reverse') {
  $env:OUTOFORDER_SCHEDULE = $mode
  $env:OUTOFORDER_ATTEMPT_ID = [guid]::NewGuid().ToString()
  $env:OUTOFORDER_EVENT_FILE = ".attempts/$env:OUTOFORDER_ATTEMPT_ID.ndjson"
  npx playwright test mealie.spec.ts --workers=1
  Get-Content $env:OUTOFORDER_EVENT_FILE
}
Remove-Item Env:OUTOFORDER_SCHEDULE,Env:OUTOFORDER_ATTEMPT_ID,Env:OUTOFORDER_EVENT_FILE
docker stop ooo-stage0-a
```

Run npm test in place of the instrumented Mealie command to exercise the local server
without Docker. Use a fresh file per attempt. Each instrumented invocation supports one
test, one worker and no retries. Use the exported test.step with an ooo:assert: ID.
The draft supports two distinct GETs in declaration order, exact paths and query subsets.
Repeated matches fail. The Playwright test timeout bounds waits. Delivery means
requestfinished. Assertions check rendering separately. There is no intermediate render barrier.
Routing disables HTTP caching across the context and service workers may bypass routes.

## Observations on Windows, Node 26.13.1

The first reverse run stopped at login with a duplicated username. Both specs now wait
for Mealie's first-login message. These are the subsequent single-run observations.

| Run | Search ms | Resources with zero transfer and positive decoded size | Worker registrations | Result |
| --- | ---: | ---: | ---: | --- |
| Plain Playwright | 1083 | 173 | 1 | passed |
| Native fixture | 1111 | 173 | 1 | passed |
| Forward | 1092 | 0 | 1 | passed, A then B |
| Reverse | 1133 | 0 | 1 | failed, B then A, Apple Tart visible instead of Banana Bread |

The search interval spans the first fill through response completion. Resource timing is a
cache indicator. Registration counts do not establish worker behavior. One comparison cannot
establish timing equivalence or a causal verdict.
