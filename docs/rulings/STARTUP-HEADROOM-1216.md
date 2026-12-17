# STARTUP-HEADROOM-1216

> Section: "Worker dry-run (api)" startup CPU budget (2026-12-16)

Ruling STARTUP-HEADROOM-1216 - the API Worker's startup CPU gets headroom below the Cloudflare cliff, and the gate that should have seen it coming is tightened. The ceiling `startupCpuMs` in `scripts/ci/worker-startup-budget.json` drops 140 -> 125 ms (local workerd, `scripts/ci/worker-startup-budget.mjs`), and a PR may add at most `relative.ratio` 0.01 + `slackMs` 2 (about 3 ms at today's 118 ms) versus main, down from 0.25 + 15 (about 48 ms).

Why: the deploy of main `f951c86a89` (#1479, +0.6 ms and +1.3 KB gzip locally) failed at Cloudflare with "Script startup exceeded CPU time limit" (run 49735063347) and passed on a re-run, so the live Worker was at the edge: 131.6 ms (live `1ba341ce19`) vs 132.2 ms (`f951c86a89`) locally, medians 132.7 and 133.7. The old 140 ms ceiling was above that cliff and the PR gate allowed +48 ms, so no check could fail before the platform did.

What left startup (about 15 ms, local median 132.7 -> 117.5 ms, min 131.6 -> 115.0 ms, same script, 5-7 runs, Node 22):

- every express-rate-limit limiter ran its `creationStack` validation (an Error with a captured stack) at module load, about 8 ms for ~40 limiters; all limiters are created at module load and never in a request handler, so that one diagnostic is off (`NO_CREATION_STACK`), every other validation stays on;
- the assistant's in-process merchant read imported the whole MCP server module (and its tool schemas) at startup; it is imported on the first read instead (~5 ms);
- the Egyptian governorate name index (about 100 names folded with regexes) is built on the first lookup (~1 ms).

Cost if wrong: the 125 ms ceiling or the 3 ms PR gate fails a PR whose cost is noise (rerun it; the measure is the minimum of 5 runs of the PR and of main in the same job); the first assistant read or governorate lookup pays the module/index cost once per isolate instead of at startup. No behaviour changes: the same limiters with the same options, the same MCP server and the same index.

**Amendment (2026-12-17), measurement only, limits unchanged:** the PR-vs-main comparison now judges the MEDIAN of 15 interleaved pairs of the PR and of main (CI step `--runs 15`), not the minimum of 5. `relative.ratio` 0.01, `relative.slackMs` 2, the 125 ms ceiling and both byte ceilings are exactly as ruled above. Why and the numbers: `docs/design/startup-budget-relative-estimator.md` (false failures on an unchanged bundle about 1 run in 5 -> about 1 in 100; a real +10 ms regression detected 90/73 -> 99.9/97.7 percent at a 210/350 ms runner). The "minimum of 5 runs" in the cost-if-wrong line above describes the measurement before this amendment. The 125 ms absolute ceiling is only enforced where the absolute arm runs, and no job runs it for the API Worker today (design note, "Decision").
