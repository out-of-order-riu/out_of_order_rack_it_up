# Distribution and release runbook

## Registry status

[v1.1.0](https://github.com/out-of-order-riu/out_of_order_rack_it_up/releases/tag/v1.1.0) shipped on 17 December 2026 as `outoforder@1.1.0` and `ghcr.io/out-of-order-riu/outoforder:1.1.0`. Both registries point `latest` to this release.

- npm SHA-512 integrity: `sha512-IrIGEuX0pOqd57q0SVWzE0/KrwB8ewi83R9EV1qvWTDtvyUJI6YL9TjLuMlBRSK2UyYNTw+VUFgpXLRxyI9b9g==`
- GHCR manifest for `1.1.0`, `latest` and `sha-6de48f371661e745cfb16781589813df573fedd5`: `sha256:e693d77afe59fac861426beb52cbefcd707006f25d85bccf9f498a9b61f3e759`
- Previous release [v1.0.0](https://github.com/out-of-order-riu/out_of_order_rack_it_up/releases/tag/v1.0.0) remains available as `outoforder@1.0.0` and `ghcr.io/out-of-order-riu/outoforder:1.0.0`.

## Public install commands

**npm (Windows, Linux or macOS with Node.js 24+):**

```sh
npm install -g outoforder@1.1.0
outoforder setup
outoforder demo
```

**Docker (Linux `amd64`, bundled demo):**

```sh
docker pull ghcr.io/out-of-order-riu/outoforder:1.1.0
docker run --rm --init -p 127.0.0.1:5174:5174 -v outoforder:/data ghcr.io/out-of-order-riu/outoforder:1.1.0
```

Open `http://127.0.0.1:5174` (and target `http://127.0.0.1:5173/orders` inside Docker). Keep the published port bound to host loopback (`127.0.0.1:5174:5174`). Use port `5174` on the host because the dashboard checks the request host and port.

## Runtime

The installed Commander executable is `dist/engine/cli.js`. It retains `init`, `scan`, `a11y`, `guided`, `test`, and `runs`. The production module (`production.mjs`) adds `setup`, `dashboard`, and `demo`. The dashboard serves built Vite assets from an in-memory allowlist behind host and same-origin checks on port `5174` (no separate bridge port opens in production mode). `demo` starts the vanilla Paper & Grain server on `127.0.0.1:5173`.

The npm package includes compiled engine JS and declarations (`dist/`), `production.mjs`, `adapters/playwright/package.json` (metadata only; the adapter itself remains `private`), built dashboard UI assets, bridge/V2/AI server modules, `advisorEvidence.mjs`, `samples/guided-orders.json`, demo shop assets/bindings, and `docs/distribution.md`. React is bundled into the UI; Vite, TypeScript, `tsx`, the React demo, and devDependency trees stay out.

Build from a clean checkout of `v1.1.0` with Node.js 24+ and Docker BuildKit (Linux `amd64`):

```sh
npm ci
npm --prefix dashboard ci
npm --prefix demo-app ci
npm pack
version=$(node -p 'require("./package.json").version')
cp "outoforder-$version.tgz" release.tgz
tar tzf release.tgz
docker build --platform linux/amd64 --build-arg VERSION="$version" --build-arg REVISION="$(git rev-parse HEAD)" -t outoforder:test .
docker run --rm --init -p 127.0.0.1:5174:5174 -v outoforder:/data outoforder:test
```

`npm pack` creates `outoforder-<version>.tgz` (e.g. `outoforder-1.1.0.tgz`). Install the local build with `npm install -g ./outoforder-1.1.0.tgz` (or into a disposable prefix), then run `outoforder setup` and `outoforder demo`. Use `outoforder --help` for all commands and Ctrl+C to stop.

Docker and the CI distribution artifact use the fixed filename `release.tgz` for the same package bytes. Repeat the pack and copy steps before rebuilding the image.

Run `npm run test:package` from the checkout after installing root, dashboard, and demo dependencies plus the Chromium headless shell (`node node_modules/playwright/cli.js install chromium --only-shell`), with loopback port `5174` free. The smoke check packs the tarball, prints its SHA-512, installs `--omit=dev` into a temporary directory with spaces, and exercises the installed CLI, V1/V2 dashboard routes, and MCP reconnection to a synthetic live coordinator. [Release CI](https://github.com/out-of-order-riu/out_of_order_rack_it_up/actions/runs/50049685328) passed installed-package smoke tests on Windows, Linux and macOS with Node.js 24.

## Local MCP installation

In a fresh directory, run `npm install --omit=dev outoforder@1.1.0`. Point the MCP client's command to the absolute Node 24+ executable and pass `node_modules/outoforder/dist/engine/cli.js`, `test`, `mcp`, `--manifest`, and the absolute `outoforder.v2.json` path as separate arguments. `@modelcontextprotocol/sdk` is a runtime dependency; `@outoforder/playwright` remains private and separate from this reader. See [client templates](v2/mcp-compatibility.md).

Use the same `OUTOFORDER_HOME` for CLI, MCP client, and local dashboard. Set `OUTOFORDER_V2_MANIFEST` before launching the dashboard (`outoforder dashboard`). MCP uses stdio, never a published port. Use native local installation for V2 reads (a container port mapping does not guarantee a loopback peer inside the container; Docker remains a V1 workflow).

## Operator settings

- **Node & Chromium:** Windows and Linux require Node 24+. On Debian/Ubuntu hosts, an administrator can install system libraries with `npx --yes playwright@1.65.2 install-deps chromium`. `outoforder setup` installs and verifies the matching Chromium headless shell. Set an absolute `PLAYWRIGHT_BROWSERS_PATH` before setup and launch to use a custom cache. Docker bundles Chromium in `/ms-playwright`.
- **Storage (`OUTOFORDER_HOME`):** Defaults to `%LOCALAPPDATA%\outoforder` on Windows or `$XDG_DATA_HOME/outoforder` (`~/.local/share/outoforder`) on Linux. Preserve the complete `runs/` tree including screenshots and traces. Live bridge job IDs are in memory; reopen saved reports after restart. Keep private Playwright session files outside the package and pass `OUTOFORDER_STORAGE_STATE` by absolute path for supported standard scans.
- **Docker:** Uses `OUTOFORDER_CONTAINER=1` and `OUTOFORDER_HOME=/data` with a private volume writable by UID `1000`. Keep the published port bound to `127.0.0.1` and avoid shared Docker networks with untrusted peers.
- **Demo flags:** `FIXED=1` selects the fixed shop; `DEMO_RESET=1` enables reset only on disposable instances; `SEARCH_DELAY=short-slower` slows the earlier search response; `OUTOFORDER_TOKEN` configures verification tokens.
- **Optional AI keys:** Set `GROQ_API_KEY` (and optional `GROQ_MODEL`), or `ADAPTION_API_KEY` + `ADAPTION_MODEL` via server environment (or private `--env-file` for Docker). Production does not load `dashboard/.env`. Without keys, `/api/ai/analyze` and `/api/adaption/coverage` return HTTP `503` while all local features continue working.

## Release prerequisites (protected workflow)

Use the existing protected [release workflow](../.github/workflows/release.yml) triggered by pushing a `v*` tag on `main`:

1. Ensure reviewed changes are merged to `main`, `main` is protected, and only the release administrator team can create `v*` tags. A separate ruleset prevents everyone from updating or deleting them. GitHub Environment `production` requires reviewers and restricts deployments to `v*` tags.
2. Verify npm ownership with `npm owner ls outoforder` and ensure production environment variable `NPM_OWNER` matches. Never recreate or modify `v1.0.0`.
3. npm Trusted Publishing (OIDC) is configured for GitHub Actions (`out-of-order-riu/out_of_order_rack_it_up`, workflow `release.yml`, environment `production`) with 2FA and provenance enabled.

The workflow verifies `git merge-base --is-ancestor HEAD origin/main`, checks `package.json` and `package-lock.json` versions match the tag, runs `functional.yml`, verifies `SHA256SUMS`, runs `scripts/release-check.mjs` against npm registry metadata, publishes via OIDC provenance, verifies the published tarball SHA-512 before `scripts/publish-image.sh` pushes GHCR tags (`1.1.0`, `sha-<commit>`, `latest`), and creates the GitHub Release.

## Future releases and recovery

Verify the new version in the manifest and lockfile against the reviewed main commit. Wait for green functional checks and explicit authorization before pushing a new annotated version tag. Never reuse an existing tag. Review the tested artifact checksums and approve production separately for npm and Docker. Verify both public installs, integrity, channel tags and the GitHub release before updating these instructions.

**Recovery & rollback:** Never overwrite an npm version or move a release tag. If npm succeeds and Docker fails within the 14-day artifact window, fix access and run `gh run rerun RUN_ID --failed` to reuse tested artifacts. To roll back `latest` channels after an incident, pin users to `outoforder@1.0.0` / `:1.0.0` or have an authorized maintainer restore `latest` with `npm dist-tag add outoforder@1.0.0 latest` and `docker buildx imagetools create --tag ghcr.io/out-of-order-riu/outoforder:latest ghcr.io/out-of-order-riu/outoforder:1.0.0`.
