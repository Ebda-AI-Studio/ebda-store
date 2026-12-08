# WEB-BUDGET-RAISE-1

> Section: "Worker dry-run (web)" (2026-12-01)

**Ruling WEB-BUDGET-RAISE-1 (Ahmad via Opus) - the storefront Worker raw ceiling moves 16,600,000 -> 16,699,000 B and the gzip ceiling 3,350,000 -> 3,362,000 B; the startup CPU budget (90 ms) is unchanged.**

Measured in CI (Worker dry-run (web), job 142345637076, run 46560212066): main's bundle (this branch is main plus the budget json and the affected-detection line, so its bundle is main's) is 16,679,701 B raw / 3,352,091 B gzip. A local build of main read 16,680,165 B raw / 3,349,910 B gzip. Raw ceiling = CI main + 19,299 B (cap 20,000); gzip ceiling = CI main + 9,909 B (cap 10,000).

The growth since the 16,600,000 ceiling is Turbopack duplicating small shared UI modules into many lazy template-pack chunk groups (legal defaults and checkout policy links #1168, starter slots #1181), not new data or libraries.

Trim attempted, Turbopack re-balanced, 0 net: moving `footerDisabledSlugs` to an import-free module removed one copy of 17 template-UI modules, but totals did not drop (local 16,680,165 -> 16,682,358 B raw), so it was not shipped.

PRs that read higher than main (#1225 16,752,796 B raw / 3,361,474 B gzip, #1215 16,797,685 / 3,370,463) are not pre-approved: each must justify or trim its own growth in its own PR.

The budget json now counts as affecting web (scripts/ci-affected.mjs), so a budget change runs its own check.

Follow-up: remove the Turbopack duplication, lower the ceiling.

Cost if wrong: a ceiling that is too loose lets another ~20 KB of growth through unnoticed; the CPU gate runs too: since PR #1240 a pull request runs the relative-to-main comparison (the main baseline now builds), or the absolute 90 ms ceiling with a loud warning if it cannot, and every push to main runs the absolute ceiling (before #1240 PR runs skipped both and the non-PR matrix had no web entry).

## Follow-up 2026-12-01: UTF-8 output, ceilings lowered

The raise above was needed because the bundle carried ~138,000 `\uXXXX` escapes (every Arabic letter printed as 6 bytes instead of 2), ~550 KB raw. Both esbuild passes of the storefront Worker (OpenNext `bundle-server` and wrangler's own bundler) default to ASCII and expose no charset option, so `scripts/ci/esbuild-utf8.cjs` (a `node --require` preload) defaults `charset: 'utf8'` for web and admin: in `scripts/cf-build.sh`, the budget measurement, the CI dry-run and the web/admin deploy steps. It fails closed (throws on an esbuild API/version/behaviour change) and `scripts/ci/assert-utf8-bundle.mjs` fails the build if Arabic escapes come back.

Measured locally (same method as CI; local main read within 300 B raw of CI main): main 16,681,431 B raw / 3,350,168 B gzip -> 16,141,433 B raw / 3,322,123 B gzip (-539,998 / -28,045); startup CPU 23-25 ms (min of 3). CI reading on #1251 (Worker dry-run (web), job 142406346954): 16,141,049 B raw / 3,327,205 B gzip. After main moved, CI on the merged head (job 142537619782, relative CPU leg ran: 76.4 ms vs baseline 80.0 ms) reads 15,771,378 B raw / 3,233,863 B gzip. Interim ceilings set on that reading were raw 15,846,000 / gzip 3,246,000 (CI + 75 KB / + 12 KB), provisional until #1225 landed.

**FINAL setting (Opus ruling, #1225):** #1225 (cookie notice + consent rework) reads 15,831,418 B raw / 3,244,023 B gzip in CI (Worker dry-run (web), job 142578811809, relative CPU leg ran: 38.3 ms vs baseline 37.2 ms). Ceilings = that reading + 20 KB raw / + 12 KB gzip: raw 15,852,000 and gzip 3,256,000, CPU 90 ms unchanged. This ends the 'provisional' status. It is about 847 KB below the original 16,699,000 B and a +6 KB raw / +10 KB gzip adjustment over the interim value, which was set on a lower (pre-#1225) reading. CPU 90 ms unchanged.

Cost if wrong: a ceiling that is too tight fails a PR (raise it with a Ruling); the preload cannot change behaviour, only the size of string literals in the bundle.

## Follow-up 2026-12-08: the storefront Worker is minified, ceilings unchanged

OpenNext writes a compact `handler.mjs` (10.1 MB) and wrangler's own bundler printed it again with indentation, so 15.7 MB shipped. `scripts/cf-setup-local.sh` now writes `"minify": true` into the generated web config (cache on and off); the API Worker has had the same switch since BUNDLE-BUDGET-4. `keep_names` stays at its default, so function and class names are unchanged. The admin and orders configs are byte-identical to before.

Measured locally with `worker-startup-budget.mjs --app web`: 15,712,196 -> 10,724,509 B raw (-4,987,687) and 3,232,165 -> 2,783,997 B gzip (-448,168). Startup CPU with main profiled beside it, 9 runs each: 23.0 ms, main 23.2 ms.

Checked on local workerd with the deploy entry (`cache-worker-entry.ts`) and made-up store data: home, product, cart, checkout, account and login, Arabic and English, on a store subdomain and on a custom domain. All 24 answer 200 and the HTML equals the unminified Worker's, apart from the nonce, the render time and the stream order, which also vary between two requests to one Worker.

Trade-off: a Worker stack trace now points at minified lines. No source map was uploaded for this Worker before either, so the lines were bundle lines, not source lines. `upload_source_maps` is a possible follow-up.

Ceilings lowered the same day: CI reads 10,737,258 B raw / 2,801,333 B gzip on main (d88b1fc17, Worker dry-run (web), job 147444120533), so the limits go from 15,710,000 to 10,761,000 raw and from 3,238,000 to 2,815,000 gzip (reading + 24 KB / + 14 KB, inside the margins the test allows). The drop is the minify switch alone: the measuring script did not change, and the measurement and the deploy use the same generated config. Cost if wrong: a storefront PR that adds more than 24 KB fails and must trim or bring its own Ruling.

Guard: `tests/unit/web-worker-minify.test.ts` reads the generated config and fails when the switch is gone. Cost if wrong: code that depends on its own printed text breaks only when minified; the CI boot smoke runs the minified Worker and the deploy probe rolls back.
