<!--
DROP-IN README OPENING (not linked from anywhere; apply by hand at merge time)

Why this is a separate file: README.md is being edited by another branch, so this
file adds text without touching README.md and cannot conflict with it.

To apply: in README.md, replace everything from the first line ("# OutOfOrder")
down to, but not including, the line "## Source development" with the block
between the two BEGIN/END markers below. Keep the rest of README.md as is.

Facts checked on 2026-12-13 against the published artifacts:
  - npm: outoforder@1.0.0 is published, dist-tag latest. A clean install on Node 24 ran `outoforder --help`.
  - GHCR: ghcr.io/out-of-order-riu/outoforder:1.0.0 and :latest resolve anonymously (HTTP 200), linux/amd64.
  - A locally built image started healthy, ran as a non-root user, and refused
    cross-origin requests and non-loopback scan targets. The published image was
    checked by manifest only; its layers were not pulled.
Not checked: `outoforder setup` and `outoforder demo` from the published package.
-->

<!-- BEGIN README OPENING -->
# OutOfOrder

**Find the bugs that only appear when network responses arrive in the wrong order.**

OutOfOrder scans a web app running on your own machine. It drives a real browser, deliberately delays, reorders or fails requests, and checks whether the page still behaves correctly. It reports a finding only when a rule backs it and it reproduces on repeated runs, and it keeps suspicions separate from confirmed bugs.

It is for developers and QA engineers who want reproducible evidence for intermittent UI bugs: stale search results, duplicate submissions, spinners that never clear after an error.

## Why these bugs slip through

They depend on timing. A test or a manual click usually sees the fast path, so the bug survives until a slow network exposes it. Playwright, Cypress and Toxiproxy can all intercept or delay traffic, but you still have to decide what to perturb, write the expectation, and keep the evidence. OutOfOrder automates that loop for supported cases. It builds on Playwright and axe-core for browser control and accessibility rules. The discovery, reorder scheduling, confirmation and reporting are its own.

## Example: stale search results

On the bundled demo shop, a search for `re` is still in flight when the user finishes typing `react`. OutOfOrder delivers the two responses in the opposite order and compares the page with a normal run.

| Normal run | Responses reversed |
|---|---|
| ![Search box reads "react" and the page shows "Results for react"](docs/sample-report/journey-rapid-reinput-act-1-search-baseline-1.png) | ![Search box still reads "react" but the page shows the results for "re"](docs/sample-report/journey-rapid-reinput-act-1-search-reorder-1-0-7.png) |

The dashboard reports this as a confirmed `race-reorder`, reproduced 3 out of 3 times, with the request timeline and both screenshots. The files are in [docs/sample-report](docs/sample-report/), a recorded scan you can open in the dashboard without running anything.

## Try it

**Docker** (Linux amd64 image, includes the demo shop):

```sh
docker run --rm --init -p 127.0.0.1:5174:5174 -v outoforder:/data ghcr.io/out-of-order-riu/outoforder:latest
```

Open <http://127.0.0.1:5174> and scan `http://127.0.0.1:5173/orders`. That address is inside the container, so only the bundled demo is reachable. Keep the published port as shown: the dashboard accepts only `127.0.0.1:5174` or `localhost:5174`. Reports persist in the `outoforder` volume under `/data/runs`.

**npm** (Windows or Linux, Node.js 24 or newer, to scan apps on your own machine):

```sh
npm install -g outoforder
outoforder setup    # installs the Chromium headless shell
outoforder demo     # dashboard on :5174 and the demo shop on :5173
```

Then open <http://127.0.0.1:5174>. Linux needs the [Chromium system libraries](docs/distribution.md). Use `outoforder dashboard` alone to scan your own local app.

Scans run only against loopback targets you confirm you are authorized to test. The engine verifies scope before it sends anything.

Dashboard reports go in `%LOCALAPPDATA%\outoforder\runs` or `~/.local/share/outoforder/runs` by default. Set `OUTOFORDER_HOME` to change the data directory. To update, repeat the install (and `outoforder setup` for npm).

AI is optional. Set server environment variables `GROQ_API_KEY` and optionally `GROQ_MODEL`, or both `ADAPTION_API_KEY` and `ADAPTION_MODEL`. Keep private evidence local unless you consent to sharing the projected data.

## What to expect

- **Confirmed** means a rule matched and the failure reproduced on every repeat. **Suspected** and **unclassified** findings are listed separately and are never scored.
- A clean report is not proof that an app is correct. The report states what was explored and what was not.
- Some checks need you to say what correct looks like. The stale-search finding above uses a declared binding for the demo shop, so the report marks it **assisted**.

## Limitations

- Loopback targets only. Authenticated apps need a saved browser session.
- Semantic races need an expectation supplied by a person. Without one, only structural failures such as a stuck loading state are confirmed.
- The executable regression export supports only the reviewed Paper & Grain demo contracts. Other findings can still be exported as an evidence brief for a coding agent.
- The benchmark scenarios are synthetic and written by the authors. The [Mealie milestone](MEALIE_MILESTONE.md) is a developer-guided reproduction of a known defect, not an autonomous discovery.

<!-- END README OPENING -->
