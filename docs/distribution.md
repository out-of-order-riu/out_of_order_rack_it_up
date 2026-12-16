# Distribution and release runbook

## Runtime

[v1.0.0](https://github.com/out-of-order-riu/out_of_order_rack_it_up/releases/tag/v1.0.0) is published. On 13 December 2026 npm latest resolved to 1.0.0. Anonymous GHCR requests for 1.0.0 and latest returned the same index, `sha256:3a9302c31c94325c84acd7dbe869becc23a4c2f253579b512f74f7574d405c92`. The Linux amd64 image identifies revision `0335189`. The GitHub release has no attached binaries. Use the registries.

The installed Commander executable is dist/engine/cli.js. It retains init, scan, a11y and guided. The production module adds setup, dashboard and demo. Dashboard serves built Vite assets from an in-memory allowlist behind the bridge's host and same-origin checks on port 5174. No separate bridge port opens. Demo adds the vanilla Paper & Grain server on 127.0.0.1:5173. The package includes compiled engine JS and declarations, UI assets, bridge including dashboard/server/v2.mjs, AI modules, advisor evidence projection, guided Orders workflow, demo files and bindings. React is bundled into the UI. Vite, TypeScript, tsx, the React demo and development dependency trees stay out.

Use the [quick start](../README.md) for public installs. The local tag `outoforder:test` exists only after a build. To test source changes, build in a clean checkout with Node 24 and Docker BuildKit (Linux amd64). In Bash:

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

`npm pack` creates `outoforder-<version>.tgz`. For version 1.0.0, install the local build with `npm install -g ./outoforder-1.0.0.tgz`, then run `outoforder setup` and `outoforder demo`. Use `outoforder --help` for all commands. Stop either launch with Ctrl+C.

Docker and the CI distribution artifact use the fixed filename `release.tgz` for the same package bytes. The local commands above copy the versioned file to that name, while CI renames it. Repeat the pack and copy steps before rebuilding the image. Docker installs production dependencies from the root lockfile.

Run `npm run test:package` from the checkout after installing the root, dashboard and demo dependencies and the matching Chromium headless shell. Leave loopback port 5174 free. The smoke check builds and packs the npm tarball, prints its SHA-512, and installs it into a temporary project with a private data directory. It exercises the installed CLI, both dashboard modes, and MCP reconnection to a synthetic live coordinator before checking stored results. Functional CI is configured for Node 24 on Windows, macOS and Linux. On [PR #12](https://github.com/out-of-order-riu/out_of_order_rack_it_up/actions/runs/49894879191) Ubuntu packaging passed, Windows compared a short path with its long equivalent, macOS was cancelled and the fixture job measured a 999 ms probe against a 1000 ms minimum. The integration resolves both Windows paths and waits for the measured probe deadline unless cancelled. Hosted checks on the combined revision are pending.

## Local MCP installation

Build the candidate archive as above. From a fresh install directory, use `npm install --omit=dev /absolute/path/to/release.tgz`. Set the client's command to the absolute Node executable and the first argument to the installed `node_modules/outoforder/dist/engine/cli.js`. Follow it with separate arguments `test`, `mcp`, `--manifest` and the absolute V2 manifest. The SDK is a runtime dependency. The adapter remains private and is separate from this reader. See [client templates](v2/mcp-compatibility.md) in the checkout.

Use the same private data directory for CLI, agent and local dashboard. Set `OUTOFORDER_V2_MANIFEST` for the dashboard before launch. Restart after changing the binding. MCP uses stdio, never a published port. The local bridge checks the loopback peer as well as host and origin for V2. Use native local installation for V2 reads. A container port mapping does not guarantee a loopback peer inside the container. The Docker demo remains a local V1 workflow.

## Operator settings

- Windows and Linux use Node 24+ for npm. On supported Debian/Ubuntu hosts an administrator can install native libraries with `npx --yes playwright@1.65.2 install-deps chromium` for this release. Setup installs and verifies the matching headless shell. Keep Playwright's per-user cache separate from reports. For a custom cache export an absolute PLAYWRIGHT_BROWSERS_PATH before setup and launch. Docker includes the browser in /ms-playwright.
- Dashboard jobs use OUTOFORDER_HOME, defaulting to %LOCALAPPDATA%\\outoforder on Windows or $XDG_DATA_HOME/outoforder (normally ~/.local/share/outoforder) on Linux. Preserve the complete runs tree including screenshots and traces. Job IDs are in memory. After restart use report import. Existing CLI commands still resolve local tokens, inputs and default output from the caller's working directory. Keep private session state outside the package and specify OUTOFORDER_STORAGE_STATE by absolute path for supported standard scans.
- Docker uses OUTOFORDER_CONTAINER=1 for the combined listener and OUTOFORDER_HOME=/data. Use a private volume writable by UID 1000. Keep the published port bound to host loopback and avoid shared Docker networks with untrusted peers. No forwarding to host services. The demo URL is for the scanner inside the container. The health check expects demo mode. Use native npm for host fixtures.
- FIXED=1 selects the fixed shop. Reset remains off unless DEMO_RESET=1 is set for a disposable instance. SEARCH_DELAY=short-slower and the existing OUTOFORDER_TOKEN contract are supported. No change to authorization, read-only defaults or mutation prerequisites.
- Supply GROQ_API_KEY with optional GROQ_MODEL, or ADAPTION_API_KEY together with ADAPTION_MODEL via server environment. For Docker use a private runtime --env-file outside the checkout. Production does not load dashboard/.env. Restart after changes. Never include keys in client settings, reports or builds. AI actions retain existing consent and evidence projection. Without keys the two API calls return 503 and local features remain available.

## Release prerequisites

1. Merge reviewed changes into main. Protect main and restrict creation, update and deletion of v* tags to release administrators. In GitHub Settings → Environments create production, require reviewers, prevent self-review where supported and restrict deployments to v* tags. Allow Actions to write packages and create releases. Allow organization package creation and grant this repository Actions write access to the GHCR package if it already exists.
2. Verify the existing package owner with `npm owner ls outoforder`. Set production variable `NPM_OWNER` to the expected username. Stop if ownership or metadata cannot be verified. The initial bootstrap is complete. Never recreate v1.0.0.
3. In npm package Settings → Trusted publishing select GitHub Actions, owner out-of-order-riu, repository out_of_order_rack_it_up, workflow release.yml, environment production. Enable direct publishing and require 2FA with traditional publish tokens disallowed. See [npm OIDC configuration](https://docs.npmjs.com/trusted-publishers/). No npm token is required in GitHub. A manual bootstrap does not provide Actions provenance. Confirm the first automated publish while the trust configuration is valid.

The [failed v1.0.0 workflow](https://github.com/out-of-order-riu/out_of_order_rack_it_up/actions/runs/49075583025) passed owner lookup but indexed an array as a dist-tag object. Main switched to the single registry document in cb83771. The current workflow rejects ambiguous metadata and verifies the tested tarball against the published SHA-512 before Docker publication. The versioned image and commit tag must be absent or match the tested configuration digest. Production approvals remain separate for npm and Docker. Restrict registry writers to prevent concurrent tag changes.

## Subsequent releases and recovery

Only after approval to release. The existing v1.0.0 tag still runs the old workflow. Use a new reviewed patch for these changes.

```sh
git switch main
git pull --ff-only origin main
git switch -c codex/release-patch
npm version patch --no-git-tag-version
git add package.json package-lock.json
git commit -m "Bump distribution patch version"
git push -u origin codex/release-patch
gh pr create --base main --fill
# After review, merge and passing checks
git switch main
git pull --ff-only origin main
tag=v$(node -p 'require("./package.json").version')
git tag -a "$tag" -m "OutOfOrder $tag"
git push origin "refs/tags/$tag"
```

After explicit release authorization, verify the patch version (1.0.1 if starting at 1.0.0), review the tested artifact checksums and approve npm, then Docker. Stable releases use latest and prereleases use next. Confirm both registry channels and the GitHub release after publication. Substitute minor, major or an explicit prerelease for patch as needed. Release one version at a time. Registry publication is not atomic. If npm succeeds but Docker fails, fix access and use `gh run rerun RUN_ID --failed` within the 14-day artifact window. This reuses the tested files. Retry only failed jobs after a GitHub Release error. Never overwrite another owner's package, move release tags or republish different bytes under an immutable npm version. On mismatched integrity, superseded channels or expired artifacts, investigate and release a new patch.

If npm has the correct bytes but the channel is missing or stale, stop and verify the intended release order with a maintainer. Only after authorization, restore the intended npm channel as described below and retry the failed job. Never advance an older release over a newer one during recovery.

For rollback, pin users to a known good version with `npm install -g outoforder@VERSION` followed by setup, or run the corresponding Docker version. An authorized maintainer can restore channels with `npm dist-tag add outoforder@VERSION latest` and `docker buildx imagetools create --tag ghcr.io/out-of-order-riu/outoforder:latest ghcr.io/out-of-order-riu/outoforder:VERSION` after registry login. Preserve reports and publish a corrective patch. Verify both channels after recovery.
