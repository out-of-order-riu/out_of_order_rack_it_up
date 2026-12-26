# `outoforder race`

Your end-to-end tests pass because your test network is fast and polite. `race` runs the same tests again with replies arriving in the other order.

```sh
cd your-project                     # with @playwright/test installed and the app on localhost
npx outoforder race                 # or: npx outoforder race tests/search.spec.ts --project chromium
```

No changes to your tests or your app. Needs Node.js 24+.

## What it does

1. Runs your tests once and records the GET requests each page makes.
2. Picks neighbouring requests to the same endpoint, such as `?q=re` then `?q=react`.
3. Runs that test again, holding the first reply until the second has arrived. Your next locator assertion must then hold **after** both replies, not only before the late one.
4. If it breaks, repeats it 3 more times, plus 3 times with the same delay in the *original* order.

| Verdict | Meaning |
|---|---|
| `confirmed` | Reversed replies broke the same assertion 4/4, and the same delay in order passed 3/3 |
| `timing-sensitive` | The delay alone breaks the test, so order is not to blame |
| `intermittent` | It broke, but not every time or not at the same assertion |
| `held` | Your assertions still hold after the late reply |
| `not-tested` | The swap could not happen or nothing judged it. The reason is printed, for example that the app cancels the earlier request |

Exit codes: `1` a race was confirmed, `0` something was judged, all of it held and every test passed on its own, `2` no clean conclusion. `--json <file>` writes the full result.

**With a coding agent:** give it the command and the JSON file. It can fix the bug and run the same command until the exit code is 0.

## What it found

Measured on 25 December 2026 on Windows 11 with Playwright 1.65.2, using [ordinary Playwright tests](../examples/race) written for this check.

| App | Flow | Result |
|---|---|---|
| Homebox 0.27.1 | Item search | **Confirmed**: the box says "banana", the list shows the apple result |
| Mealie 3.31.0 | Search dialog | **Confirmed**, known bug |
| Mealie 3.31.0 | Home page search | **Confirmed**, known bug |
| Mealie 3.33.0 | Both searches | Held. Upstream fixed the home page search in [#9352](https://github.com/mealie-recipes/mealie/pull/9352) |
| Gitea 28.5.0 | Dashboard repository search | Held |
| Vikunja 2.9.1 | Quick search, project switch | Not tested: the app cancels the earlier request, which prevents this bug |

In total: 17 request pairs, 3 confirmed, 7 held, 7 not tested. The Homebox bug was also reproduced 3/3 with plain Playwright and one slow reply, without OutOfOrder. The flows were chosen by hand because they fetch on each input, so this is not a measure of how common such bugs are.

![Homebox 0.27.1 showing Apple peeler for the search banana](images/homebox-stale.png)

Repeat it (needs Docker, about 5 minutes):

```sh
npm ci && npm run build && npm --prefix adapters/playwright ci
cd examples/race && npm install && node apps.mjs up
node ../../dist/engine/cli.js race --max-pairs 40
node apps.mjs down
```

## Limits

- It only finds races on screens your tests already visit, and judges them only with your locator assertions (`await expect(locator)…`).
- Only GET `fetch`/XHR requests to localhost. Requests to other hosts are left alone. No GraphQL over POST, WebSockets or service workers.
- Each found pair replays its whole test, up to 7 more times. Use a test backend, as your tests already do.
- It patches Playwright's client in the test workers, including the internal `Locator._expect`. Verified with Playwright 1.65.2 only.

## How it relates to earlier work

[AjaxRacer](https://cs.au.dk/~amoeller/papers/ajaxracer) (ESEC/FSE 2018) finds AJAX races by generating its own tests and comparing screenshots. `race` reuses the tests a team already has, so their assertions decide what counts as wrong, and the equal-delay control separates order bugs from slowness.
