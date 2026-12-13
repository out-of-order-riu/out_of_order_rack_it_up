# Distribution and release runbook

## Runtime

The root manifest is authoritative. Keep 1.0.0 for the initial distribution. The README mentions a v0.2.0 product checkpoint and upstream listed no tags or GitHub releases at inspection. Use SemVer, including optional prereleases such as 1.1.0-rc.1. Release tags add a leading v.

The installed Commander executable is dist/engine/cli.js. It retains init, scan, a11y and guided. The production module adds setup, dashboard and demo. Dashboard serves built Vite assets from an in-memory allowlist behind the bridge's host and same-origin checks on port 5174. No separate bridge port opens. Demo adds the vanilla Paper & Grain server on 127.0.0.1:5173. The package includes compiled engine JS and declarations, UI assets, bridge and AI modules, advisor evidence projection, guided Orders workflow, demo files and bindings. React is bundled into the UI. Vite, TypeScript, tsx, the React demo and development dependency trees stay out.

Use the [quick start](../README.md) after publication. Before publication, build in a clean checkout with Node 24 and Docker BuildKit (Linux amd64). In Bash:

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

## Operator settings

- Windows and Linux use Node 24+ for npm. On supported Debian/Ubuntu hosts an administrator can install native libraries with `npx --yes playwright@1.65.2 install-deps chromium` for this release. Setup installs and verifies the matching headless shell. Keep Playwright's per-user cache separate from reports. For a custom cache export an absolute PLAYWRIGHT_BROWSERS_PATH before setup and launch. Docker includes the browser in /ms-playwright.
- Dashboard jobs use OUTOFORDER_HOME, defaulting to %LOCALAPPDATA%\\outoforder on Windows or $XDG_DATA_HOME/outoforder (normally ~/.local/share/outoforder) on Linux. Preserve the complete runs tree including screenshots and traces. Job IDs are in memory. After restart use report import. Existing CLI commands still resolve local tokens, inputs and default output from the caller's working directory. Keep private session state outside the package and specify OUTOFORDER_STORAGE_STATE by absolute path for supported standard scans.
- Docker uses OUTOFORDER_CONTAINER=1 for the combined listener and OUTOFORDER_HOME=/data. Use a private volume writable by UID 1000. Keep the published port bound to host loopback and avoid shared Docker networks with untrusted peers. No forwarding to host services. The demo URL is for the scanner inside the container. The health check expects demo mode. Use native npm for host fixtures.
- FIXED=1 selects the fixed shop. Reset remains off unless DEMO_RESET=1 is set for a disposable instance. SEARCH_DELAY=short-slower and the existing OUTOFORDER_TOKEN contract are supported. No change to authorization, read-only defaults or mutation prerequisites.
- Supply GROQ_API_KEY with optional GROQ_MODEL, or ADAPTION_API_KEY together with ADAPTION_MODEL via server environment. For Docker use a private runtime --env-file outside the checkout. Production does not load dashboard/.env. Restart after changes. Never include keys in client settings, reports or builds. AI actions retain existing consent and evidence projection. Without keys the two API calls return 503 and local features remain available.

## One-time configuration and first release

1. Merge reviewed changes into main. Protect main and restrict creation, update and deletion of v* tags to release administrators. In GitHub Settings → Environments create production, require reviewers, prevent self-review where supported and restrict deployments to v* tags. Allow Actions to write packages and create releases. Allow organization package creation and grant this repository Actions write access to the GHCR package if it already exists.
2. Sign in to npm with a maintainer account using 2FA. Check `npm whoami` and `npm view outoforder maintainers`. Both outoforder and @out-of-order-riu/outoforder returned 404 during preparation. Neither name is reserved. Stop on unrelated ownership. A scoped fallback requires verified npm scope rights and coordinated manifest, lock, workflow, smoke and documentation updates. Set the production environment variable NPM_OWNER to the exact npm username.
3. From a clean main checkout run the following only when authorized.

```sh
git switch main
git pull --ff-only origin main
git tag -a v1.0.0 -m "OutOfOrder 1.0.0"
git push origin refs/tags/v1.0.0
gh run list --workflow release.yml --branch v1.0.0
```

4. Wait for the test job to pass. Leave production approval pending. If the package does not exist, bootstrap with the exact tested tarball from that run in an empty directory. Replace RUN_ID with its numeric ID. Confirm the commit and inspect the contents before publishing.

```sh
gh run download RUN_ID -R out-of-order-riu/out_of_order_rack_it_up -n distribution
sha256sum -c SHA256SUMS
tar tzf release.tgz
npm login
npm whoami
npm view outoforder maintainers
# Proceed only after confirming availability and authority to claim the name.
npm publish ./release.tgz --ignore-scripts --access public --tag latest
```

5. In npm package Settings → Trusted publishing select GitHub Actions, owner out-of-order-riu, repository out_of_order_rack_it_up, workflow release.yml, environment production. Enable direct publishing and require 2FA with traditional publish tokens disallowed. See [npm OIDC configuration](https://docs.npmjs.com/trusted-publishers/). No npm token is required in GitHub. The manual bootstrap lacks Actions provenance. Confirm the first automated publish while the trust configuration is valid.
6. Approve production. The job verifies owner, channel and SHA-512 for an existing version, otherwise publishes via OIDC. It loads the tested image, pushes sha-COMMIT, version and latest (next for prereleases), then creates a GitHub Release. After the first image push an organization admin must open Packages → outoforder → Package settings → Danger Zone → Change visibility → Public and confirm. Verify an anonymous pull and npm install.

## Subsequent releases and recovery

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

Approve the production job. Substitute minor, major or an explicit prerelease for patch as needed. Release one version at a time. Registry publication is not atomic. If npm succeeds but Docker fails, fix access and use `gh run rerun RUN_ID --failed` within the 14-day artifact window. This reuses the tested files. Retry only failed jobs after a GitHub Release error. Never overwrite another owner's package, move release tags or republish different bytes under an immutable npm version. On mismatched integrity, superseded channels or expired artifacts, investigate and release a new patch.

For rollback, pin users to a known good version with `npm install -g outoforder@VERSION` followed by setup, or run the corresponding Docker version. An authorized maintainer can restore channels with `npm dist-tag add outoforder@VERSION latest` and `docker buildx imagetools create --tag ghcr.io/out-of-order-riu/outoforder:latest ghcr.io/out-of-order-riu/outoforder:VERSION` after registry login. Preserve reports and publish a corrective patch. Verify both channels after recovery.
