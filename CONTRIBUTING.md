# Contributing to OutOfOrder

Start with the [README](README.md) and branch from main. Keep changes focused and add regression coverage for behavior changes. Use authorized, disposable QA instances with synthetic data.

## Reproduce CI

Use Node 24 from the repository root in a POSIX shell.

```sh
npm ci
npm --prefix dashboard ci
npm --prefix demo-app ci
node node_modules/playwright/cli.js install --with-deps chromium --only-shell
npm run lint
npm run typecheck
npm run build
npm --prefix dashboard run build
npm test -- --no-file-parallelism
npm --prefix dashboard test
npm --prefix dashboard run test:browser
(cd dashboard && node test/review-live.mjs)
npm --prefix demo-app run build
npm --prefix demo-app test
```

The browser suite includes the tracked offline demo. Optional React estimate, checkout and milestone imports skip when `OUTOFORDER_C2_REAL_RUN`, `OUTOFORDER_C2_CHECKOUT_RUN` and `OUTOFORDER_MILESTONE` are respectively unset. No live AI provider is required.

For workflow changes, follow [functional acceptance](FUNCTIONAL_ACCEPTANCE.md). Summarize checks and gaps in your PR. Separate verified expectations from discovery and AI suggestions. Share only reviewed, redacted evidence. Keep credentials, sessions, raw reports, screenshots, traces and private application data out of Git and GitHub.
