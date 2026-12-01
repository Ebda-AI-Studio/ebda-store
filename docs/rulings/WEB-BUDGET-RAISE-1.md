# WEB-BUDGET-RAISE-1

> Section: "Worker dry-run (web)" (2026-12-01)

**Ruling WEB-BUDGET-RAISE-1 (Ahmad via Opus) - the storefront Worker raw ceiling moves 16,600,000 -> 16,699,000 B and the gzip ceiling 3,350,000 -> 3,362,000 B; the startup CPU budget (90 ms) is unchanged.**

Measured in CI (Worker dry-run (web), job 142345637076, run 46560212066): main's bundle (this branch is main plus the budget json and the affected-detection line, so its bundle is main's) is 16,679,701 B raw / 3,352,091 B gzip. A local build of main read 16,680,165 B raw / 3,349,910 B gzip. Raw ceiling = CI main + 19,299 B (cap 20,000); gzip ceiling = CI main + 9,909 B (cap 10,000).

The growth since the 16,600,000 ceiling is Turbopack duplicating small shared UI modules into many lazy template-pack chunk groups (legal defaults and checkout policy links #1168, starter slots #1181), not new data or libraries.

Trim attempted, Turbopack re-balanced, 0 net: moving `footerDisabledSlugs` to an import-free module removed one copy of 17 template-UI modules, but totals did not drop (local 16,680,165 -> 16,682,358 B raw), so it was not shipped.

PRs that read higher than main (#1225 16,752,796 B raw / 3,361,474 B gzip, #1215 16,797,685 / 3,370,463) are not pre-approved: each must justify or trim its own growth in its own PR.

The budget json now counts as affecting web (scripts/ci-affected.mjs), so a budget change runs its own check.

Follow-up: remove the Turbopack duplication, lower the ceiling.

Second CI reading on the final head (job 142347744459, run 46560775738): 16,679,701 B raw / 3,352,056 B gzip, both inside the caps above.

Known gap, not fixed here: in every PR run the dry-run's baseline build of origin/main fails ("baseline origin/main did not build with this PR's dependencies"), including on this PR, which changes no dependencies. The script then sets `skipCpu`, so BOTH the relative-to-main CPU comparison and the absolute startup CPU ceiling are skipped (the artifact has no `baseline` key; measured CPU 42.8 to 60.5 ms is recorded but not gated), and the web dry-run is not in the non-PR matrix. Byte ceilings are still enforced. The CPU budget is unchanged by this ruling but is not currently enforced on PRs; the baseline build needs its own fix.

Cost if wrong: a ceiling that is too loose lets another ~20 KB of growth through unnoticed. Startup CPU for the web Worker is currently ungated (see the gap above), independent of this ruling.
