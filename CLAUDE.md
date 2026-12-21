# Ebda Store — Project Guidelines

Ebda Store (ebda.app): Ebda AI Studio's self-serve store builder for **Egypt** (EGP, Arabic-first). **Rules + pointers only** (HARD CAP 16,384 B, constitution rule 3, enforced in CI by `tests/unit/claude-md-cap.test.ts`). The long form of every section is in **`docs/agent/store-detail.md`** (same headings): read the section you touch.

**Canon:** the 34-rule constitution is in the global `~/.claude/CLAUDE.md`; full rules, tier map and Ahmad's decisions: `~/Desktop/projects/murphy's law/Ebda AI Studio brain and foundation/canon/EBDA-CANON.md` + `DECISIONS.md` (his decisions win). Register: `~/Desktop/projects/Ebda-AI-Studio/business/ebda/EBDA-PROGRAM-REGISTER.md`. Plans/research/brand brief: `docs/ebda/` (start `docs/ebda/plans/2026-10-03-ebda-program-plan.md`). Brand strings, colours, fonts, domains, sender addresses come from `BRAND` in `packages/shared/src/brand/`: never hardcode. Env vars: `docs/ENVIRONMENT.md`. Theme flags / editors / card-CTA: `docs/architecture/store-theme-flags.md`. Sizing: `design.md`.

## Strategic positioning (read before any feature decision)

Value in Egypt = customizable storefronts + AI/smart software on top. Pillars: (1) customization granularity, (2) AI-as-default (a manual field an AI could fill gets an AI button), (3) Arabic-first, RTL-correct, Egypt stack, (4) compact-ecommerce sizing, (5) taste (what we leave out; every UI change passes the taste bar in `docs/plans/done/2026-10-14-phase-b0-platform-commerce.md` + an impeccable critique). Refuse: generic any-market features, hardcoded design choices that should be knobs, English-first UI, chrome without meaning.

## Ebda AI Studio rules (mirrored so worktrees carry them)

- **impeccable is the ONLY design skill**; run it on every UI change before commit.
- Arabic-first + RTL: no per-letter text animation; mirror slide/tab transitions. Motion is CSS/Tailwind by default.
- Brand: night + gold, **no orange** in Ebda's own defaults/templates/demos/marketing (merchants may pick any colour). One type family.
- Copy: Egyptian Arabic for full sentences, neutral buttons, formal legal pages; never name providers in marketing.
- Tap targets >= 44 px (48 px on one-handed merchant flows). Screenshots only at audit gates and before/after for Ahmad's visual approval.
- Design lands in ebda-foundation first; products pin a version; no forked tokens.

## Every PR

- **Every data has a UI** (a table with business meaning needs a viewer; "nobody" = delete it).
- **Platform-level, never tenant-scoped**: UI/feature changes land for ALL render paths (product cards: shared card, base card, carousel, list item, Dahab card + carousel, the 4 hand-built mappers and the product ROW paths), header/footer/nav in the shared base chrome + each template wrapper, storefront copy in `LanguageContext` (EN+AR), logic in `apps/api` + `packages/database` scoped by `storeId` (never branch on a slug), admin tooling once in `apps/admin` (register new pages in `settings-registry.ts`; admin JSX copy via `useT` with BOTH `en.json` and `ar.json`; `npm run check:admin-i18n`). Grep all paths; if the pattern is not in all of them it is not shipped. Detail: store-detail.md "Platform-level fixes".
- Tests that fail when the fix is removed; blast-radius sweep before "done"; commitlint subjects all lowercase; blank line before the trailers.

## Stack + deploy

- Express+TS API = Cloudflare Worker `ebda-api` on `api.ebda.app` (NO Postgres: data on StoreDO + D1; a Prisma call throws `POSTGRES_REMOVED`). Next.js admin/web/orders on Workers (web serves custom domains via CF-for-SaaS). Inngest for anything >300 ms or third party. No Redis in prod (Cloudflare primitives behind `ioredis-cf.ts`). R2, Gemini Flash Lite with quotas, Resend, Sentry, Paymob/Kashier/Fawry/InstaPay.
- Monorepo `apps/{api,admin,web,orders}` + `packages/{database,shared,ui}`; Zod schemas in `@ebda/shared`.
- Deploys: each `cf-*-deploy.yml` is standalone (push to main on its paths, or dispatch). API deploy: build, typecheck, workerd smoke, D1 migrations, `wrangler deploy`, health + 404 probe, auto-rollback, then `deploy-verify` (commit, schedules, tick). Budgets: `worker-startup-budget*.json` (raise only with a Ruling). Never promote one app alone after a rollback (`docs/ROLLBACK.md`, `scripts/rollback.sh`).
- Backup/DR: D1 Time Travel + StoreDO PITR 30 d + nightly R2 dumps (`cf-backup.yml`), restore drill, `docs/DB-BACKUP-RESTORE.md`.

## Critical architecture rules

- **Auth is client-side** (`AuthProvider` is the ONLY auth checker): API cookies are API-domain; do NOT add cookie checks to Next middleware. `credentials: 'include'`, `SameSite=None; Secure`. Rotating refresh tokens with reuse detection; `/auth/refresh` accepts body or cookie.
- **Merchants/staff/super admins sign in at the identity service** (`accounts.ebda.app`, ES256, `Accounts.isRevoked` on every request); store ACCESS still comes from the database (`requireStoreAccess`). Any path that suspends/deletes/changes/revokes such a user calls the identity service first. Store customers stay on HS256.
- **Credentialed cross-origin = same-tenant only** (CORS-TB-1): from a store origin only a customer token whose `storeId` is that store's. Never relax with a path allow-list.
- `StoreContext` owns store data; API calls via `apiGet/apiPost/apiPut/apiDelete` from `lib/api.ts`.
- **Tenant scope in ONE layer**: RLS-style scope on every `store_id` table + the code guard (`packages/database/src/tenant-guard.ts`): thread the store id you were authorised for into every `where`; named hatches only (`withOwnerTx`, `asPlatformOperator`, `createPrismaClient({ role: 'owner' })` for fixtures); `acrossStores()` for cross-store reads. A new table needs the guard snapshot regenerated. Read store-detail.md "RLS" before touching scope, transactions, savepoints or `deferAfterTenantCommit`.
- **Route authorization:** `authenticate -> authorize('store_admin','super_admin') -> requireStoreAccess -> handler` (use `authorize()`, not `requireRole`); public endpoints get no `requireStoreAccess`.
- **Async:** >300 ms or third party goes through `lib/inngest/client.ts`; post-purchase side effects fan out on Inngest, not inline; order emails use the durable retry queue.
- No cache TTL under 120 s in Redis-shaped code (use `bounded-map.ts`).
- **Money** is integer piasters; the server recomputes totals; order lines snapshot price. **Webhooks**: signature on the raw body, replay-safe, idempotent. **Migrations** expand-only; migrate, verify, deploy.
- **Order contact**: the contact typed at checkout (`orderContact` in `lib/order-contact.ts`) wins over the signed-in profile for the order and every mail about it.
- **Inventory:** `products.inventory` is stock only for a product with NO variants; for variants it is `SUM(active variant inventory)`; read via `effectiveInventory` / `isOrderable`, never `.inventory` (`docs/architecture/inventory-model.md`). Gold-priced `price` is the repricer's (`docs/architecture/gold-rate-pricing.md`).
- Code standards: relaxed strict API, `errorHandler`, CSRF only skips credential-less `/auth/` entry points, admin `middleware.ts` stays a passthrough, web resolves the store by domain/slug in middleware.

## UI/UX standing rules

1. Sister systems are a runtime mutex, not a merchant decision. 2. New visual features default OFF (utility features that fill empty space may default ON). 3. Theme flags ride StoreTheme JSON; Store columns only when API-gated. 4. ThemeTab ceiling = 7 toggles; the next gets its own `/stores/[id]/<feature>` page. 5. Admin pages mirror the storefront top to bottom. 6. Fixed-bottom UI: reserve space on `<body>`; at most ONE fixed-bottom bar on a phone (`tests/unit/fixed-bottom-single-layer.test.ts`). 7. Typography overrides need `data-zone` + Tailwind size classes, never `text-[Xpx]`. 8. Editorial-hairline divider is THE separator idiom. 9. Scan existing storefront patterns before inventing one. 10. No "done" on non-trivial UX without Ahmad's sign-off (budget 2-4 live-review rounds). 11. `ColorField` everywhere in admin (no inline `type="color"`); `token:X` falls back to `hsl(var(--<key>))`. 12. TYPOGRAPHY_ZONES additions need the data-zone wiring sweep. Full text: store-detail.md.

## Commands

```bash
npm run dev:api|dev:admin|dev:web   # admin 3001, web 3000
npm run build|typecheck|lint|format:check
npm run test:unit|test:integration|test:e2e
npm run test:defence-mutations      # deletes each security guard, asserts its test goes red
npm run check:admin-i18n
```

CI (`ci.yml`): lint, typecheck, build, unit, integration, e2e, audit. Integration tests must be RETRY-SAFE (per-call unique fixtures, `cartSessionId()`); `vitest.config.ts` retry is 0.

## Merging: always through the gate

**Never `gh pr merge` by hand.** Merge with `scripts/ci/merge-gate.sh <pr> <expected-head-sha>`: three consecutive green polls on the exact reviewed head; every always-on check an explicit SUCCESS; the final step enqueues into main's merge queue. Red main stops the line: only a PR labelled `fixes-main-red` merges. Tests: `tests/unit/ops/merge-gate.test.ts`.

## Memory + graph

Read `graphify-out/GRAPH_REPORT.md` before source files; `graphify update .` after code changes. General rules, roles and limits live only in the global `~/.claude/CLAUDE.md` (ONE-TRUTH-1222); it wins wherever this file disagrees.
