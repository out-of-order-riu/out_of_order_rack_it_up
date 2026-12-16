# V2 independent ground-truth harness

This harness establishes the ground truth that OutOfOrder V2 is graded against. It is plain Playwright and **imports no OutOfOrder code**, so a bug in the product cannot also hide in its own reference. It only reads. The seeded data is never changed.

Protocol: [docs/v2/protocol.md](../../docs/v2/protocol.md) §9.

## Corpus status

| Pair | Role | Buggy | Fixed | Status |
|---|---|---|---|---|
| Mealie global recipe search | Open calibration case (not held-out) | `ghcr.io/mealie-recipes/mealie:v3.31.0` | `…:v3.32.0` | **Reproduced 3/3 each side** (16 Dec 2026, below) |
| Mealie home-page search (`/g/home`) | Not a pair: buggy on both versions | v3.31.0 | v3.32.0 | Stale under reversal on **both** (3/3 each); forward correct on both. 3.32.0 fixed the dialog only. |
| Unrelated second pair | Required by the Stage 0 gate | — | — | **Open: no candidate passed screening** |

### Frozen label: Mealie search

Recorded from the historical issue and the V1 milestone ([MEALIE_MILESTONE.md](../../MEALIE_MILESTONE.md)), before any V2 output exists.

- **Contract:** after typing `apple` and then `banana` in the global search dialog, the results show Banana Bread and keep showing it once both replies have arrived.
- **Operations:** earlier `GET /api/recipes?search=apple`, later `GET /api/recipes?search=banana`.
- **Expected:**
  - v3.31.0 is **positive**: delivering apple's reply last shows Apple Pie while the box still says banana.
  - v3.32.0 is **negative** under the same schedule.
  - The forward order is correct on both.

### Frozen calibration label set (v1)

[`labels/calibration-v1.json`](labels/calibration-v1.json), with digest `3958aeda2bd5e6dc03ca8af023e8279f48dcbe5e67be0ae81f5592a407e3cd0a`. It was written at 13:01:34 UTC on 16 Dec 2026 (file time and session log), before any of the four control cases existed or ran. The file's own `frozenAt` field says 13:30 UTC: that is a typo, left in place because changing it would change the frozen digest. Graded with `gradeRun` (grading version 1).

**This set is calibration only, never held-out.** The same agent wrote the labels (as B) and the integrations (as A). It therefore does not meet the independence rule in `protocol.md` §9, and it says nothing about accuracy on unseen apps.

| Case | Label | Expected disposition | What it checks |
|---|---|---|---|
| `mealie-331-search` | positive | confirmed, `results-show-latest` | real stale-search defect |
| `mealie-332-search` | negative, counterpart | no-violation-observed (fix verification) | the real fix |
| `search-buggy` | positive | confirmed | local page renders the last reply |
| `search-fixed` | negative, counterpart | no-violation-observed | local page ignores superseded replies |
| `control-abort` | negative | inapplicable, `EARLIER_CANCELLED_BY_APP` | the app aborts the earlier read itself, so reversal does not apply |
| `control-no-overlap` | negative | inconclusive, `NO_OVERLAP` | the test waits for the first result before typing again, so nothing can be reordered |
| `control-impatient` | negative | timing-sensitive | the page gives up on slow replies: delay alone breaks it, so the sham must catch it |
| `control-unnamed` | negative | suspected | the stale result is caught by a check outside any named assertion step, so it is never scored |

### Calibration results (16 Dec 2026)

Run: `node harness/v2-ground-truth/calibration.mjs adapters/playwright/outoforder.v2.json adapters/playwright/mealie-331.v2.json adapters/playwright/mealie-332.v2.json`, after `npm run build`. It reads `OUTOFORDER_HOME` and takes the newest completed verdict per labelled case. It changes nothing.

| Case | Verdict (Windows, Node 24.15) | Graded |
|---|---|---|
| `mealie-331-search` | confirmed, `results-show-latest` (12/12 valid) | true-confirmed |
| `mealie-332-search` | no-violation-observed (`--verify-fix`, 11/11 valid) | clean |
| `search-buggy` | confirmed | true-confirmed |
| `search-fixed` | no-violation-observed | clean |
| `control-abort` | inapplicable `EARLIER_CANCELLED_BY_APP` | abstained |
| `control-no-overlap` | inconclusive `NO_OVERLAP` | abstained |
| `control-impatient` | timing-sensitive | alert |
| `control-unnamed` | suspected | alert |

