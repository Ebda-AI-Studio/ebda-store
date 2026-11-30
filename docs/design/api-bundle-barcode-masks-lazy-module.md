# Design note: barcode shape masks as a lazy Worker module

> Section: "Worker dry-run (api)" gzip ceiling (2026-11-30)

**Design note (not a Ruling). Controller default: ceiling unchanged (8,600,000 raw / 2,350,000 gzip); trim by lazy module. The barcode shape masks leave `worker.js` as their own Worker module; no ceiling moves (8,600,000 B raw / 2,350,000 B gzip stay).**

What failed. PR #998 measured 2,356,034 B gzip against the 2,350,000 B ceiling. Main itself measures 8,531,084 B raw / 2,341,656 B gzip (local dry-run, 2026-11-30): 8 KB of headroom, so every API PR was one small change from red. Growth since BUNDLE-BUDGET-12 (2,219,318 B gzip) is spread over many feature merges, not one.

Fix. `shape-masks.generated.ts` (94 KB of deflated, base64 silhouettes that do not compress) is now `apps/api/src/cf/modules/barcode-shape-masks.mjs`, uploaded by the existing `rules` glob and loaded on the first shaped barcode (`loadShapeMasks()` in `lib/barcode-png/render.ts`, cached per isolate). `renderBarcodePng` became async; its one caller (`ensureEmailBarcode`) already awaits and never throws, so a failed load sends the email with the number as text only. Behaviour is otherwise unchanged. `scripts/ci/worker-startup-budget.mjs` now bans the module as an input of `worker.js`, so a static import fails the budget job.

Cost if wrong: a deploy that drops `cf/modules/barcode-shape-masks.mjs` makes shaped email barcodes fall back to the number as text; the dry-run output lists the module and the workerd harness uploads `dist-cf/cf/modules/*`. Revert = move the file back and import it statically.
