# CI-LEAN-1: PR pushes run related tests only; the full required checks run once in the merge queue

Ruling CI-LEAN-1 (owner, 2026-11-30): PR pushes run AFFECTED tests + cheap checks; the FULL required checks run ONCE in `merge_group` on
latest main; red main blocks every merge except its fix; the full suite runs nightly. Goal: fewer job-minutes per PR push and shorter
queue waits, without anything reaching main that the full checks would have caught.

## 1. Measured state (origin/main, 2026-11-30; `gh api .../actions/runs/<id>/jobs`, successful jobs only)

Basis: last 14 completed `CI` runs on `pull_request`, 8 `merge_group`, 8 `push` (main); 6 recent runs each of the other PR workflows.
Medians are per job; "job-min/run" is the sum of job durations per run (queue wait excluded, shown separately).

| job                                            | runs on PR?                                                    | runs in merge_group?                     | median min | queue wait (PR) | required check name                                                 |
| ---------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------- | ---------- | --------------- | ------------------------------------------------------------------- |
| Unit shard n/m (affected)                      | yes, when code changed (1 shard, or 3 when `all`)              | no (Unit shard n/3 + Unit Tests instead) | 10.0       | 19.8            | no (`Unit Tests (affected)` aggregate, PR-only, not in the ruleset) |
| Integration Tests (shard n/2)                  | only when `ci-affected` selects integration                    | yes (full) 10.0                          | 3.0        | 20.6            | no                                                                  |
| API Worker boots on workerd                    | always reports; boots unless every file is docs/other-app/test | yes 3.4                                  | 3.8        | 24.9            | YES (ruleset)                                                       |
| Type Check / Lint                              | affected workspaces                                            | no (full lane has Build)                 | 2.7 / 1.4  | 13 / 12         | no                                                                  |
| Worker dry-run (api/web/orders)                | only when a Worker's own config changed                        | yes (marketing, scope-gated)             | 2.2        | 25              | no                                                                  |
| Integration on local workerd                   | only when a Worker changed                                     | yes 1.7                                  | 2.1        | 20              | no                                                                  |
| Repo guards                                    | always                                                         | yes 1.0                                  | 1.0        | 13.9            | YES (ruleset)                                                       |
| App build (web/admin/docs)                     | affected build apps                                            | no (Build instead)                       | 2.1        | 16              | no                                                                  |
| Detect affected workspaces / Tested tree check | always (seconds)                                               | tested-tree yes                          | 0.3        | 11.5            | no                                                                  |
| Merge queue gate                               | always (stub success on PR)                                    | yes, needs every full-lane job           | 0.1 / 0.2  | 11.6            | YES (ruleset)                                                       |

Merge group (full lane, 84.3 job-min per run): Unit shards 23.7, Integration shards 19.2, Builder E2E shards 15.8, Build 9.7, API boot 3.7,
dry-run 2.4, E2E 2.3, workerd integration 1.8, Unit Tests 1.6, Orphan 1.3, Security 1.3, guards 1.1. Push to main: 0.9 job-min (tested-tree
skips the heavy jobs because the merge group proved the tree). Other PR workflows per push (job-min): gitleaks 0.2, blast-radius 0.3,
deploy-change-label 0.3, PR quality 1.6 (queue wait 45 min), AI review 1.4.

Per PR push before: CI 13.5 + other workflows ~3.8 = ~17.3 job-min by the medians above. The median understates the tail: in a sample of 56
PR CI runs that started a unit job, 32 ran `Unit shard i/3` (the whole suite, 3 sharded jobs of ~8-10 min each, ~27 job-min) and 24 ran one shard
(10-16 min); 33 of the last 60 PR CI runs ended `cancelled` (superseded pushes), so a large part of the spend is partial runs. Queue wait on a PR
is 12-25 min per job vs 3-9 in the queue: the org's 20 hosted slots are the limit, and every extra job pays that wait.

What is ALREADY lean on PRs (earlier rulings PR-CI-CHEAP-1, CI-SLIM-1, MQ-SCOPE-1): affected lint/typecheck/builds, integration only when selected,
Worker dry-run/workerd integration only when a Worker changed, API boot skipped for docs/other-app/test PRs, concurrency cancel-in-progress for PR refs
(never for merge_group or main). Required contexts (ruleset `main-protection`, id 27867138): `Repo guards`, `API Worker boots on workerd`,
`Merge queue gate`. Merge queue ruleset 27480470: ALLGREEN, build concurrency 4, 120 min check timeout.

## 2. The remaining waste and the decision per job

The heaviest PR job is the unit run. `ci-affected.mjs` always adds `tests/unit` (1,678 pin files) for any code change, and a change under
`packages/shared` or `packages/database` or any root file marks `all` and fans out to every workspace's tests on 3 shards. The queue re-runs all
of it. Decision:

| job                                                                                     | PR                                                                                                                                                     | merge_group                            | how the required name stays satisfiable                          |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- | ---------------------------------------------------------------- |
| Unit shard (affected)                                                                   | CHANGE: `vitest related` over the changed files + tests that import or text-reference them, one shard; falls closed to the old full affected-paths run | unchanged full (3 shards + Unit Tests) | `Unit Tests (affected)` aggregate unchanged (not in the ruleset) |
| Integration / workerd integration / dry-run / app build / lint / typecheck              | unchanged (already affected-only)                                                                                                                      | unchanged                              | n/a                                                              |
| API Worker boots on workerd                                                             | unchanged (already skips docs/other-app/test PRs at STEP level, job always reports)                                                                    | unchanged full                         | required, no job-level `if`                                      |
| Repo guards, gitleaks, blast-radius, deploy-change-label, PR quality, AI review, CodeQL | unchanged: keep (security and policy checks stay on PRs)                                                                                               | n/a                                    | n/a                                                              |
| Merge queue gate                                                                        | unchanged (PR: stub success; merge_group: full-lane verdict)                                                                                           | unchanged                              | required on both events                                          |

