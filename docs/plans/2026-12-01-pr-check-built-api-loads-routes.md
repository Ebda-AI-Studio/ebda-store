# PR check: the built Node API loads every module (API-NODE-LOAD-1)

Branch `fix/pr-check-built-api-loads-routes`. Register FOUND row "CI: a PR can pass every PR check and still break the built Node API at start-up".

## What must work

A pull request that makes the built Node API (`apps/api/dist`) unable to load fails a PR check, not the merge queue. Trigger case: PR #1234 value-imported `@ebda-src/repo` (an alias only the Worker bundler and vitest resolve) from `lib/accounting/refund-journal-repair.ts`; `tsc-alias` rewrites only the tsconfig `paths`, so `dist` threw MODULE_NOT_FOUND at start, in the queue-only Integration job.

## Design (two layers)

1. Static guard, `tests/unit/api-node-build-imports.test.ts` over `scripts/ci/api-node-imports.mjs` (TypeScript compiler API, no build). "Files the Node build loads" = the static value-import closure of `apps/api/src/index.ts` (the entry `npm start` / the Integration job runs). Edges: value imports, side-effect imports, `export ... from`, `import x = require`. Not edges: `import type`, all-`type` specifier lists, dynamic `import()`. Forbidden = `wrangler.jsonc` `alias` keys that are not an installed package (derived: `@ebda-src/*`) + the `cloudflare:` scheme. Reports file:line + the three fixes. Forced into the PR unit lane for any `apps/api/src` change (`ALWAYS_WITH` in `scripts/ci/pr-unit-select.mjs`), because the lane runs related tests only and a tree walker is never "related".
2. Real load, `scripts/ci/api-node-load.mjs`: `require()` every relative module `dist/index.js` requires (not index.js itself: it listens) plus `dist/routes/**` (tests excluded), dummy env, explicit `process.exit`. `--explain` diffs the loaded set against layer 1's closure (measured: 961 loaded = 962 predicted minus index.js, 0 difference).
3. Wiring: step "Built Node API loads" in the existing `typecheck` job (light runner, PR-only, deps installed), gated by a new `api_node_load` output of `scripts/ci-affected.mjs` (`API_NODE_LOAD_PATHS`). No new job; no cache change.

## Must NOT change

Worker bundle, the Integration job, required-check names, `classify()` results.

## Done =

Both layers red on a reproduction of #1234 and green on the real tree (logs kept); added CI minutes measured from this PR's own run.
