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
