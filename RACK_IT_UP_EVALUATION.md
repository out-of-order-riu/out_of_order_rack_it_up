# OutOfOrder — Independent Rack It Up 2026 Evaluation

Evaluator stance: strict, skeptical panelist. Scoring uses the weights you specified (30 / 25 / 25 / 20). Evidence tags: **[R]** reproduced, **[S]** source-confirmed, **[A]** artifact-reported, **[B]** blocked.

---

## A. Executive verdict

OutOfOrder is a technically serious, honestly documented tool. It has a coherent detection engine (about 12k lines of TypeScript), a safe loopback-only dashboard, strong evidence presentation, a published npm package and a public container image. The core idea of perturbing request timing in a real browser and reporting only rule-backed, repeatedly reproduced findings is credible and differentiated.

What holds it back, as a competing submission:

1. **No functional live deployment.** The submitted "live link" is a static marketing page with a mock report. It cannot run a scan. The organizers say "a video alone is not a demo" and that the panel will "open and try it". This is the largest single deduction, on the heaviest criterion.
2. **Code provenance is unresolved.** A 31,796-line single-commit import, plus the project's own documents dated before the hack window, will draw scrutiny. This cannot be settled from git timestamps.
3. **Generalization is mostly unproven.** The stale-search finding relies on a declared, demo-specific binding. The regression exporter works only for three Paper & Grain contracts. The project's own benchmark shows 21% unassisted confirmed recall, and its own real-world report records an automatic scan of Mealie with zero findings.
4. **Release and doc hygiene.** The landing page's Docker command (`outoforder:test`) fails for any fresh user. The tag-triggered release workflow failed at its publish step. The README still says registry commands are "pending the first release".

**Provisional score: 69 / 100** (plausible range 62–76). Details in section D.

---

## B. Evaluated revision and evidence

