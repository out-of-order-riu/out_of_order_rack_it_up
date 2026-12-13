# Provenance statement: DRAFT for the team (internal, do not publish as is)

**Status: unresolved.** This file collects the verifiable facts and the questions a Rack It Up panelist is likely to ask about when the code was written. It deliberately contains **no explanation**: only the people who built the project know what happened. Fill every `[FILL IN]` with facts you can back up, delete the ones you cannot, and do not submit the final text until all team members agree it is accurate.

## The rule being checked

From the official participant guidelines (section 4, "Rules during the hack"):

> All project code must be written between Fri 11 Dec, 6 PM and Sun 13 Dec, 6 PM IST. Your repo's first commit must be after Fri 6 PM. Panelists check the commit history. [...] Ideas, sketches and designs made before the hack are fine; code is not. [...] Not allowed: submitting a project built before the hack [...]. This leads to disqualification.

Deadline note: the published end time is 13 Dec 18:00 IST. The team has been told it was extended to 22:00 IST. That extension is not in the official pages checked on 2026-12-13, so keep the organizers' message as evidence.

## Facts from this repository's git history

| Fact | Value |
|---|---|
| First commit (`a01ce28`, LICENSE only) | 2026-12-12 17:39 IST, after the window start |
| Second commit (`731df0e`, "Initial commit") | 2026-12-12 17:57 IST, 131 files, **31,796 lines added at once** |
| Commits after that import (`731df0e..HEAD`) | 52 commits; 7,092 lines added and 538 removed in non-merge commits |
| Authors after the import | MajorUnfazed 43 commits, sundar-0311 9 commits |
| Commit dates | 16 commits on 12 Dec, 38 on 13 Dec (IST) |
| Tags in this repo | `v1.0.0` only |

The import commit has no history behind it, so git alone cannot show when its contents were written or by whom. Commit timestamps cannot establish authorship time.

## Facts from the project's own documents

| Document | What it says |
|---|---|
| `PROJECT.md:150` | Verification ledger entry titled "C6 acceptance verification (2026-12-11)" |
| `Person-A-Execution-Engine.md:8` | "Team decisions (agreed 6 Dec)" (planning before the window is allowed) |
| `AGENTS.md:5` | Says the A/B execution and detection engine "already exists according to the team" |
| `CHECKPOINT_V0.1.0.md:6` | Describes a frozen `v0.1.0` engine built from separate member branches |
| `PROJECT.md:5`, `REAL_WORLD_VALIDATION_REPORT.md:7` | Link PR #5 in a different repository (`MajorUnfazed/outoforder`) |

The `v0.1.0` and `v0.2.0` tags the documents mention are not in this repository.

A reader can reasonably conclude that substantial engine work existed before this repository was created. Whether that was before 11 Dec 18:00 IST is the open question.

## Questions the team must answer honestly

1. Where did the code in `731df0e` live before it was committed here (repository name, visibility, owner)? `[FILL IN]`
2. When was the first line of the engine written? When was that repository created? `[FILL IN: date and time, with a link or screenshot that shows it]`
3. What had been written **before** Fri 11 Dec 18:00 IST, and what was written **after**? Be specific about modules (execution engine, detection engine, dashboard, demo app, benchmarks). `[FILL IN]`
4. What was built inside the window that a panelist can verify in this repository? The 52 post-import commits are the visible record. They include the AI analysis panel, guided QA, general-coverage work, the Adaption planner and npm/Docker distribution. `[FILL IN: confirm each, in your own words]`
5. Does the `C6 acceptance verification (2026-12-11)` entry record work done before or after 18:00 IST that day? `[FILL IN]`
6. Were AI coding agents used? Which ones? (Allowed by the rules; a few commits carry a `Claude` co-author trailer, one branch is named `codex/…`.) `[FILL IN]`
7. Were the organizers told about the earlier repository or the pre-hack planning? `[FILL IN: yes/no, and keep any message]`

## Suggested structure for a disclosure (fill in, do not copy blindly)

> OutOfOrder grew out of work we planned before the hackathon. We agreed the scope and split on `[date]`. Code for `[components]` was started on `[date]` in `[repository]`. During the hackathon window (11 Dec 18:00 – 13 Dec IST) we wrote `[components]`, including `[list with commit references]`. This repository was created on 12 Dec at 17:39 IST and the earlier work was imported in one commit because `[reason]`.

Only keep sentences that are true. If something was built before the window, say so plainly. A panelist who finds an omission will weigh it far more heavily than the fact itself.

## What not to do

- Do not rewrite, squash or delete history, and do not backdate commits.
- Do not remove or reword `PROJECT.md`, `AGENTS.md` or the checkpoint documents to hide dates.
- Do not claim the OxCode sponsor track. The history has no OxCode commits, so eligibility is not demonstrated.
- Do not state that all code was written in the window unless every team member can confirm it.

## Status

| Item | Status |
|---|---|
| Code written inside the window | **Unverified** |
| Submitted before the deadline | **Unverified** (needs the Unstop timestamp and the written extension) |
| OxCode eligibility | **Not demonstrated** |
