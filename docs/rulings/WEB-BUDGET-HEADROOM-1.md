# WEB-BUDGET-HEADROOM-1

**Ruling WEB-BUDGET-HEADROOM-1 (controller, 2026-12-08) - the size limits of the storefront Worker follow its real size, with room for planned work.**

Limits: 11,500,000 B raw, 3,000,000 B gzip, 90 ms startup CPU.

Reading: 10,737,258 B raw, 2,801,333 B gzip (CI on main d88b1fc17, Worker dry-run (web), job 147444120533).

Why: minifying (#1360) took about 5 MB off the bundle, so the old limits (15,710,000 raw, 3,238,000 gzip) guarded nothing. A limit about 25 KB above the reading would stop each of the planned storefront changes. The new limits are LOWER than the old ones and about 7 percent above the reading. The startup CPU limit is unchanged.

The rule from now on: a limit is at most 10 percent above the recorded reading, and it changes only together with a ruling that states the new limits and the reading behind them.

Enforced by: `tests/unit/worker-startup-budget.test.ts` (the 10 percent, and that the ruling named first in `scripts/ci/worker-startup-budget-web.json` states the same numbers; a bundle that lost the minify switch still fails both limits).

Cost if wrong: up to about 760 KB raw / 199 KB gzip can be added over several changes before the check fails. Replaces the fixed margins of WEB-BUDGET-RAISE-1.