| Item | Value |
|---|---|
| Repository | https://github.com/out-of-order-riu/out_of_order_rack_it_up (public) [R] |
| Evaluated commit | `0335189c2f47e45fe9f8e3989328c5abf1b4bce2` (`main`, merge of PR #8). Local `main`, `origin/main` and `git ls-remote origin refs/heads/main` all agree [R] |
| Tag / release | `v1.0.0` tag exists. GitHub release exists with **zero assets** [R] |
| Evaluation host | Windows 11. Default Node 22.23.1. Project requires Node ≥ 24 (`package.json` engines). All commands below ran with Node 24.15.0 supplied via PATH, without changing the default |
| Host clock at start | Sun 13 Dec 2026 18:03 IST (see compliance C-9) |
| Not run | `npm run build` (would overwrite the `dist/` your running dashboard uses). Distribution script `scripts/distribution.sh` (hard-codes port 5174, which your dashboard held). CI covers both (section F) |

Artifacts inspected: source under `src/`, `dashboard/`, `demo-app/`, `benchmarks/`, `tests/`; `.github/workflows/*`; `Dockerfile`; `docs/distribution.md`; project reports (`MEALIE_MILESTONE.md`, `BENCHMARK_REPORT.md`, `REAL_WORLD_VALIDATION_REPORT.md`, `PROJECT.md`); `Downloads/OutOfOrder.pdf` (7-page deck); `Downloads/OutOfOrder-demo.mp4` (2:51); `Downloads/Recording 2026-12-13 170801.mp4` (2:31 raw recording); the Vercel landing page; the official Rack It Up site, guidelines PDF and Unstop listing.

Video limits [B]: I extracted 14–16 still frames per video. I cannot hear audio, so narration quality is unassessed. Anything between sampled frames (about 10–12 s apart) is unseen.

---

## C. Submission compliance checklist

| # | Requirement | Status | Evidence |
|---|---|---|---|
| C-1 | Public code repository | **PASS** | `gh repo view`: visibility PUBLIC [R] |
| C-2 | Functional live deployment link | **FAIL** | Submitted link `https://outoforderlanding123456-2fbw.vercel.app/` returns HTTP 200 [R], but is a static landing page: no `fetch`/`/api` calls, a hard-coded mock report, and install instructions. It is not the application. The repo homepage field is empty. Docker/npm distribution is real (below) but does not by itself satisfy a live URL |
| C-3 | Demo video ≤ 3 min | **PASS** (file) / **UNVERIFIED** (submitted link) | `OutOfOrder-demo.mp4` is 171 s [R]. The Drive link in the deck answers HTTP 200 [R], but I cannot confirm it is that file or publicly viewable |
| C-4 | Presentation on official template | **PASS (structure), not pixel-verified** | 7 pages (≤ 10) [R]. Header and footer carry the Rack It Up branding. The `.pptx` in the repo root differs in hash from the website download, probably the Unstop-attached copy. I did not compare layouts |
| C-5 | Theme appropriate | **PASS** | Developer Tools & Infra |
| C-6 | README: what it does, who it's for, tech, how to run | **FAIL (partial)** | `README.md:3-5` still says "Quick start after first publication… pending the first release". No short who-it's-for or tech-stack summary at the top. Run instructions are present |
| C-7 | Open-source / AI-tool use allowed | **PASS** | MIT license, public dependencies |
| C-8 | Code written inside the window (Fri 11 Dec 18:00 – Sun 13 Dec 18:00 IST) | **UNVERIFIED — material risk** | See "Provenance" below |
| C-9 | Submitted by the deadline ("late submissions are not scored") | **UNVERIFIED** | The published deadline was Sun 13 Dec 18:00 IST. You told me it was extended to 22:00 IST that day. That extension is not in the official pages I read, so confirm it in writing on Unstop. I cannot see your submission timestamp. My host clock read 18:03 IST when I started |

**Provenance (C-8).** Facts only:

- Repo first commit `a01ce28` (LICENSE only) is dated 12 Dec 17:39 IST, which is after the window start [R]. That satisfies the literal "first commit after Fri 6 PM" rule.
- 18 minutes later, `731df0e` "Initial commit" adds **131 files / 31,796 lines** at once [R].
- `PROJECT.md:150` has a verification-ledger entry "C6 acceptance verification (2026-12-11)" [S].
- `Person-A-Execution-Engine.md:8` records "Team decisions (agreed 6 Dec)". Planning before the hack is allowed.
- `AGENTS.md:5` says the A/B engine "already exists according to the team" [S].
- `CHECKPOINT_V0.1.0.md` describes a frozen `v0.1.0` engine built from separate member branches. `PROJECT.md:5` and `REAL_WORLD_VALIDATION_REPORT.md:7` link PR #5 in a different repository (`MajorUnfazed/outoforder`) [S].

These suggest substantial development happened elsewhere before the repo was created, and possibly before the window. Timestamps alone cannot establish when code was written, and I am **not** concluding a violation. A panelist reading the same history may reasonably ask. Have an explanation ready (when was the engine started; what was built inside the window), and do not conceal the history.

**Weights note.** The participant guidelines PDF lists 31.25 / 25 / 25 / 18.75, while the website and Unstop list 30 / 25 / 25 / 20. I scored with 30 / 25 / 25 / 20 as instructed. Using the PDF's weights gives about 69 as well.

---

## D. Official scoring table

| Official criterion | Maximum | Awarded | Main deductions |
|---|---:|---:|---|
| Working, deployed demo | 30 | **22** | No functional live deployment; broken Docker command on landing page; release workflow failed; stale README |
| Impact | 25 | **15** | Real problem but narrow validated scope; real-world validation is one guided, known defect; export is demo-only; unassisted recall 21% |
| Technical depth | 25 | **19.5** | Strong, coherent engine; but demo-bound semantic oracles, self-authored benchmark, unexecuted research code |
| Presentation | 20 | **12.5** | Video omits two of three demo bugs and the regression test; weak competitor framing; narration unverified |
| **Total** | **100** | **69** | |

Range **62–76**. The spread comes from: whether judges accept npm/Docker as "deployed" (±4), the unseen audio narration (±3), and the provenance question (not scored here, but it could change the outcome).
Conditional score (not current): about **78–82**, if you add a hosted, working demo, fix the install commands, and the provenance is explained satisfactorily.

---

## E. Detailed criterion-by-criterion assessment

### E1. Working, deployed demo — 22 / 30

| Subcriterion | Max | Awarded |
|---|---:|---:|
| End-to-end functionality | 10 | 8 |
| Deployment and installation experience | 6 | 3 |
| Demonstrated reliability and reproducibility | 6 | 5 |
| Dashboard usability and evidence presentation | 5 | 4 |
| First-run robustness and error handling | 3 | 2 |

**End-to-end functionality (8/10).** In your recording, a scan of `http://127.0.0.1:5173/shop` runs from the dashboard and produces "Confirmed bugs 2" (one HIGH `unhandled-failure`, one UNSCORED `race-reorder`), each "3/3 reproduced", with baseline-vs-failing DOM and visible text, screenshots and a request timeline [R, observed in recording]. The report separates confirmed, suspected (0) and unclassified (0), and reports coverage honestly ("Functional workflow — inconclusive, no declared outcome"). Deductions:
- The race finding is detected through a **declared binding**: the report says "Assisted: declarative semantic bindings supplied to the engine", and the binding is Paper & Grain-specific (`src/cli.ts:43`, rule `input-output-binding:demo-shop-search-results`).
- Only 1 of the 3 intended bugs (stale search) plus a search-timeout variant appear in the recording. Checkout duplicate and stuck order history were not shown.
- The HIGH finding's regression export is **Unavailable** ("History demo contract or targeted failure evidence is incomplete"), because the exporter supports only three fixed demo contracts (`dashboard/src/features/report/export.ts:17-20, 42-50, 89-97, 116-129`) [S].

**Deployment and installation (3/6).**
- [R] `npm view outoforder` → `1.0.0`, dist-tag `latest`. A clean install into a scratch directory on Node 24 succeeded in 27 s, and `outoforder --help` lists `setup`, `dashboard`, `demo`, `init`, `scan`, `a11y`.
- [R] `docker manifest inspect ghcr.io/out-of-order-riu/outoforder:1.0.0` and `:latest` return identical `linux/amd64` manifests without login (public).
- [R] I ran the locally built image: container reported `healthy`, runs as uid 1000 (non-root), Node 24.24, serves the dashboard (`<title>OutOfOrder | Scan reports</title>`). A cross-origin POST returned 403 "Invalid host or origin", and a scan of `http://example.com/` returned 400 "Only loopback HTTP targets are enabled for live scans" [S: `dashboard/server/bridge.mjs:82-91, 266-269`]. My test container and volume were removed.
- Deductions:
  - **The landing page's Docker command is `docker run … outoforder:test`.** That image exists only after a local build, so any fresh user gets "pull access denied" [R: you hit this]. (`docs/distribution.md:19-20` builds the image first, so it is correct there.) The README's registry path (`ghcr.io/out-of-order-riu/outoforder:latest`) points at a public manifest [R], but I ran the locally built image rather than pulling it, and the README text still calls the registry "pending".
  - The tag-triggered **`Distribution release` run failed** at "Check ownership and publish or verify identical npm bytes" (`jq: error: Cannot index array with string "latest"`); image-push and release jobs were skipped [R: `gh run view 49075583025`]. The release `v1.0.0` has no assets. The registry artifacts exist, but the automated pipeline that should have produced them is red, so the publication state is inconsistent.
  - The package requires Node ≥ 24; default Node on common machines is older.
  - The Docker image scans only its own bundled demo. `docs/distribution.md:31` says "No forwarding to host services".
  - Port 5174 is fixed. Remapping the host port makes the bridge reject requests (I hit this: HTTP 403).

**Reproducibility (5/6).** Findings were reproduced 3/3 in the recording. Test results (section F): lint and typecheck clean, dashboard 63/63, demo 22/22, browser 17 pass / 0 fail / 8 skip, root suite 230/230, and GitHub's `Functional checks` workflow was green on the evaluated commit [R]. Deduction: 8 browser tests are skipped, because they need saved bundles that are not in a clean checkout.

**Dashboard usability (4/5).** Strong: confirmed/suspected separation, explicit coverage statements, baseline-vs-failing diff, inversion-aware timeline. Weaker: the first thing a user sees on a report is a "Review discovered checks" form that asks for synthetic input and expected text, and for the demo it says "Reliability unavailable"; a new user will not know what to enter. The default preset is "Standard", while the demo bugs need a different preset.

**First-run robustness (2/3).** Good: clear 503 messages when AI keys are missing (`dashboard/server/ai.mjs:40-43`, `adaption.mjs:170`), strict input validation, bridge errors surfaced. Weak: Node 24 requirement, the broken Docker command, stale README, fixed port.

### E2. Impact — 15 / 25

| Subcriterion | Max | Awarded |
|---|---:|---:|
| Importance and relevance of the problem | 7 | 5 |
| Differentiation from existing approaches | 6 | 4 |
| Practical developer value | 6 | 3 |
| Adoption potential and applicability | 6 | 3 |

- **Problem (5/7).** Timing-dependent UI bugs (stale results, duplicate submits, spinners that never clear) are real and under-tested. The deck links the problem to UPI transaction volume, a figure I cannot verify [A] and which is only loosely connected to the tool. The guidelines ask for "a real problem for real users in India; clear who it's for". The deck never says who the user is beyond "developers and QA teams".
- **Differentiation (4/6).** Slide 2 compares against Selenium, Cypress, JMeter and k6. That omits the closest alternatives: Playwright's own request interception (`page.route`), network-fault proxies such as Toxiproxy, and chaos or fault-injection tools. The product's real differentiators are DAG-valid response reordering, automatic discovery of candidate journeys, baseline-noise masking, 3/3 confirmation and evidence-bound reporting. Those are not clearly communicated against the right competitors. I make no claim that no competing tool exists.
- **Practical value (3/6).**
  - Demonstrated: reproducible evidence and a coding-agent brief.
  - Not demonstrated on unfamiliar apps. `MEALIE_MILESTONE.md:3` states "**Developer-guided** detection confirmed the **historical** stale search defect on v3.31.0… Automatic discovery remains unvalidated for this workflow". It needed a developer-written workflow, a declared binding, a warm-up step and a fixed browser date. That is guided reproduction of a known defect, not autonomous discovery of an unknown one.
  - `REAL_WORLD_VALIDATION_REPORT.md:5` records that an earlier automatic Mealie scan ended with "95 executions, 63 inconclusive… zero confirmed or suspected findings". Later commits address this, but the evidence of improvement is the guided case above.
  - The regression export (the feature developers would value most) works only for three demo contracts.
- **Adoption (3/6).** Loopback-only by design, Node 24 / Docker, no CI integration yet (the deck lists it as future work), authenticated flows only via saved storage state. Plausible potential impact is real; demonstrated impact beyond the demo is limited.

Impact classification: *demonstrated* = demo shop; *plausible* = developer-guided checks on other local apps; *speculative* = CI use and autonomous discovery.

### E3. Technical depth — 19.5 / 25

| Subcriterion | Max | Awarded |
|---|---:|---:|
| Core detection architecture and algorithms | 8 | 6 |
| Correctness and evidence methodology | 6 | 5 |
| Engineering quality and integration | 5 | 4 |
| Testing and validation quality | 4 | 3 |
| Meaningful AI integration | 2 | 1.5 |

- **Architecture (6/8).** About 7.5k lines in `src/detect/` and 2.8k in `src/engine/` [S]. Genuine contributions: a request dependency graph used to produce only DAG-valid delivery reorderings (`src/detect/dependencyGraph.ts`), noise masking across baseline runs (`noiseMask.ts`), request-identity assignment so schedules replay against the same requests (`requestIdentity.ts`), failure minimization (`minimizer.ts`), strategy comparison with risk-guided and adaptive exploration (`fuzzer.ts`, `adaptive.ts`), and a scope verifier (`src/engine/scope.ts`). Inherited: browser control, interception and accessibility rules come from Playwright and axe-core. Deductions: `compoundPlanner.ts:10` is labelled "PROPOSED RESEARCH EXTENSION… real execution remains pending", so it is not active behavior; the stale-search detection depends on a demo-supplied binding; `engine.ts` (2,107 lines) and `compare.ts` (1,124) are large, which raises maintenance risk.
- **Correctness and evidence methodology (5/6).** Findings are classed confirmed / suspected / unclassified; only rule-backed, repeatedly reproduced ones are scored. Inconclusive runs are reported as inconclusive rather than clean. The project's own reports are unusually candid about limits. Deduction: confirmation of semantic races requires developer-declared oracles.
- **Engineering (4/5).** `eslint` and `tsc --noEmit` pass [R]. The bridge restricts hosts and origins, uses fixed commands with argument arrays and `shell: false` (`bridge.mjs:325, 395`), accepts only loopback targets, and the container runs as a non-root user [R]. No API keys in tracked files or history (`git log -S'gsk_'` found 0; `.env` is git-ignored) [R]. Deductions: the failed release job, the demo-only exporter, and a repository root with about 29 Markdown files, most of them internal reports, that obscure the project for a first-time visitor.
- **Testing (3/4).** 30 root test files, about 6,300 lines of tests, plus dashboard unit, browser and demo suites, and CI that also runs a distribution smoke script. Deductions: RaceBench uses 34 self-authored scenarios, so its numbers measure the engine against the authors' own ground truth, not independent apps. Its own Track A shows **21.1% confirmed recall** (4/19) without semantic contracts, versus 100% (19/19) with them. Differences between strategies are modest (676 vs 687 total runs for adaptive vs risk-guided). Eight browser tests skip in a clean checkout.
- **AI (1.5/2).**
  - **Adaption planner** (`dashboard/server/adaption.mjs`): priorities are chosen deterministically from report coverage evidence; the prompt forbids verdicts and scan claims; responses are schema- and rule-validated; the API key and untrusted context are screened; consent preview exists. This is a thoughtful integration. It uses Adaption as a hosted LLM (Responses API), not a model trained on project data.
  - **Groq** (`ai.mjs`): sends finding summaries and asks a model to group findings and label them "likely-real / likely-noise / unclear". Useful for plain-English explanation, but a thin wrapper. A "likely-noise" label on an engine-confirmed finding could mislead.
  - Neither integration confirms defects. The deterministic core works without keys (graceful 503; unit and browser tests cover rejection paths) [S/R]. The recording shows Groq output ("Used 1,590 tokens"); I did not see an Adaption result in the sampled frames [B]. Live Adaption calls were not verified (no credentials); unit tests use a mocked `fetch` [S].

### E4. Presentation — 12.5 / 20

| Subcriterion | Max | Awarded |
|---|---:|---:|
| Problem statement and storytelling | 5 | 3 |
| Demonstration clarity and credibility | 6 | 3.5 |
| Communication of technical differentiation | 4 | 3 |
| Visual polish | 3 | 2 |
| Memorability and completeness | 2 | 1 |

- **Storytelling (3/5).** The deck is concise (7 slides) and the "what makes us unique" line ("…without depending on AI for test verdicts") is good. The opening statistic is only loosely tied to the product, and the competitor list misses the nearest alternatives.
- **Demo (3.5/6).** What the video does well: it is a real scan on a real fixture, shows the confirmed-bug count, baseline-versus-failing diff, screenshots, timeline, the coding-agent export, Groq insights and the planner panel. Weaknesses: it opens on a form ("Review discovered checks") that a viewer cannot interpret; it shows no hosted deployment; the duplicate-checkout and stuck-history demos and the red/green regression test are absent; the Adaption output is not visible in the frames I sampled. Narration [B].
- **Differentiation (3/4).** Deck slide 3 states the confirmed-versus-suspected principle; the video does not explain it aloud as far as I can tell [B].
- **Polish (2/3).** Dashboard and landing page are visually consistent. The landing page has the broken Docker command.
- **Completeness (1/2).** All four artifacts exist (repo, video, deck, link), but the "live link" does not run the product.

---

## F. Independent verification results

All with Node 24.15.0 unless stated. [R] = I ran it.

| Command / check | Result |
|---|---|
| `npm run lint` | **Pass**, no output [R] |
| `npm run typecheck` | **Pass** [R] |
| `npm test -- --no-file-parallelism` (root, vitest 3.2.7) | **30 / 30 files, 230 / 230 tests pass**, 0 fail, 0 skip, 639 s [R] |
| `npm --prefix dashboard test` | **63 / 63 pass**, 0 fail, 0 skip [R] |
| `npm --prefix demo-app test` | **22 / 22 pass**, 0 fail [R] |
| `npm --prefix dashboard run test:browser` | **17 pass, 0 fail, 8 skip** (saved React/checkout/milestone bundles not in a clean checkout) [R] |
| Published npm package, clean install + `--help` | **Pass** [R] |
| GHCR image `1.0.0` / `latest` manifests | Public, identical, `linux/amd64` [R] |
| Local image run: health, non-root, bridge host/origin/target refusal | **Pass** [R]; used host port 15174 with a forced Host header |
| GitHub `Functional checks` on `0335189` (push) | **success** (includes lint, typecheck, build, root tests, dashboard and browser tests, demo tests, `scripts/distribution.sh`) [R via `gh run`] |
| GitHub `Distribution release` for tag `v1.0.0` | **failure** at npm publish-verify step; test and verify jobs inside it passed; image push and release jobs skipped [R via `gh run view 49075583025`] |
| An earlier `Functional checks` push run (PR #7 merge, `4b584b0`) | failure, later runs green [R via `gh run list`] |

Not run: `npm run build`, `scripts/distribution.sh`, `dashboard/test/latest-query.mjs`, `hash-route-cli.mjs`, `test/review-live.mjs` (they spawn real scans on shared ports or overwrite built output); live Groq and Adaption API calls. Environment: default Node 22 is below the declared engine range.

---

## G. Sponsor-track assessment (unofficial, not added to the 100)

**Best Use of Adaption — 6.5 / 10.**
- Integrated and functional in code: yes [S]. The Adaptive QA Planner is a distinct feature, consumes real report-derived coverage evidence, ranks priorities deterministically, and validates and constrains model output.
- Distinct and valuable purpose: moderately. It proposes manual QA checks for unevaluated areas; it does not find bugs, and it appears only behind an optional panel.
- Technical thoughtfulness: high (privacy screening, consent preview, response validation, fixed categories).
- Demonstrated: weak. The video panel is shown but I did not see an Adaption result in the sampled frames [B]. The deck describes it in one bullet.
- Product better because of Adaption: modestly. It uses Adaption as a hosted response API; it does not use Adaption's custom-model training angle.

**Best Build with OxCode — eligibility not demonstrated.** No mention of OxCode in commit messages, trailers or tracked files [R]. History shows 7 commits with a `Claude Sonnet 5.5` co-author trailer and a branch named `codex/distribution`. Do not claim eligibility without genuine OxCode-agent commits, and do not alter history.

---

## H. Competitive verdict

- **Genuinely competitive:** a real engine with a defensible method, honest scoping, a published package and image, and a clean visual product.
- **Strongest differentiator:** it reports only reproduced, rule-backed findings, and separates confirmed from suspected, so it avoids the false-positive flood that sinks most automated QA tools.
- **Weakest criterion:** Working, deployed demo. A judge opening the link cannot run the product.
- **What would make a skeptical judge reject it:** no runnable live link (the organizers' stated "one rule"); an unexplained 31.8k-line initial import; the stale-search demo needing a demo-specific binding; the headline export working only on the bundled demo.
- **Convincing beyond the prepared demo?** Partly. The Mealie milestone is honest but guided and about a known defect.
- **Is the sophistication visible to non-specialists?** Not enough. The video shows results; the mechanism (reordering responses, confirming 3/3) is not explained visually.
- **AI integrations stand out?** The planner is careful; Groq is generic. Neither is shown decisively.
- **What a strong competitor would do better:** ship a hosted, one-click demo with a pre-seeded buggy app, show red-to-green on camera, and name the nearest alternatives honestly.

| Outcome | Assessment |
|---|---|
| Semi-final | **Competitive**, provided the live-link and provenance questions do not disqualify it |
| Finalist | **Plausible** |
| Category win | **Unlikely** as submitted; plausible only after the blockers below are fixed |
| Best Use of Adaption | **Plausible** |

These are qualitative judgments. I have no information on competing submissions or historical scores.

---

## I. Prioritized improvement roadmap

Gains are conservative estimates, not promises.

**Mandatory submission blockers**
1. Host a working demo (any host). Options: a hosted dashboard plus bundled Paper & Grain demo with a fixed read-only scan, or a hosted copy of the demo shop plus a recorded-evidence viewer that loads a real saved report. Be explicit about what the hosted version does. *Effort: medium. Gain: up to +6 on criterion 1.*
2. Prepare a factual answer on provenance (what existed before the window, what was written inside it). *Effort: low. Not a score gain, but removes the biggest disqualification risk.*
3. Confirm the Unstop submission timestamp. *Effort: trivial.*

**Quick presentation improvements**
4. Fix the install commands: the landing page should use `ghcr.io/out-of-order-riu/outoforder:latest`. Update the stale README opening (`README.md:3-5`) and add a 3-line what / who / tech summary. *Effort: low. Gain: +1–2.*
5. Re-cut the video: open with the stale-search bug in the shop, then the scan, then the finding and the exported test. Skip the "Review discovered checks" form. Show checkout and orders results. Add narration. *Effort: low. Gain: +2–3.*
6. Replace or remove the UPI statistic; name Playwright interception and Toxiproxy-style tools as the real alternatives. *Effort: low. Gain: +1.*

**High-value product improvements**
7. Fix the `jq` error in the release workflow's verify branch and attach release assets. *Effort: low. Gain: credibility.*
8. Make the exporter produce a generic test for at least one non-demo contract. *Effort: medium–high. Gain: +1–2 on Impact.*

**Semi-final refinement period (until 17 Dec 22:00 IST)**
9. One more independent real-app validation without a pre-written workflow, reported honestly even if partial.
10. Put the internal reports under `docs/` so the repo root is readable.

**Avoid**
- More detection strategies or new benchmark tables. They add depth that judges won't see.
- Claiming autonomous discovery of unknown bugs on Mealie.
- Adding AI features before the live demo exists.

---

## J. Final judgment

- **Current evidence-supported score: 69 / 100.**
- **Uncertainty range: 62–76.**
- **Submission compliance:** repo, theme and open-source rules pass. Functional live deployment **fails**. README is partial. Code-written-in-window and on-time submission are **unverified**. No official numeric penalty is implied.
- **Strongest differentiator:** evidence-first, rule-backed reporting of timing bugs, with honest separation of confirmed and suspected findings.
- **Biggest weakness:** there is no live, runnable demo, on the criterion worth the most.
- **Single most valuable remaining improvement:** a hosted, working demo that a judge can open and use in under a minute.
- **Shortlist?** Yes, tentatively. The engineering is stronger than most hackathon developer tools, and the candor about limits builds trust. The shortlist is conditional on the provenance explanation and on the live-link gap not being treated as disqualifying by the panel.
