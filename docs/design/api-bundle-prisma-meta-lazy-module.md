# Design note: prisma-lite model metadata as a lazy Worker module

> Section: "Worker dry-run (api)" gzip ceiling (2026-12-13)

**Design note (not a Ruling). Ceiling unchanged (8,600,000 B raw / 2,350,000 B gzip); trim by lazy module, as for the barcode masks.**

What failed. PR #1434 measured 2,354,274 B gzip and PR #1435 2,361,408 B against the 2,350,000 B ceiling; main itself was about 4 KB under it, so every API PR was one small change from red.

Fix. `packages/cf-schema/generated/prisma-meta.json` (610 KB; 286 KB of `worker.js` once minified, 29.4 KB of its gzip size, measured below) was already loaded lazily with `import('@ebda-src/prisma-meta')`, but a dynamic import does not split a Worker bundle, so it sat in `worker.js`. It now ships as `apps/api/src/cf/modules/prisma-meta.mjs`, generated at build time by `apps/api/scripts/build-help-corpus.mjs` (git-ignored, like the assistant assets), uploaded by the existing `rules` glob and loaded by `prismaMeta()` in `apps/api/src/cf/prisma-meta.ts` on the first prisma-lite read, cached per isolate. The JSON stays the source of truth; the module is the same object, minified. Tests keep the `@ebda-src/prisma-meta` alias; the Worker no longer has one.

Measured (local `wrangler deploy --dry-run`, same worktree, unslimmed local Prisma client, so absolute numbers sit above CI's): `worker.js` 8,630,860 -> 8,344,384 B raw, 2,452,118 -> 2,422,719 B gzip (-29.4 KB). `scripts/ci/worker-startup-budget.mjs` now bans both the module and the JSON as inputs of `worker.js`, so a static import or a new alias fails the budget job.

Cost if wrong: a deploy that drops `cf/modules/prisma-meta.mjs` makes every prisma-lite read (StoreDO reads, the platform D1 client, the store directory sync) fail loudly with a module-not-found error; it never runs against an empty model list. The dry-run output lists the module, the workerd boot and integration jobs upload `cf/modules/*`, and the post-deploy probe guards the rest. Revert = restore the wrangler alias and the `import('@ebda-src/prisma-meta')` call sites.
