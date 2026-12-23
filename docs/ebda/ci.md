# Ebda CI: lanes and the minutes budget

The `Ebda-AI-Studio` org is on **GitHub Enterprise: 50,000 GitHub-hosted Actions minutes per month** (the old
"GitHub Free, 2,000 minutes" premise is stale since 2026-11-05). Ruling CI-FULL-MAIN-1 (2026-11-10): pull requests
stay fast (lint, typecheck and unit tests for the paths that changed, plus the guards and the workerd boot smoke),
and **main always carries a recent full run**: every push to main, a nightly cron and the Sunday cron run the full
lane (build, integration, the whole workerd suite, e2e, audit), mutation on Sundays. A red full lane on main opens
or updates ONE GitHub issue labelled `ci-main-red` (plus the Telegram alert); the next green full run closes it.
Every `runs-on` reads `vars.EBDA_RUNS_ON` and falls back to hosted `ubuntu-24.04`
(`tests/unit/workflow-hosted-runners-only.test.ts`); schedules run whether or not that variable is set (the
CI-HOSTED-1 scheduled no-op is retired).

> **Integration on pull requests (2026-10-25, #227).** The integration tier is still a main-lane job, but a PR now runs it
> when `scripts/ci-affected.mjs` selects it: a changed `tests/integration/*.test.ts` runs that file; a changed file under
> `apps/api/src` runs the integration tests that import it (the services/routes/middleware they cover); a changed shared
> fixture/helper or anything under `packages/database` runs the whole tier. Outputs `integration` and `integration_paths`
> feed the `Integration Tests` job's `if` and its vitest targets. #227 merged four edited integration tests that never ran.

## Ruling PR-CI-CHEAP-1 (2026-11-14): PRs pay for what they touch

Measured: ~11 approved PRs queued behind two heavy Mac runners. Changes (all in `ci.yml`):

- **PR unit tests are ONE job when the affected set is narrow** (`Unit shard 1/1 (affected)`): the setup (npm ci, builds, Chromium,
  heavy lock) was paid three times for a few minutes of tests. When `ci-affected.mjs` reports `all` (root config, packages/shared or
  packages/database changed = the whole suite) the same job keeps 3 shards (`Unit shard i/3 (affected)`). The total comes from
  `changes.outputs.all` (`UNIT_SHARDS`), never a literal. Main/nightly keep the 3 coverage shards (`test-unit-shard`). Check name
  `Unit Tests (affected)` unchanged.
- **UNIT-SHARDS-1: the shard count follows the selection.** `pr-unit-select.mjs` prints `unit_shards`: a `full` run is always 3 shards
  (401 or 939 referencing tests run the same paths); a related run counts the referencing tests plus the repo-wide guards and uses 1 shard
  under 600, 2 from 600, 3 from 800 (`vitest related` also follows the import graph, so a run can be larger than the count; the failure
  mode of an undercount is a slow red job, never a false green). Measured on one runner: 337 files 526 s (85 referencing + 53 repo-wide),
  638 to 939 referencing tests 1801 to 2638 s (job limit 45 min); three shards of the full suite 12 to 17 min. The unit job name, matrix
  and `UNIT_SHARDS` and the `unit-gate` roll-up read the same expression; the roll-up counts passed `Unit shard i/N` jobs (4 tries) and
  fails if one is missing.
- **REPO-WIDE-GUARDS-2: every repo-scanning unit test is listed.** A new one carries its own line `// @repo-wide-guard` or
  `// @repo-wide-slow <seconds> s: why` (GUARD-MARKS-1222, `scripts/ci/guard-marks.mjs`: no shared file, so PRs do not collide); the
  older entries of `tests/repo-wide-guards.txt` and `tests/repo-wide-slow.txt` still count
  (`repo-scanning-guards-listed.test.ts` fails otherwise). A code PR runs all of them (about 65 s of test time on the Mac, 2 workers; the
  unit step of the PR that added them took 287 s on a hosted runner). **A docs-only PR runs only the core entries** (above the marker line
  in the list: the set main ran before, with the narrow scanners, about 53 files) in the `Repo guards` job, not the 350.
- **Lint and Type Check run on the light runner** (`EBDA_LIGHT_RUNS_ON`, GitHub Linux): no workerd or macOS need.
- **`API Worker boots on workerd` (merge-gate REQUIRED) is a fast pass only when it provably cannot matter.** The job keeps no `if`
  (derived required list unchanged). Its first step runs `scripts/ci/api-smoke-scope.mjs` (node builtins only; checkout depth 2 = the merge commit's two parents): the boot is SKIPPED only when EVERY changed file is on a short allowlist (docs/**, \*.md, apps/{web,admin,marketing,help,
  docs,orders}/**, tests outside integration/workers). Anything else (package.json, lockfile, tsconfig, packages/**, wrangler, prisma,
  scripts/**, .github/\*\*, apps/api, an unknown path, an empty or unreadable diff) RUNS it. Every later step is gated on
  `steps.scope.outputs.run`. Pinned by `tests/unit/ci-api-smoke-scope.test.ts` (both directions, gating, no-node_modules imports).
  Push to main, nightly and dispatch always run it whole.
- Concurrency was already cancel-in-progress for PRs only (main gets a group per SHA, never cancelled).
- Unchanged: App build / Worker dry-run / workerd integration / Integration Tests are already gated on the affected outputs;
  the `full-ci` label still dispatches the full lane pre-merge.

Heavy-runner jobs per PR, COMPUTED (not measured runs) by running `scripts/ci-affected.mjs --files` on each PR's real file list and counting the jobs the workflow would start, before -> after: docs-only (#759) 1 -> 0 (+1 seconds-long skip pass);
api-only (#758) 8 -> 4; web-only (#722) 7 -> 2 (+1 skip pass).

## Ruling CI-LEAN-1 (2026-11-30): PR pushes run RELATED tests; the full required checks run once in the merge queue

Plan with the measurements: `docs/plans/2026-11-30-ci-lean-pr-checks.md`. The queue (`merge_group`) already ran the full lane on
latest main; the PR lane still ran all of `tests/unit` (1.6k cross-app pin files) on every code PR, and a `packages/shared` or
`packages/database` change fanned out to the whole suite on 3 shards. Now:

- **`scripts/ci/pr-unit-select.mjs`** (run in the `changes` job) picks, for `vitest related`, the changed source files plus every test
  file that references a changed path by text (pins read workflows/scripts/sources with fs, which the import graph cannot see:
  full path, extensionless path, parent dir of a file 3+ deep). One shard. It FAILS CLOSED to the previous full affected-paths run
  (`unit_mode=full`, 3 shards when `all`) for any root file, `package.json`/`tsconfig*`/`vitest*`/`*.config.*`, prisma schema or
  migration, an empty or unreadable diff, a git error, or more than 400 referencing tests. Check names are unchanged.
- **Red main blocks merges except its fix.** `scripts/ci/merge-gate.sh` refuses (exit 3) while an issue labelled `ci-main-red` is open,
  unless the PR carries the label `fixes-main-red`; an unreadable state refuses (exit 2). `MERGE_GATE_SKIP_RED_MAIN=1` bypasses it.
  Residual: a human enqueueing through the GitHub UI is not stopped by this (the merge-group run itself still is).
- Unchanged: `merge_group`, push-to-main and the nightly (every required check), the ruleset, runner variables, deploy workflows.

## Ruling CI-SLIM-1 (2026-11-12): 3 unit shards + an opt-in pre-merge full tier

Measured on the Mac (10 cores, 16 GB, load ~10.7, heavy jobs serialised by `heavy-lock.sh`): a code PR push runs 15-20 jobs;
the per-run sum of job durations on 5 recent PR runs was 2,847-3,976 s wall, of which 682-1,149 s was waiting for the
heavy lock, leaving **1,709-2,859 s (avg 2,303 s, 38 min) of real heavy-runner work**. The unit shards (6 + workerd extras
= 7 jobs) were 1,163-1,451 s of that (avg 1,278 s); every job repeats ~60 s of checkout + `npm-ci` + prisma/shared builds.

- **3 shards instead of 6 + 1.** `Unit shard i/3` (i = 1..3) in both the PR lane (`unit`) and the full lane (`test-unit-shard`);
  the workerd extras (editor matrix, status, accounts, prisma-lite DO) run as the tail of shard 3 (`!cancelled()`, so they
  still run when the vitest step failed). Setup is paid 3 times, not 7: about 4 x 60 s = **~4 min of heavy work and four
  lock turns saved per PR push**. Total vitest time is unchanged (same files), so this is an overhead cut, not a speed-up
  of the tests; shard 3 carries ~1 min more than 1 and 2. The blob reports are still `unit-blob-<n>`, merged by `Unit Tests`.
- **Pre-merge full tier, opt-in by label `full-ci`** (`.github/workflows/ci-full-pr.yml`). Adding the label (or pushing while
  it is on the PR) dispatches `ci.yml` (`workflow_dispatch`, the existing full lane) on the PR branch; the checks attach to
  the head sha, so `ops/merge-gate.sh` sees them and refuses on a failure. Use it for PRs that touch money, auth, data,
  migrations or anything the AI review marks `risky-path`, once, just before merge. A new full dispatch on the same branch
  cancels the previous one (`ci.yml` group `ci-full-<ref>`); a dispatch on a PR branch never pages Telegram and never opens
  `ci-main-red`. Mutation stays Sunday / manual.
  Why not automatic on `ai-review-passed`: that label is added with `GITHUB_TOKEN`, which raises no event, and one full run is
  ~7,200 s wall (measured: main runs 42990056432 and 43028985811, 7,297 s and 7,168 s) - with ~3,200 s per PR push the host
  cannot afford it as a default. Cost if wrong: a risky PR merged without `full-ci` is first proven by the push-to-main full run.
- **Required checks are unchanged**: `Repo guards`, `Detect affected workspaces`, `Unit Tests (affected)`, `App builds
(affected)`, `API Worker boots on workerd` (derived by `ops/merge-gate-required.mjs`). The full-tier checks are not
  required (they exist only when `full-ci` was used); `ci-full-pr.yml:dispatch` is a light job (pinned in
  `workflow-hosted-runners-only.test.ts`). The only renamed checks are the matrix names `Unit shard i/6` -> `Unit shard i/3` and
  `Unit workerd extras` (gone); neither is required or listed in the `ebda-main-protection` ruleset.
- **Concurrency**: PR runs were already one group per PR ref with cancel-in-progress; unchanged.

## The Mac runner (Ruling CI-MAC-RUNNER-1, 2026-11-11)

The org's 50,000 hosted minutes ran out on 2026-11-11 (ebda-store used 49,451) and paid add-ons are capped at $0, so
Ahmad chose to run CI on his Mac. **`EBDA_RUNS_ON='["self-hosted","ebda-mac"]'`** (repo variable on ebda-store,
ebda-whatsapp, ebda-foundation) routes every job to the org runners `ebda-mac-1` / `ebda-mac-2` (runner group
`ebda-mac`: those three private repos only, no public repos; org fork-PR workflows for private repos are off).
Delete the variable to go back to hosted `ubuntu-24.04`. Never the Umbra VM.

- **Runner install**: `~/actions-runner-ebda` and `~/actions-runner-ebda-2` (actions/runner v2.338.2, sha256 verified),
  launchd user agents `actions.runner.Ebda-AI-Studio.ebda-mac-{1,2}` (`./svc.sh status|stop|start` in each dir). Their
  `.path` is a clean Homebrew PATH (Homebrew bash 5 first: `/bin/bash` 3.2 breaks `"${arr[@]}"` under `set -u`); `.env` sets
  `PLAYWRIGHT_BROWSERS_PATH=~/.ebda-ci/ms-playwright`, a browser cache ONLY the runners use (never the Actions cache, never
  `~/Library/Caches/ms-playwright`: `playwright install` reads every install registered there, and one under `~/Desktop`
  made the launchd runner block on a macOS privacy prompt for 15+ min, 2026-11-11) and `EBDA_NM_STORE=~/.ebda-ci/node-modules` (the npm-ci-reuse store, shared by both runners). Two instances, not
  more: other orgs' runners on the same Mac count toward a host total of 3.
- **Ruling HOST-RUNNERS-2 (2026-11-11, supersedes the "3 runners per host" cap for Ebda)** - after the switch, 46 runs queued
  on two runners and 10-second label checks waited behind 30-minute suites. Two LIGHT runners were added:
  `~/actions-runner-ebda-light-{1,2}` (`ebda-mac-light-1/2`, label `ebda-mac-light` ONLY, no default labels, so a job
  asking for `["self-hosted","ebda-mac"]` never lands there). `EBDA_LIGHT_RUNS_ON='["ebda-mac-light"]'` routes the cheap jobs
  there: deploy-change label, PR quality (body + slop), blast-radius, gitleaks, AI review (classify / review / manual-pass / fork-gate),
  and CI `changes`, `guards`, `unit-gate`, `app-builds`. Their fallback chain is light var, then `EBDA_RUNS_ON`, then hosted
  `ubuntu-24.04`. None of them takes the heavy lock or a per-job database (pinned by
  `tests/unit/workflow-hosted-runners-only.test.ts`), so heavy work stays at one suite at a time on the two `ebda-mac`
  runners. Host at the time: 10 cores, 16 GB (63% free), 35 GB disk free; the light runners are APFS clones (~0 extra disk
  for binaries). Host total: 4 Ebda runners plus 2 of another org. Cost if wrong: light jobs that turn out heavy would compete with
  the heavy lane for CPU and RAM; the pinned light list is the place to move such a job back.
- **Databases**: macOS runners cannot start service containers, so `services:` images are `''` when `EBDA_RUNS_ON`
  names `ebda-mac` (the runner then skips the service). `scripts/ci/ci-services.sh up` gives the job its URLs
  (`CI_PG_URL`, `CI_PG_APP_URL`, `CI_REDIS_URL`): on Linux from the service ports; on the Mac a database of its own on the
  host's ONE Homebrew Postgres 17 + pgvector (shared with other repos), named `ebda_store_ci_<run>_<attempt>_<job>_<runner>`
  and dropped by `ci-services.sh down` (`if: always()`); `up` also drops this repo's CI databases older than 3 h. Redis is a
  logical DB reserved for Ebda CI on this host per runner instance (14 / 15; other tools use 0, 9, 11, 13). Host deviation: brew ships pgvector 0.8.7, CI's container pins 0.8.0.
- **Heavy jobs one at a time**: the test jobs bind fixed ports (API 4000, web 3000/3001, workerd 8811-8813) and take most of
  the 16 GB, so each heavy job (unit shards, integration, e2e, builder e2e, worker dry-run, workerd smoke/integration,
  mutation) holds the host-wide lock `~/.claude/locks/heavy-test.lock` (`scripts/ci/heavy-lock.sh`, the same file
  `host-lock.sh` uses for local suites) and releases it in its last `if: always()` step. Light jobs (changes, guards, lint,
  typecheck, app builds, gitleaks, blast-radius) run in parallel on the two runners.
- **Ruling CI-MAC-ROLE-1** - on the Mac the workflow never `ALTER`s the cluster-wide `ebda_app` role
  (`ci-services.sh app-login` only checks it can log in, NOT superuser, NOT bypassrls); the host's pg_hba is `trust` on
  localhost, so the password is not what authenticates. The integration suite's own `tests/helpers/app-role-login.ts` still
  sets the same `ci-only-app-pw` the local dev scripts use (no other repo on this host uses `ebda_app`; GCC uses `horse_app`).
  Cost if wrong: a different `ebda_app` password set by another tool on this host would be overwritten during an Ebda run.
- **Ruling CI-MAC-TZ-1** - `ci-services.sh up` runs `ALTER DATABASE <per-job db> SET timezone TO 'UTC'` on the Mac. The host cluster defaults to the
  Mac's zone (UTC+3) while the Linux container is UTC, and the pg adapter writes a Date as a UTC wall-clock string that the session
  zone then reads, so writes outside a tenant transaction (which pins UTC) shifted by the offset: staff-invite-seats fixtures expired in the
  past and every accept returned 400 (main red since the Mac cutover, #720). Only the per-job database is altered, never the shared cluster.
  Cost if wrong: a test that relies on a non-UTC session zone would see UTC on the Mac.
- **No docker on the Mac**: the trufflehog action runs in a container, so `Security Audit` runs it on Linux only and, on the Mac,
  the same release (v3.99.8) natively from `~/.ebda-ci/tools` (checksum re-verified each run, downloaded only on a miss). The AI
  review installs the claude CLI with `--ignore-scripts`, so it links the per-platform native binary itself. The checkout is depth 1, so a push
  deepens to `before` and scans exactly before..after (it fails rather than fall back to a whole-tree scan). Ruling
  CI-MAC-TRUFFLE-1: from the Mac, the `postgres://...@db.example.com` fixtures in `tests/unit/skins-preflight.test.ts`
  report as VERIFIED (main run 43112327669), so `.github/trufflehog-mac-exclude-paths.txt` skips exactly that file there.
  Postgres URLs trufflehog cannot verify are caught by gitleaks' `ebda-postgres-url-password` rule in `.gitleaks.toml`.
  The built-in gitleaks rules do not flag a Neon-shaped URL. The rule ignores loopback hosts, reserved example/test domains
  and placeholders. Both are pinned by `tests/unit/gitleaks-postgres-url-rule.test.ts`.
- **Runner security** - the Mac also runs the main-only deploy workflows, so it holds the Cloudflare deploy token while
  same-repo PR jobs run on the same machine. Deploy secrets live only in the `production` environment, which accepts
  deployments from `main` only (branch policy set 2026-11-11), so a PR-triggered job cannot read them even if a PR edits
  a workflow. Residuals: an org secret visible to all workflows (`CLAUDE_CODE_OAUTH_TOKEN`) is readable by any same-repo PR
  workflow, and a PR job can leave files on the host (node_modules store, npm cache) that a later main job reads.
- Fixed `/tmp` paths are banned in every workflow and in the AI review/audit scripts (`$RUNNER_TEMP` instead; the AI
  review's `CLAUDE_OUTPUT` and its CLI install live there, never `npm install --global`); gitleaks installs the darwin binary into
  `$RUNNER_TEMP/bin` without sudo. Pinned by `tests/unit/ci-lean-structure.test.ts` ("the Mac runner shape").

## Runner routing (Rulings PR-FALLBACK-HOSTED-1, NO-HOSTED-RUNNERS-1, HOST-RUNNERS-2)

The repo variables choose the machine: light jobs read `vars.EBDA_LIGHT_RUNS_ON || vars.EBDA_RUNS_ON`, heavy jobs `vars.EBDA_RUNS_ON`; both are
`["ubuntu-24.04"]` (read 2026-12-08). When they are missing, a workflow that runs on pull requests falls back to `["ubuntu-24.04"]`, every other one to
a Mac label (`["ebda-mac-light"]` light, `["self-hosted","ebda-mac"]` heavy). There is no per-PR label route: the old
`ci-umbra` label (Ruling CI-ROUTE-1) went with Umbra on 2026-11-14. No setup-node step uses the remote Actions cache; `~/.npm` is local on the runners.
`tests/unit/workflow-hosted-runners-only.test.ts` pins all of this.

## Lanes

| Trigger                     | Runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pull_request` to main      | `changes`, `guards` (migration order, action pins, client secret scan, no-Ebda Store-branding test, prettier on changed files), `lint`, `typecheck`, `unit` (affected paths), `worker-dry-run` (see below); plus gitleaks, blast-radius                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| push to `main`              | the FULL lane except mutation: `guards`, `build` (full lint, typecheck, format, build), `test-unit` (full, with coverage and the orphan-test step), `test-integration`, `api-workerd-smoke` (the whole `apps/api/workers-test` suite, route-sweep included; on a PR the same job runs the same whole suite (since 2026-12-01 `workers-test/full-lane-only.txt` is empty and `tests/unit/workers-test-lane.test.ts` pins it), so route-sweep gates every PR: serial, strict by default, per-request Postgres-reach assertion against `route-sweep-pg-allowlist.json`), `workerd-integration`, `test-e2e`, `builder-e2e`, `security`, `notify-failure`; a newer push cancels a superseded main run; plus gitleaks |
| nightly cron, Mon-Sat 01:17 | the full lane (same as a main push)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| weekly cron, Sun 01:17      | the full lane + `mutation`; semgrep at 01:47                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `workflow_dispatch`         | the full lane; mutation only if the `mutation` input is ticked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

`scripts/ci-affected.mjs` decides what a PR touches. A changed file maps to its
workspace plus every workspace that depends on it (from `package.json`); a
change to `packages/shared`, `packages/database` or any root config file means
all workspaces; docs-only changes select nothing; `tests/`, `scripts/` and
`.github/` run the unit tiers without per-app lint or typecheck.

`worker-dry-run` (`wrangler deploy --dry-run` on Node 22) runs only for a Worker
app whose deploy surface changed: its `package.json`, wrangler / next /
open-next config, Worker entry (for `apps/web` also every local module that
entry bundles: the two HTML edge caches, `edge-build-id.ts` and the rest of its
relative imports), or the root manifest, lockfile and `cf-*` scripts. It costs about 9 billed minutes per Next app (OpenNext build), so it
is not run for ordinary source edits. Apps without a wrangler config (apps/api
today) are skipped, not failed.
`apps/marketing` is the exception: a static export with no OpenNext build, it
dry-runs on any change under its `src/`, `public/` or `scripts/`, or to
`scripts/ci/marketing-perf-budget.{mjs,json}`, so its page-weight budget fails
the PR that grows it.

In the FULL lane (main push, nightly, dispatch) `worker-dry-run` always runs
for `marketing` alone, so the marketing page-weight budget
(`scripts/ci/marketing-perf-budget.mjs`) is measured on main and a red one
reaches `notify-failure`: it broke unseen on main on 2026-11-10 because only
PRs that touched marketing measured it (Ruling MKT-LEGAL-HTML-BUDGET-2).

### Main push runs the heavy suite (Ruling CI-FULL-MAIN-1)

Until 2026-11-10 a main push ran only the guards and the heavy tiers ran weekly, to fit 2,000 minutes. With the
`EBDA_RUNS_ON` variable unset the weekly run was a silent no-op (Ruling CI-HOSTED-1), so no full or e2e run passed
on main between at least 2026-10-27 and 2026-11-10. With 50,000 Enterprise minutes the full lane now runs on every
main push (one concurrency group, `cancel-in-progress`, so a burst of merges runs the newest commit only) and
nightly. Residual: a cancelled superseded main run also skips that commit's post-merge migration-order arm; the
newer commit's guards and every PR's own guard still check ordering.

## Minutes budget

Budget: **50,000 Actions minutes/month** (GitHub Enterprise on the `Ebda-AI-Studio` org; Linux 1x; private-repo
hosted runners are 2 vCPU).

**Full lane, measured** (run 42827770627, 2026-11-10, the first GREEN full run, hosted `ubuntu-24.04`, wall time
per job; jobs run in parallel after `build`, so the run takes about 34 minutes end to end while billing about 95):

| Job                       | Wall (measured)                                    | Billed (rounded up) |
| ------------------------- | -------------------------------------------------- | ------------------- |
| guards                    | 1m32s                                              | 2                   |
| security                  | 1m45s                                              | 2                   |
| api-workerd-smoke (whole) | 4m16s                                              | 5                   |
| workerd-integration       | 2m09s                                              | 3                   |
| build                     | 9m18s                                              | 10                  |
| test-unit                 | 20m05s (28m39s in the next green run, 42829048643) | 21-29               |
| test-integration          | 24m26s                                             | 25                  |
| orphan-tests (old job)    | 1m53s                                              | 2                   |
| test-e2e                  | 2m19s                                              | 3                   |
| builder-e2e               | 20m03s                                             | 21                  |
| notify-failure            | 0m03s                                              | 1                   |
| **Full lane**             |                                                    | **95**              |
| mutation (Sundays only)   | not measured                                       | 25 (old estimate)   |

Monthly arithmetic (estimates built on the measured per-run number):

| Item                                      | Calculation        | Minutes   |
| ----------------------------------------- | ------------------ | --------- |
| nightly Mon-Sat + Sunday full lane        | 30 x 95            | 2,850     |
| Sunday mutation                           | 4.3 x 25           | ~110      |
| full lane per main push, 60 merges/month  | 60 x 95            | 5,700     |
| full lane per main push, 351 merges/month | 351 x 95 (ceiling) | 33,345    |
| PR lane + deploys + other workflows       | measured           | see below |

Measured context: the org used **9,050 Actions minutes from 2026-11-05 to 2026-11-10** (billing usage API;
8,646 of them on ebda-store, 5,120 on 2026-11-09 alone), during the pre-launch merge burst of **351 merged PRs in
the 30 days to 2026-11-10**. So:

- At a post-launch pace of about 60 merges a month the new lanes add **about 8,700 minutes/month** on top of the PR
  lane and deploys: it fits with wide headroom.
- At the pre-launch burst rate the per-push full lane alone could reach **about 33,300/month** (ceiling: docs-only
  pushes skip the workflow, and a newer main push cancels the superseded run, so bursts of merges bill one run),
  which together with the PR lane can approach the 50,000 cap. Watch Settings, Billing, Actions usage weekly.
- Lever if usage trends past 40,000 by mid-month: move the per-push full lane to an hourly cron that runs only when
  main moved (keeps "a recent full run" within an hour), and keep the nightly. Do not drop the nightly.
- Artifacts (coverage, e2e results, 7-day retention) count against storage, not minutes.

## Making the workflows run at all

GitHub currently reports **zero workflows** on `whisky-11/ebda`. Workflows only
register when:

1. **Actions is enabled** on the repo (Settings, Actions, General: allow actions
   and reusable workflows; GitHub Free private repos have it on by default, but a
   fork or org policy can disable it).
2. **The default branch is `main`** and the workflow files are on it. Scheduled
   (`cron`) and `workflow_dispatch` runs only ever execute the default branch's
   copy, and the Actions tab lists a workflow only once its file exists there.
   Until the lean-CI commit is merged to `main`, nothing appears, and the nightly
   and Sunday runs cannot start.
3. After the first merge, add the PR checks you want required in branch
   protection: `Repo guards`, `Lint`, `Type Check`, `Unit Tests (affected)`,
   `Scan for leaked secrets`. Jobs skipped by `if:` report as skipped (passing),
   so a docs-only PR is not blocked.

Optional secrets: `TELEGRAM_BOT_TOKEN` and `TELEGRAM_ALERT_CHAT_ID` enable the
failure alerts on main and cron runs; without them the notify jobs skip.
`vars.OPENNEXT_CACHE` is read by the Worker dry-run, as in the deploy workflow.

- **Ruling HOST-RUNNERS-3** (2026-11-12) - the AI `review` job moves to the light runners. It is one CLI install plus one
  tool-less `claude -p --max-turns 1`, with no heavy lock and no database, yet it sat on `ebda-mac` and waited 1-3 h behind
  the heavy suites; every merge is gated on it, so it set the merge rate. Evidence: 2026-11-12 20:30Z, 26 runs queued, both
  `ebda-mac` busy, both `ebda-mac-light` idle. Cost if wrong: a slow review competes with the light lane (bounded by its
  20-minute timeout); move it back by editing `ai-review.yml:review` and the pinned list.

- **Ruling HOST-RUNNERS-4** (2026-11-13) - every job that takes the heavy host lock gets job `timeout-minutes` = its
  run budget + 60, because GitHub counts the lock wait against the job timeout and `heavy-lock.sh` may wait up to
  `HEAVY_LOCK_MAX_WAIT_S` (3600 s). Evidence: #747 `Unit shard 3/3` waited 1771 s for the lock, ran 7948 tests green
  and was cancelled 0.3 s later at the old 35-minute limit. Pinned by `tests/unit/heavy-lock-wait-budget.test.ts`
  (timeout must exceed the lock max wait + 20 min). Cost if wrong: a genuinely hung heavy job holds the lock up to
  60 minutes longer before GitHub kills it.
- **Ruling HOST-RUNNERS-5** (2026-11-13) - all `cf-*-deploy.yml` jobs (plan / deploy / notify-failure) move to the
  light runners. A deploy takes no heavy lock and no database (same as CI `app-builds`, already light), yet the #745
  API deploy sat queued ~70 min behind two heavy suites while both light runners were idle. Cost if wrong: a large
  OpenNext build competes with light checks for the light runners; move back by editing the deploy workflows and the
  pinned light list in `tests/unit/workflow-hosted-runners-only.test.ts`.
- **Ruling AI-REVIEW-HANG-1** (2026-11-13) - the `review` step cuts `claude -p` at 8 minutes (`timeout 480`) and
  retries once; two failures fail the step closed (no label). Evidence: #740's review was cancelled at the 20-minute
  job timeout twice on a 35 KB diff while #742's 257 KB diff passed (network hangs to the model API that day).
  Pinned by `tests/unit/ai-review-hang-bound.test.ts`. Cost if wrong: a slow-but-healthy review over 8 min is retried
  and can fail where it would have finished; raise the bound with this test.
- **Ruling DEPLOY-PLAN-CLONE-1** (2026-11-13) - every `cf-*-deploy.yml` `plan` job checks out with
  `filter: blob:none` (full history, file contents fetched on demand) and a 15-minute limit. Evidence: on a slow link
  (measured 56 KB/s to codeload, 350 KB/s to Cloudflare) the full-history clone ran past the old 5-minute limit and
  cancelled the API deploys for #748 and #740 (runs for b0e2cb22e and eb26f66c0); a cancelled deploy is a deploy that
  did not happen and nothing retries it. `deploy-plan.mjs` needs only trees (`diff --name-only`) plus two lazy
  `git show` of `package-lock.json`, and already deploys when that read fails. Cost if wrong: a blob fetched lazily
  per `git show` on a slow link; worst case the plan deploys when it could have skipped.
- **Ruling DEPLOY-GAP-1222** (2026-12-22) - a deploy is planned from the live commit, and `cf-deploy-gap.yml` checks every 30
  minutes that every app serves every merged change to it and alerts when not. It never starts a deploy. Full text:
  `docs/rulings/DEPLOY-GAP-1222.md`.
- **Numbered migrations** - the Migration ordering gate (Repo guards: every PR and every merge group) also fails when two
  `NNNN_*.sql` files in one `migrations` folder share a number.
- **Defence mutation record** - regenerate it off the Mac with `gh workflow run defence-mutation-record.yml --ref <branch>`
  (the branch must hold the workflow file: merge main first), then commit the file from the run's artifact.

## G56: PR head with no `CI` / gitleaks / blast-radius run

Symptom: a head has no run of any `pull_request` workflow (since PR-TARGET-1 that includes `PR quality` and `AI review request`), so
`ops/merge-gate.sh` waits for required checks that never report. Seen on #776, #804, #865, #872. Config is not the cause (the
workflows' triggers, paths and concurrency are fine; every missing run is a `pull_request` event, none a `push` or target event),
so GitHub dropped the `pull_request` event for that push. Closing and reopening always emits a fresh one.
Self-heal: `node scripts/ci/reopen-ciless-prs.mjs [--dry-run] [--minutes 10]` closes + reopens every open non-draft PR into main
whose head is older than N minutes and has zero `CI` runs. Run it from the drain loop before the gate gives up.

## Merge-group scope (MQ-SCOPE-1)

A merge group runs the heavy-only jobs (Build, the orphan-test step of `Unit Tests`, Integration, E2E, Builder E2E, workerd integration) only when
`scripts/ci/mq-scope.mjs` says `heavy=true`. It diffs `merge_group.base_sha..head_sha` with `scripts/ci-affected.mjs` and answers
`heavy=false` only when every changed file is docs or inside `apps/marketing|docs|help|status`. Rails (package.json, lockfile,
`packages/shared|repo|database`, migrations, `.github/`, `scripts/`, `tests/`) and the `ci:full` PR label force the full tier; any error fails
closed to full. Unit shards, Security Audit, the marketing dry-run, `Repo guards` and `API Worker boots on workerd` always run. The
`Merge queue gate` accepts `skipped` for exactly the heavy-only jobs and only when heavy=false. The nightly and main-push full lanes are unchanged.

## The slop guard runs before the push, in CI form (SLOP-PREPUSH-1)

The pre-push hook runs `bash scripts/ci/pre-push-slop.sh origin/main HEAD` (also the command to run by hand) whenever a `.ts`/`.tsx` file differs from the merge base. It runs the BASE branch's `slop-guard.mjs` exactly as `.github/workflows/pr-quality.yml` does: `--root` the pushed head, `--base-root` the base, and `--merge-base-root` with the merge-base tree built by the base's `merge-base-tree.sh` (a throwaway `--shared --no-checkout` clone supplies the git checkout that script needs, so nothing is copied and this repo's refs are untouched). About 4 s. An export that only a test file imports is NOT a use, locally as in CI. Evidence: `tests/unit/pre-push-slop.test.ts`.

## Ratchets fail only on growth (Ruling RATCHET-ADDONLY-1, 2026-11-30)

A ratchet (a baseline or allowlist of known debt) fails a PR or merge group only when it GROWS: a new violation id, a count above its baseline. A STALE entry (the violation is gone) is a notice, because forcing the fixing PR to delete it made every PR edit the same shared file (the rebase race). One helper, `tests/helpers/ratchet.ts` (`staleIsFailure()`, `expectNoStale()`); slop-guard takes `--strict-stale`; both read `RATCHET_STRICT_STALE=1`. ESLint runs with `--pass-on-unpruned-suppressions`. `.github/workflows/baseline-shrink.yml` runs nightly (02:17 UTC) and on dispatch with strict-stale on, rewrites the machine-written baselines (slop, capability, assistant coverage, admin design tokens, prisma-in-routes, eslint suppressions), refuses to continue if any baseline grew (`scripts/ci/baseline-shrink-check.mjs`), and keeps ONE PR open on `chore/baseline-shrink`. Hand-edited in-source allowlists are only reported in that run's summary, so the push step runs with `RATCHET_STRICT_STALE=0` (the pre-push hook runs the scanner tests and must not fail on them; pinned in `tests/unit/baseline-shrink-builds-packages.test.ts`). Set repo secret `BASELINE_SHRINK_TOKEN` so the PR gets CI (a PR opened by `github.token` starts no workflows; close + reopen it). To clean up locally: `RATCHET_STRICT_STALE=1 npx vitest run <file>`.

## AI review credential: subscription or API credit (Ruling AI-REVIEW-CI-1)

The AI review uses the secret `CLAUDE_CODE_OAUTH_TOKEN` (subscription) unless the repo variable `AI_REVIEW_CREDENTIAL` is `api`, which uses the secret `ANTHROPIC_API_KEY` (API credit). Unset, empty or `subscription` is today's behaviour; any other value fails. Only the chosen credential reaches `claude`, there is no fallback, and a missing secret of the chosen mode fails the review (nothing merges).

- On: `gh secret set ANTHROPIC_API_KEY -R <owner>/<repo>` (asks for the value), then `gh variable set AI_REVIEW_CREDENTIAL --body api -R <owner>/<repo>`.
- Check: the review log line `AI review credential mode: api` (mode only, never a value).
- Back: `gh variable set AI_REVIEW_CREDENTIAL --body subscription -R <owner>/<repo>`.

Details and the cost if wrong: `docs/rulings/AI-REVIEW-CI-1.md`. Pinned by `tests/unit/ai-review-credential.test.ts`.

## CI-SPEED-2 (Ahmad CANON-NOW-1221, D06-005 + D05-002): heavy browser jobs only in the queue, the AI review once

- **D06-005.** A pull request runs lint, typecheck, affected unit tests, the repo guards and the admin bundle-size check. Builder E2E (4 shards), Tap targets (3 parts) and the first-shop journey run only on `merge_group` (plus `workflow_dispatch`, the nightly for the tap guard). The ruleset `ebda-store-merge-queue` requires only `Repo guards`, `API Worker boots on workerd` and `Merge queue gate`; none of the skipped jobs is one of them, so a PR is never blocked by them, and the gate still fails closed in the queue (`needs` on every full-lane job). The one PR-lane exception is the router proof (it needs the builder-e2e job as host; its suite step is skipped on a PR). Cost: what PR CI no longer catches is caught by the queue (an ejection), which is what CI-SPEED-1 was reducing; Ahmad chose the cheaper PR lane. `Storefront tap targets (44 px)` is a dependency of the gate since this change: on a heavy merge group a red one ejects the group (before, it was only visible).
- **Draft lane (DRAFT-LANE-1222).** A draft pull request leaves the app builds, the Worker dry-runs (except the API's), the workerd integration job and the selected Postgres integration tests for later (`draftLane` in `scripts/ci-affected.mjs`). Lint, typecheck, unit tests and every required check still run. Marking the PR ready starts the full pull-request run (`ready_for_review` in `ci.yml`). The queue builds every app its diff reaches: `Build`, plus a dry-run leg for marketing, web, admin and orders, plus docs, help and status when the group is light and `Build` is skipped. Pinned by `tests/unit/ci-draft-lane.test.ts`.
- **A replaced run ends at once.** `Merge queue gate` had a bare `always()`: when a new push cancelled the old run, that one job survived, waited for a runner and held the PR's concurrency group, so the new run could not start. On a pull request it now also needs `!cancelled()`; in the queue it still runs and fails a cancelled group. Pinned by `tests/unit/pr-target-retired.test.ts`.
- **D05-002.** A draft takes no review runner and the merge gate requires `AI review` by name (#1713). On top of that, `.github/ai-review/target.mjs` `decide()` changes (a protected review and a person's stamp are never carried, and a review a newer push cancelled is no verdict): the bot reviews a PR once; a new head then carries the earlier verdict (pass or fail) with no `claude` run, unless the PR carries `needs-ahmad`, `money` or `auth` (reviewed on every head) or the `re-review` label was set after the last verdict. Take `re-review` off and put it back to ask again.
- **Baseline.** `node ops/pipeline-measure.mjs [hours=48] [owner/repo]` prints the median queue-to-merge time and CI job-min per merged PR, by the method of the 2026-12-21 measurement (baseline: median 43.5 min, about 740 job-min per merged PR).

## CI-FREE-SPEED-1222: the same checks on fewer job slots (60 at a time)

- **CodeQL (Ahmad CODEQL-AFTER-MERGE-1222).** `.github/workflows/codeql.yml` scans `main` after a merge and weekly; no pull request is scanned (CodeQL is not a required check). A running scan finishes and only a waiting one is replaced. GitHub's default setup must stay OFF while this file exists.
- **npm download cache.** Hosted jobs of the `CI` workflow restore `~/.npm` (`.github/actions/npm-ci`). Keep it only if the `Install dependencies` steps are measurably faster on a cache hit than on a miss.
- **Tap targets** run in 3 parts instead of 4, and the orphan-test check is a step of `Unit Tests` instead of its own job.

## CI-DEAD-RUNS-1222: a closed PR cancels its waiting runs

`ci-full-pr.yml` job `cancel-dead-runs` runs `scripts/ci/cancel-dead-runs.sh` when a PR into main closes or merges. It cancels queued, pending and running `pull_request` and AI-review runs for commits that head no open PR; never push, merge-queue, schedule or deploy runs. Pinned by `tests/unit/ci-cancel-dead-runs.test.ts`.
