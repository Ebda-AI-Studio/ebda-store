# WEB-BUDGET-RAISE-1

> Section: "Worker dry-run (web)" (2026-12-01)

**Ruling WEB-BUDGET-RAISE-1 (Ahmad via Opus) - the storefront Worker raw ceiling moves 16,600,000 -> 16,766,000 B and the gzip ceiling 3,350,000 -> 3,370,000 B; the startup CPU budget (90 ms) is unchanged.**

Measured: main reads 16,746,348 B raw in CI (16,680,165 B raw / 3,349,910 B gzip in a local build of the same commit); PR heads in CI read 16,752,796 B raw / 3,361,474 B gzip. The growth since the 16,600,000 ceiling is Turbopack duplicating small shared UI modules into many lazy template-pack chunk groups (legal defaults and checkout policy links #1168, starter slots #1181), not new data or libraries.

Shared-module trim first: moving `footerDisabledSlugs` to an import-free module removed one copy of 17 template-UI modules but Turbopack re-balanced the duplicates elsewhere (local 16,680,165 -> 16,682,358 B raw, no net gain), so it was not shipped. Raise = CI main + at most 20 KB raw; gzip = measured + at most 10 KB.

Follow-up: remove the Turbopack duplication, then lower the ceiling.

Cost if wrong: a ceiling that is too loose lets another ~20 KB of growth through unnoticed; the CPU gate and the relative-to-main comparison still run on every PR.
