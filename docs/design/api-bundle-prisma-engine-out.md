# Design note: the Postgres engine and driver leave the API Worker

> Section: "Worker dry-run (api)" gzip ceiling (2026-12-08)

**Design note (not a Ruling). Ceilings unchanged (8,600,000 B raw / 2,350,000 B gzip). Code that only a Postgres connection can use leaves `worker.js`.**

What failed. CI measured 2,355,523 B gzip against the 2,350,000 B ceiling. Raw size was fine (8,370,754 B).

Why it is dead code. The Worker has no Postgres (NEON-ZERO N-17): `worker.ts` binds `createPostgresRemovedClient`, which refuses every call by name. The bundle still carried the parts that only a real client reads.

Fix, two parts.

1. `scripts/ci/slim-prisma-client.mjs` (already the step after `prisma generate`) replaces the client block of the generated `wasm.js`, the entry only the `workerd` condition picks: the inline schema, the runtime data model and the wasm query compiler go, and `new PrismaClient()` throws `POSTGRES_REMOVED`. The `Prisma` namespace (Decimal, `sql`, null types, error classes), every enum and the Prisma runtime stay as generated. Node uses `index.js`, which is not touched.
2. `pg` and `@prisma/adapter-pg` are aliased to `apps/api/src/cf/stubs/pg.ts`, like `ioredis`: the classes exist because `packages/database` names them, and building one throws.

Measured (local `worker-startup-budget.mjs`, same machine, 7 runs, minimum):

| bundle         | raw         | gzip        | startup CPU |
| -------------- | ----------- | ----------- | ----------- |
| before         | 8,370,760 B | 2,338,915 B | 126.7 ms    |
| engine out     | 7,994,199 B | 2,286,740 B | 124.5 ms    |
| driver out too | 7,887,128 B | 2,251,026 B | 121.0 ms    |

The upload also loses the 1,950,269 B query compiler `.wasm`. Local gzip is lower than CI's for the same bundle (16,608 B here), so compare local with local and CI with CI.

Guards. `scripts/ci/worker-startup-budget.mjs` bans `query_compiler_bg.js` and the driver packages as inputs of `worker.js`. The slimming step throws when a new Prisma version changes the shape of the generated file. `tests/unit/ops/api-bundle-slimming.test.ts` compares the Workers entry with the Node client: same exports, same enums.

Cost if wrong: a path that builds a real client on the Worker fails with `POSTGRES_REMOVED`. Revert = drop the two aliases and the `wasm.js` step, then run `npm run db:generate`.
