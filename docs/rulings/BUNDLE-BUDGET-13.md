# BUNDLE-BUDGET-13

> Section: "Worker dry-run (api)" for InstaPay auto-confirm of subscription payments (2026-12-02)

**Ruling BUNDLE-BUDGET-13 - InstaPay auto-confirm (store#765) adds 53,532 B raw to `worker.js` on purpose; the raw ceiling moves 8,600,000 -> 8,700,000 B; the gzip ceiling (2,350,000 B) and startup CPU are unchanged.**

Measured (`cd apps/api && npm run cf:dry-run && ls -l dist-cf/worker.js`, 2026-12-02, both builds after `cf:gen-route-table`): `origin/main` 8,566,421 B raw; this branch 8,619,953 B raw (+53,532 B). Before the raise, main had 33,579 B of headroom under 8,600,000 B and the change failed CI's `Worker dry-run (api)` with `bundle size 8618163 B is over the budget of 8600000 B`.

Why a ceiling raise and not a lazy module (the exceljs / pdf-lib / barcode-masks route of BUNDLE-BUDGET-7, -10 and the barcode design note): the cold code of the capability (the revert, the daily digest, the history backfill and the admin list) is about 430 of the decision service's 1,394 lines, roughly 6-7 KB of output, against the 19,953 B that had to go. A Worker module cannot import the main bundle's internals (the store scope, the platform router, `cfBindings`, the request-scoped `AsyncLocalStorage` stores), so a cold module would either duplicate those singletons, which breaks them, or take every dependency by injection, which is a rewrite of money code. Moving the whole service out would save about 21.5 KB and is the hot path. This is a one-time cost for a new money capability that ships OFF.

What did not change: the gzip ceiling and startup CPU. The capability imports nothing at module scope that runs work; the relative PR gate (PR vs main in the same job) stays the CPU check.

Cost if wrong: a looser ceiling lets the next feature walk further toward the 10 MB platform limit unnoticed; mitigated because the gate is still relative for startup, the gzip ceiling did not move, and the new ceiling is 80,047 B above the measured value (8,700,000 - 8,619,953).

**Amendment (2026-12-16) BUNDLE-RAISE-1435-SAFETY-1215 (Ahmad):** +2,000 B for #1435's money-safety fixes (cap bypass, receipt freed after a recorded payment, void/dedupe); measured 2,350,097 B under Node 22. The gzip ceiling is 2,352,000 B. The raw ceiling is NOT raised after all: the branch now measures 7,929,357 B raw (lazy Worker modules landed on main since this ruling was written), so `bundleBytes` stays at 8,600,000 B and the 8,600,000 -> 8,700,000 raise above is not in force.

2026-12-16 +2,000 B more under BUNDLE-RAISE-1435-SAFETY-1215 for the review-round money-safety fixes (void adoption, unknown reads, upgrade revert, re-record after a mistaken tap): the gzip ceiling is 2,354,000 B (measured 2,352,285 B under Node 22 with main merged in).

2026-12-16 re-based on main after tonight's merges; #1435's own share unchanged (BUNDLE-RAISE-1435-SAFETY-1215): main alone (454354b389) measures 2,341,662 B gzip under Node 22, this branch merged with it 2,356,798 B, so #1435's share is 15,136 B (it was 16,907 B against main 7ca871bd41, 2,336,128 B; the share did not grow). The gzip ceiling is main-alone + that share + 1,000 B = 2,357,800 B.

2026-12-16 BUNDLE-RAISE-1434-1435-1216 (controller, on the startup-headroom merge #1486): the gzip ceiling is 2,368,000 B, room for #1435 and #1434 together. Measured under Node 22 with main `4f30ed61d2` merged in: main alone 2,343,218 B gzip, this branch 2,358,185 B (#1435's share 14,967 B, unchanged); startup CPU median 115.0-115.3 ms against main alone 114.2-114.3 ms (+0.8 ms, inside the new 3 ms gate and the 125 ms ceiling). The raw ceiling stays 8,600,000 B (7,956,402 B measured).

2026-12-16 BUNDLE-BUDGET-2400K-1216 (Ahmad, recorded by the controller; his words: "Raise to 2,400,000 B"): the API gzipped bundle ceiling goes 2,368,000 B -> 2,400,000 B. Why: main grew past 2,368,000 B on its own merges (the budget was set for #1435 and #1434 on main `4f30ed61d2`), so `Worker dry-run (api)` was red on every open PR, #1492 at 2,368,620 B and #1434 as well; no PR could pass by trimming its own share. Lazy-loading the one module in question does not shrink a single-file Worker bundle (wrangler inlines dynamic imports). What did not change: the startup CPU ceiling (125 ms) and the relative PR gate (ratio 0.01 + 2 ms), and the raw ceiling (8,600,000 B).

Cost if wrong: 32,000 B of extra room lets the next features walk toward the 10 MB platform limit and slower cold starts unnoticed; mitigated because startup CPU is still gated (absolute on main, relative on PRs), the raw ceiling did not move, and the next raise needs another ruling.
