# Latency budget ejecting merge-queue PRs (2026-12-01)

Goal: the merge queue ejected PRs #1242 and #1243 on `workers-test/latency-budget.test.ts` ("store resolve: 8 remote calls > budget 1").
The budget stays 1; the cause is fixed.

## Cause

- `getCached` (lib/public-cache.ts) writes the KV entry AFTER the response, in `waitUntil` (API-HANG-1): generation read -> KV put -> generation re-check.
  The test makes its "warm" second call a few milliseconds after the first. When the write-back has not landed yet the second call is a
  cold fill again (8 remote calls: rate-limit batch, generation reads, directory, D1, StoreDO x4), which is exactly the failing ops list.
- Which side of the race a run lands on depends on how loaded the runner is: the same job passed on the PR lane (45 files) and failed on the
  merge-group lane (59-60 files) with the same code. The PR lane ran a SELECTED list (every workers-test file minus `full-lane-only.txt`, 14 files);
  the queue ran the whole directory, so the queue was the first place the race showed.
- Not pollution of shared state: latency-budget alone and the whole directory both pass locally on main + the fix; the AuthState timeout warnings
  (26) appear in passing and failing runs alike.

## Proof (red/green, apps/api/dist-cf/worker.js patched to delay the write-back 80 ms, then restored)

- unmodified test + delayed write-back: exit 1, `store resolve: 8 remote calls > budget 1` (the CI signature). Same test, normal bundle: exit 0.
- fixed test + delayed write-back: exit 0. Full directory (59 files) on main + fix, normal bundle: exit 0.
- Not reproduced locally without the delay (12/12 immediate second resolves hit): the lag in CI is runner load, which was not measured.

## Fix

1. `latency-budget.test.ts`: cacheable reads (store resolve, product list, pdp) are warmed until two consecutive calls cost the same, after a pause
   longer than the write-back, then the next call is counted. A real regression is a count that stays high, so the budget still fails on it.
2. The PR lane runs the same whole suite as the queue: `apps/api/workers-test/full-lane-only.txt` is emptied (no workflow edit needed, the PR
   lane discovers its files from it) and `tests/unit/workers-test-lane.test.ts` fails if an entry comes back.

## Not changed

Production code: two requests milliseconds apart on a cold key both fill; that is the documented fill behaviour, not a regression. Budgets unchanged.