No path filter is added anywhere; no job is renamed or dropped; the ruleset's three contexts keep reporting on both events, so enqueueing keeps
working and `scripts/ci/merge-gate.sh` (which derives its required list from `.github/workflows`) sees the same names.

### 2.1 The unit selector (scripts/ci/pr-unit-select.mjs)

Runs in the `changes` job (already has full history and Node). `mode=related` selects the changed files plus every test file whose text contains a
changed path (full path, extensionless path, and the parent directory of a file 3+ levels deep: that catches directory-scanning pins); vitest follows
the import graph from the changed files to every test that reaches them. `mode=full` (the existing behaviour, 3 shards when `all`) for: any file
outside `apps|packages|tests|scripts|.github`, any `package.json`/lockfile/`tsconfig*`/`vitest*`/`*.config.*`, the prisma schema or migrations, an empty or
unreadable diff, a git error, or more than 400 referencing tests. The shard count drops to 1 in related mode (name, matrix and `UNIT_SHARDS` all follow `unit_mode`).

### 2.2 Concurrency

Already correct: `cancel-in-progress` only for `pull_request` (and a non-main manual dispatch); `merge_group` groups on its sha, main on its sha,
never cancelled. No change.

### 2.3 Red main blocks merges (enforcement status)

Today: notify-failure opens/updates one `ci-main-red` issue and pages Telegram; NOTHING consulted it, so a red main did not stop the drain. Merges
reach main only through the queue, so a red merge group is ejected rather than landed; main goes red only through bypass merges or flakes.
Minimal addition: `scripts/ci/merge-gate.sh` (the only sanctioned merge path, enqueue pinned to the verified head) refuses with exit 3 while an
issue labelled `ci-main-red` is open unless the PR carries label `fixes-main-red`; an unreadable state refuses with exit 2. Not covered: someone
enqueueing in the GitHub UI. A ruleset-level block would need a required check that reads the issue; out of scope (no ruleset edits).

### 2.4 Nightly full run

Already in place: `schedule` `17 1 * * 1-6` (full lane) and `17 1 * * 0` (full lane + mutation), on hosted runners. No change.

## 3. Expected saving

Measured basis: unit is the largest PR job (5.5 of 13.5 CI job-min per run at the median; ~27 job-min for the 57% of unit-running PRs that fan out to 3 shards).
Inferred (not measured on the new code): the related run keeps setup (~2.5 min: npm ci 45 s, Chromium 30 s, builds) plus ~1-2 min of tests, ~4 min total in one job,
vs 10-16 (1 shard) or ~27 (3 shards). That is roughly 6-12 job-min saved on a one-shard push and ~23 on a three-shard push, i.e. about a third to a half of the ~17
job-min a push costs by the medians, and two fewer concurrent hosted slots on the `all` pushes (fewer queue waits). Guard against over-reading: cancelled
partial runs are not in the medians, so the real saving per push is plausibly larger. After merge, re-measure with the same query over the next 14 PR runs.

## 4. Risks

- A PR author no longer learns pre-queue about a pin test that scans a directory by pattern without naming it (the parent-dir needle covers the common
  case). Such a break fails the merge group instead, ejecting that entry and re-running the entries behind it. Mitigations: `mode=full` fail-closed list, the
  400-test cap, and the existing `full-ci` label (money/auth/data/migration PRs run the full lane before merge). Watch queue ejections for two weeks; if
  more than ~1 in 15 entries is ejected for a unit failure the related run would have missed, widen the needles or add path classes to the fail-closed list.
- Security checks stay on PRs: gitleaks, `Repo guards` (branding, action pins, migration order), blast-radius, deploy-change-label, PR quality, AI review, CodeQL,
  the money/auth guards inside `tests/unit` that reference their files by path (selected by the text-reference needle). Nothing here removes or skips them.
- `pull_request_target` workflows (`ai-review.yml`, `pr-quality.yml`) are untouched. Rule kept: a `pull_request_target` job never checks out and executes PR code
  with secrets; this change adds no such job. The selector runs only under the plain `pull_request` event in `changes`, with the read-only token.
- Related mode does not run the status/accounts workerd suites differently: they still follow `all` as before.

## 5. Rollback

Revert this PR (one commit set: `ci.yml`, `scripts/ci/pr-unit-select.mjs`, `scripts/ci/merge-gate.sh`, docs, tests). Faster, without a revert: a PR carrying a root file change
already forces `mode=full`; for a hot fix set `MERGE_GATE_SKIP_RED_MAIN=1` for the red-main rule only.

## 6. Dry reasoning: which jobs run and which required contexts report

| scenario                    | jobs that run                                                                                                                                                              | required contexts reported                                              |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| PR touching only apps/admin | changes, tested-tree, guards, lint, typecheck, unit (related, 1 shard), app-build admin (+app-builds), api-workerd-smoke (steps skipped, reports), merge-queue-gate (stub) | Repo guards, API Worker boots on workerd, Merge queue gate: all success |
| PR touching packages/repo   | as above plus unit (related; was full `all` only for shared/database) , api boot runs (outside allowlist), workerd integration only if a Worker changed                    | all 3 success                                                           |
| docs-only PR                | changes, tested-tree, guards, api-workerd-smoke (skips steps), merge-queue-gate (unit/lint skipped: `code` false)                                                          | all 3 success                                                           |
| merge_group                 | tested-tree, guards, Build, Unit shards 1-3 + Unit Tests, Integration shards, E2E, Builder E2E, workerd jobs, orphan, security, merge-queue-gate (needs all)               | all 3 success only if the full lane is green                            |