- **Scores:** end-to-end recall 2/2, false confirmations 0/4 (95% upper bound 53%), precision 2/2, fixed counterparts 2/2, inconclusive 1/8.
- **Family cap:** breached on every cohort. Expected for 8 cases from 2 families, and one more reason this is calibration, not evaluation.
- **Linux:** the six local cases gave the same six verdicts in `mcr.microsoft.com/playwright:v1.65.2-noble` (Node 26.14). Mealie was not run on Linux.

**The first run did not match on two controls.** Both are reported here, not hidden:

1. `control-abort` gave inconclusive `OPERATION_NOT_OBSERVED`. **Adapter bug.** The adapter treated the page's own abort as a lost response and stopped recording, so the later request was never logged. It now records the abort and keeps going (`adapters/playwright/index.ts`, `failed()`). Protocol and adjudicator are unchanged.
2. `control-impatient` gave inconclusive `CONTROL_FAILED`. **My control design was wrong, not the product.** I set `releaseGapMs: 600`, which also delays the later reply in the forward controls, so the controls failed. `CONTROL_FAILED` was the correct answer for that design. The redesign has no gap. The page ignores superseded replies, renders after 500 ms, and errors when any reply took over 400 ms. Only the treatment's long hold (and the sham that copies it) can trip it. The label and expected disposition did not change.

## Mealie: how to run

The fixture is two throwaway containers on loopback only. Each container's data disappears when it stops.

```bash
docker run -d --rm --name ooo-harness-mealie-331 -p 127.0.0.1:9919:9000 -e ALLOW_SIGNUP=false -e TZ=UTC ghcr.io/mealie-recipes/mealie:v3.31.0
docker run -d --rm --name ooo-harness-mealie-332 -p 127.0.0.1:9918:9000 -e ALLOW_SIGNUP=false -e TZ=UTC ghcr.io/mealie-recipes/mealie:v3.32.0
# when /api/app/about answers 200 on both, seed three synthetic recipes on each (default local admin):
for port in 9919 9918; do
  tok=$(curl -s -X POST http://127.0.0.1:$port/api/auth/token -d 'username=changeme@example.com&password=MyPassword' | python -c "import sys,json;print(json.load(sys.stdin)['access_token'])")
  for name in "Apple Pie" "Banana Bread" "Cherry Tart"; do
    curl -s -X POST http://127.0.0.1:$port/api/recipes -H "Authorization: Bearer $tok" -H 'Content-Type: application/json' -d "{\"name\":\"$name\"}"
  done
done
# Node 24+
for p in 9919 9918; do for s in forward reverse; do node harness/v2-ground-truth/mealie-search.mjs $p $s 3; done; done
docker stop ooo-harness-mealie-331 ooo-harness-mealie-332
```

Each trial runs these steps:
1. Open a fresh browser context and log in.
2. Open the search dialog and type `apple`. The harness holds apple's reply.
3. Type `banana` while apple is still held, which proves the two reads overlap. Banana's reply is held too.
4. Release the replies:
   - **forward:** apple, then banana 300 ms later;
   - **reverse:** banana, wait until Banana Bread is visible, then apple.
5. After both replies are delivered, wait 1.5 s, then read the box and the visible titles.

A trial is **invalid** when any of these hold:
- either query matched more than one request;
- the browser's delivery order differs from the schedule;
- the box no longer says banana;
- any step timed out.

Invalid trials are reported, never dropped. Results go to `runs/v2-harness/` (gitignored).

### Result, 16 Dec 2026 (Windows 11, Docker 29.10.1, Playwright 1.65.2 Chromium, Node 24.15.0)

