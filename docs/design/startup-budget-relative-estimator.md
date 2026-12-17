# Startup budget: the PR-vs-main comparison judges the median of 15 pairs

> Section: "Worker dry-run (api)" (`scripts/ci/worker-startup-budget.mjs`), 2026-12-17. Thresholds are NOT changed (Ruling STARTUP-HEADROOM-1216): `relative.ratio` 0.01, `relative.slackMs` 2, the 125 ms absolute ceiling, `bundleBytes` and `bundleGzipBytes` stay as they are.

## Problem

On a pull request the gate builds main in the same job, profiles 5 interleaved PR/main startups and failed when `min(PR) > min(main) * 1.01 + 2`. The check failed in 4 of the last 14 completed runs, on four branches, and held up #1526 (a vite lockfile bump plus an audit allow-list and its test: no API source, so it cannot move the API Worker): PR min 206.6 ms vs main min 201.9 ms, allowed about 4 ms, while main's own five samples span 201.9 to 215.8 ms. The minimum is the single luckiest of five draws, so it carries the whole spread of the noise; on the 12 recorded runs, the PR minimum was more than the allowance above main's minimum in 2 (5.9 ms against 5.4 allowed, 4.7 against 4.0), and the simulation below puts the rate for an unchanged bundle at about 1 run in 5 (19 to 24 percent).

## Data

12 recorded CI runs (artifact `worker-startup-budget`, 5 PR + 5 main samples each; runners from 200 to 360 ms). The 5 samples of one bundle span 1.1 to 15.0 percent (median 5.9); the PR/main pair correlation is -0.03 (interleaving does not pair them). On those 12 the old rule fails 2 (the artifacts of the other failed runs were not pulled).

## Simulation

Seeded bootstrap: each run is normalised by its own median, PR and main samples are drawn from the pooled 120 values (scaled to a 210 ms and a 350 ms runner), the PR side is shifted by 0 / +4 / +6 / +10 ms, 100000 trials each. Percent of trials that FAIL the gate:

| rule                           | scale | +0 ms (false failure) | +4   | +6   | +10      |
| ------------------------------ | ----- | --------------------- | ---- | ---- | -------- |
| min of 5 (before)              | 210   | 19.2                  | 48.9 | 67.4 | 90.4     |
| min of 5 (before)              | 350   | 24.0                  | 41.4 | 54.4 | 72.6     |
| min of 15                      | 210   | 16.9                  | 49.4 | 72.1 | 93.9     |
| median of 5                    | 210   | 7.3                   | 47.8 | 79.2 | 96.8     |
| **median of 15 (this change)** | 210   | **0.4**               | 45.8 | 93.4 | **99.9** |
| **median of 15 (this change)** | 350   | **1.1**               | 22.3 | 60.2 | **97.7** |

The simulated 19-24 percent false-failure rate of the old rule matches what CI saw (4 of 14 = 29 percent, 2 of 12 recorded). More samples alone do not help the minimum (the extreme of a heavy-tailed pool stays jittery); the median is stable.

## Decision

- The comparison judges `median(PR samples)` against `median(main samples)` with the unchanged `ratio` and `slackMs`; `relativeEstimate` ignores a profile that recorded nothing, like `minSample`.
- The API step takes 15 interleaved pairs instead of 5 (`--runs 15`, 30 startups instead of 10; the step timeout is 10 minutes, and the PR's CI run records the real step time).
- Not "retry until green": the number of pairs is fixed before the run, every sample counts, nothing is re-taken after a failure. The adaptive variant with the minimum (5 pairs, then 10, then 15 only while it fails) was simulated too: 7.2 percent false failures and 86.8 percent detection of +10 ms at a 210 ms runner (9.4 and 58.8 percent at 350 ms), worse than the median of 15 on both counts, and it is the "pass at any look" shape the gate should not have.
- The absolute arm (no baseline, minimum of 5, 125 ms) is unchanged, but NOTHING runs it for the API Worker: the API budget step runs only on pull requests (`matrix.app == 'api'`); a push to main adds web and admin, a merge group runs marketing, web and admin, and the nightly runs marketing. So the 125 ms ceiling is not a safety net today, and a series of PRs that each add 2 to 3 ms passes every gate until Cloudflare rejects a deploy. This change does not add that measurement (separate piece of work; hosted runners read 200 to 360 ms, so the local 125 ms cannot just be switched on there). Web and admin keep `--runs 5` and now compare medians as well (their ratios are 0.25 and 15 ms of slack, wide enough for it).
- Not done: skipping the CPU comparison when the built Worker is byte-identical to main. It would be exact, but it needs a content hash of the outdir that is stable across worktrees, and the median rule already makes the identical-bundle false failure rare.

## What stays gated, and what the simulation does not show

A real +10 ms regression fails 99.9 percent (210 ms runner) and 97.7 percent (350 ms) of the time; +4 ms and below sits at the edge of the allowance by design (the gate's own limit is about 4 ms at 200 ms). The bootstrap assumes i.i.d. samples drawn from the recorded pool; a burst of load that lasts longer than the run is not in it. Measured on a loaded Mac (load average 7, samples 127 to 236 ms) an identical bundle failed by 0.7 ms at 15 pairs: this gate is meant for the CI runner and will say so when a runner is that noisy. The first CI runs of this change record 15 real pairs each in the artifact; compare them to this table.

Cost if wrong: a regression of a few ms slips through the PR gate (nothing measures the API startup on main today; the next signal is Cloudflare's own deploy limit), or a PR is still falsely failed (rerun; the artifact shows all 30 samples).
