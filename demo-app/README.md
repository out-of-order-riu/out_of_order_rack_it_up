# Paper & Grain demo shop

The vanilla shop defaults to `http://127.0.0.1:5173`. The React + Vite + TypeScript shop defaults to `http://127.0.0.1:5175`. Each serves its assets and API on one origin and runs with its own in-memory sessions. Checkout creates mock records for a fixed cart.

## Run locally

From `demo-app/`, with Node 22.12 or newer:

```sh
npm ci
node node_modules/playwright/cli.js install chromium --only-shell
```

| Task | Vanilla | React |
| --- | --- | --- |
| Start development server | `npm run dev` | `npm run dev:react` |
| Build | `npm run build` | `npm run build:react` |
| Serve built target | `npm start` | `npm run start:react` |
| Test | `npm test` | `npm run test:react` after building React |

Vite builds the React frontend to `react/dist/`. Both targets print their mode and URL on startup. `GET /healthz` reports readiness and mode. Set `PORT` to override the default. On PowerShell, use `npm.cmd` if script execution blocks `npm.ps1`.

Both targets start in buggy mode. Restart with `FIXED=1` to enable their fixes. For example, set `$env:FIXED = '1'` before `npm.cmd run dev:react` in PowerShell, or run `FIXED=1 npm run dev:react` in a POSIX shell. To load a file based on `.env.example`, use `node --env-file=.env src/server.mjs` for vanilla or `node --env-file=.env react/server.mjs --dev` for React. Set the file's `PORT` to the target's desired port.

## Reproduce the three core cases on either target

- **Search** at `/shop`. With `SEARCH_DELAY=short-slower`, enter `re` and quickly add `act` before the `re` response arrives. The `react` results arrive first. When the `re` response arrives, buggy mode shows Redwood Desk Tray and Reed Pen Cup again while the input still reads `react`. Fixed mode keeps React Notebook. The browser tests explicitly hold and release the first response, so they exercise the race at default settings.
- **Checkout** at `/checkout`. In a fresh browser session, double-click **Create demo order** while the first response is pending. Buggy mode shows two mock orders. Fixed mode disables the control on the first click and shows one. Reload or open **Orders** and select **Load orders** to see the records in the same session. A separate browser profile starts with zero orders.
- **Order history** at `/orders`. Use the browser’s request-blocking controls to block `/api/orders/history`, then select **Load orders**. Buggy mode stays at **Loading…** until the page is reloaded. Fixed mode hides the spinner and shows an error with a **Retry** button. Unblock the request before selecting **Retry**. Both browser suites also check an HTTP 500. React fixed mode shows the same recovery UI if a request stays pending for two seconds.

## Reproduce the extended React cases

Start React with `SEARCH_DELAY=short-slower` in each mode. The first request in each procedure stays pending for 1.6 seconds. The tests control delivery explicitly.

- **Stale closure** at `/estimate`. Select **Add desk tray to estimate**, then **Add notebook to estimate** before the tray request completes. The subtotal first shows $12. After the tray response, buggy mode replaces it with $19. Fixed mode shows $31.
- **Missing effect cleanup** at `/availability`. Select **Start availability check**, then **Stop availability check** before the result arrives. Buggy mode changes the paused view to show **Available: Redwood Desk Tray**. Fixed mode cancels the request and keeps **No availability snapshot** on a fresh page.
- **Navigation race** at `/delivery`. Select **Load delivery details**, then click **Review delivery summary** while the request is pending. Buggy mode shows **Delivery details for Redwood Desk Tray** on the summary. Fixed mode keeps the summary free of the previous view's notice.

## Scanner interface

| Route | Control and evidence | API |
| --- | --- | --- |
| `/shop` | **Search products** (`#search`). `#rendered-query[data-query]` identifies the query whose results are displayed. The visible marker reads `Results for “react”` for `react`. | `GET /api/search?q=…` returns `{ query, products }`. |
| `/checkout` | **Create demo order** (`#pay`). `#order-count` shows the number of mock orders after checkout and on reload. | `POST /api/orders` returns `{ order, count }`. `GET /api/orders` returns `{ orders }` for the current browser session. |
| `/orders` | **Load orders** (`#load-orders`), **Retry** (`#retry-orders`), `#spinner`, and `#history-error`. | `GET /api/orders/history` returns `{ orders }` for the current browser session. |
| `/estimate` (React) | **Add desk tray to estimate** (`#add-tray`), **Add notebook to estimate** (`#add-notebook`), and `#subtotal`. | `GET /api/search?q=re` and `GET /api/search?q=react`. |
| `/availability` (React) | **Start availability check** (`#start-availability`), **Stop availability check** (`#stop-availability`), and `#availability-snapshot`. | `GET /api/search?q=re`. |
| `/delivery` (React) | **Load delivery details** (`#load-delivery`), **Review delivery summary**, and `#delivery-notice` on `/delivery-summary`. | `GET /api/search?q=re`. |

The checkout page issues a session cookie and a stable idempotency key for its single logical checkout. Fixed mode returns the existing record when the key is submitted again. Read `/api/orders` in the same browser context to see the mock records. A fresh context starts empty. On a dedicated disposable instance, `DEMO_RESET=1` enables the scanner’s same-origin `POST /__reset` hook. It clears all demo sessions and returns HTTP 204. The endpoint is off by default. Configure `OUTOFORDER_TOKEN` with the 32-character hexadecimal value produced by OutOfOrder `init` to serve it at `/.well-known/outoforder.txt`. Loopback discovery works with the token unset.

With the server running, execute the compiled scanner from the engine root:

```sh
node dist/engine/cli.js scan http://127.0.0.1:5173/shop --max-depth 1 --max-actions 12 --out runs/c1-demo-discovery
node dist/engine/cli.js scan http://127.0.0.1:5175/shop --max-depth 2 --max-actions 65 --out runs/c11-react-discovery
```

Use a fresh output path on each run. These commands exercise read-only Chromium discovery and write `scope.json` and `explore.json`. The extended scenarios are covered by the browser suite. (Historical engine verdicts and limitations were originally tracked in the local, gitignored `PROJECT.md`.)

Fixed mode now applies a two-second client request deadline to search, checkout and history. The demo's read-only `GET /__outoforder/manifest` declares its contract, canonical origin, mode and whether reset is enabled. It is not proof of isolation. Use a dedicated disposable instance for reset-enabled scans; do not publish this local demo as a production service.
