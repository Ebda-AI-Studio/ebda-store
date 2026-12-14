# Plans

Status lives in the program register (`Ebda-AI-Studio/business/ebda/EBDA-PROGRAM-REGISTER.md`, section 2). `docs/plans/` = open work only; `done/` = shipped (kept for history, never deleted).

A plan moves to `done/` when its register row is LIVE-VERIFIED, MERGED-NOT-VERIFIED-LIVE or DECIDED-NOT-TO-BUILD. Plans whose row is PARTIAL, OPEN-PR, NOT BUILT, IN BUILD or BLOCKED stay here. Plan checkboxes are not status.

## Adding a plan (PLANS-INDEX-1)

Create `docs/plans/<date>-<slug>.md` whose first line is a `# ` heading (the one-line summary); move it to `done/` later by moving the file. Nothing else: do NOT add a line to `docs/README.md`. This folder IS the plans index, like `docs/rulings/`: a hand-appended list in a shared file made every two open PRs conflict and the merge queue ejected them (store#1240, #1242). `tests/unit/rulings-index.test.ts` fails on a plan with no heading and on plan lines reappearing in `docs/README.md`.
