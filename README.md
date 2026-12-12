# OutOfOrder

OutOfOrder scans authorized running websites and displays the results in a local dashboard. The current dashboard accepts loopback HTTP targets.

## Run the dashboard with the demo shop

Use PowerShell and Node.js 22 or newer. From this repository root, install dependencies and build the scanner once:

```powershell
npm.cmd ci
npm.cmd run build
node node_modules/playwright/cli.js install chromium --only-shell
cd demo-app
npm.cmd ci
cd ../dashboard
npm.cmd ci
```

Then keep these three terminals open:

| Terminal | Commands | Address |
| --- | --- | --- |
| Demo shop | `cd demo-app` then `npm.cmd run dev` | `http://127.0.0.1:5173/` |
| Scan bridge | `cd dashboard` then `npm.cmd run bridge` | `http://127.0.0.1:5175/` |
| Dashboard UI | `cd dashboard` then `npm.cmd run dev` | `http://127.0.0.1:5174/` |

Run each terminal's commands from the repository root. Open the dashboard UI, enter `http://127.0.0.1:5173/orders`, confirm authorization, and select **Start scan**. You can switch to **Scan report** while it runs; the status remains visible and the report opens when complete. A scan may take several minutes. Use **Open existing report** to inspect a saved JSON report instead.

If the scanner says Chromium is missing, restart the bridge after installing it with the command above. If you use a custom browser installation, set `$env:PLAYWRIGHT_BROWSERS_PATH` in the bridge terminal before `npm.cmd run bridge`.

See [dashboard/README.md](dashboard/README.md) for report import, regression export, checks and current limitations. See [demo-app/README.md](demo-app/README.md) for the buggy/fixed demo modes.

## Scan modes

- Standard: read-only black-box scan (default).
- Paper & Grain semantic: target `/shop` or `/` for bound search, or `/orders` for failure recovery. Only the selected page is explored.
- Paper & Grain disposable checkout: start a dedicated demo instance with `$env:DEMO_RESET='1'` in its PowerShell terminal, target `/checkout`, and explicitly confirm disposable authorization. Resets erase every demo session. Do not use this preset on shared or production data.

For the React demo, set `PORT=5176` (PowerShell: `$env:PORT='5176'`) to avoid the dashboard bridge's default port 5175. C6 acceptance passed for the v0.2.0 product checkpoint; see [CHECKPOINT_V0.2.0.md](CHECKPOINT_V0.2.0.md) for the actual test matrix, skips, and limitations.