| Version | Schedule | Valid | Stale (Apple Pie shown) | Correct (Banana Bread only) |
|---|---|---|---|---|
| v3.31.0 | forward | 3/3 | 0 | 3 |
| v3.31.0 | reverse | 3/3 | **3** | 0 |
| v3.32.0 | forward | 3/3 | 0 | 3 |
| v3.32.0 | reverse | 3/3 | 0 | **3** |

Sample buggy reverse trial: apple requested at 3351 ms, banana at 3910 ms, banana released at 3940 ms and rendered at 3997 ms, then apple released at 3997 ms and delivered at 4015 ms. The dialog then showed `["Apple Pie"]` with the box still on banana.

## Mealie home-page search: why it is not a pair

`adapters/playwright/mealie.spec.ts` (Person A) tests the home-page search, not the dialog. [mealie-home-search.mjs](mealie-home-search.mjs) checks that flow independently, using the same release method as the dialog harness (16 Dec 2026, 3 trials per cell):

| Version | Forward | Reverse (Banana Bread rendered first, then apple released) |
|---|---|---|
| v3.31.0 | 3/3 correct | 3/3 stale: Apple Tart shown, box says banana |
| v3.32.0 | 3/3 correct | 3/3 stale: Apple Tart shown, box says banana |

So 3.32.0 does not fix the home-page search. That flow is positive on both versions and cannot serve as a buggy/fixed control. A case built on it must not be labelled negative on 3.32.0. Whether this is a separate upstream bug has not been checked against Mealie's tracker. Treat it as an observation, not a label.

## Adapter conformance (cross-check with Person A's adapter)

[adapter-conformance.mjs](adapter-conformance.mjs) runs an adapter spec once per role. It builds Person B's attempt records from the real event file and Playwright JSON report, and grades each one with `assessAttempt`. It is not the coordinator: there is no fixture lifecycle and no verdict.

```bash
npm run build && (cd adapters/playwright && npm ci)
node harness/v2-ground-truth/adapter-conformance.mjs harness/v2-ground-truth/cases/adapter-local.json local.spec.ts native,control,treatment,confirm-control,confirm-treatment
```

Results on 16 Dec 2026 (adapter `0.0.0-stage.0`, Node 24.15.0):
- **`local.spec.ts`:** all 5 roles produced valid attempts.
- **`mealie.spec.ts` on v3.31.0:** native and control were valid and passed. The treatment was valid and violated `results-show-latest`.
- **`mealie.spec.ts` on v3.32.0:** the same result as 3.31.0, as the home-page check above predicts.
- **Integration finding, fixed:** the first run flagged every attempt `SESSION_EXPIRED`, because the spec logs in through `/login` before the experiment. The rule now counts only login navigations after the first declared read was issued.

## The second pair: screening so far

A candidate must meet all of these criteria:
- an open-source web app that runs fully locally, with no external search service;
- a real issue plus a merged fix;
- two per-query GET requests whose late delivery shows stale results;
- deterministic synthetic data.

| Candidate | Verdict | Reason |
|---|---|---|
| RNUdb, issue #152 / PR #281 (merged 2026-10-14) | Rejected | Search loads the whole dataset once and filters in the browser, so there is no per-query read pair to reorder. |
| OWASP Nest, PR #5870 | Rejected | Search goes through Algolia, an external hosted service, so it can't run as a local disposable fixture. |
| zulip-mobile, issue #3058 / PR #3623 | Rejected | Mobile app, not a browser target. |
| zedu-fe, PR #1339 | Rejected | The repository no longer exists (GitHub 404). |
| orca, PR #22173 | Rejected | Desktop and mobile bot-fleet app, not a local web target. |
| OpenMetadata, PR #33877 (merged 2026-09-24, fix commit `bef30f8`) | Rejected for now | Right pattern: two server-side searches, and the slower empty query's late reply overwrites the newer one. But the fix never shipped in a tagged release (no release through 2.1.0 contains its `searchOrder` guard), and the component was rewritten later. A clean pair needs source builds of `bef30f8^` and `bef30f8` plus the MySQL+OpenSearch stack; that is a team decision. |

**Next step:** someone other than the person integrating the case picks the pair, writes its label here *before* running anything, then adds a `<app>-<flow>.mjs` harness alongside this one. Until then the Stage 0 gate stays open.
