# D1 platform tables: tenant scope in the ONE query layer (D09-033)

Status: PLAN, awaiting the security reviewer and the Opus review. Label when the code PR opens: `needs-ahmad` (auth/data).
Found by: builder6 while porting `plan-limits` (PR #1665, the `it.fails` "store A cannot read, update or insert for store B's subscription").

## The defect

On Postgres, tenant isolation had two layers: RLS (the `ebda_app` role) and the code guard `tenantGuardExtension` -> `assertTenantScoped`
(`packages/database/src/tenant-guard.ts`), installed on the Prisma client by the one factory. After NEON-ZERO the platform families
(billing, access, platform, inbox, ...) are answered by the platform D1 through the model router (`apps/api/src/services/platform/router.ts`,
`platformRouter.route`), which sits in the `prisma` proxy BEFORE the Postgres client. A D1-served call therefore skips BOTH layers:

- there is no RLS on D1, and
- `assertTenantScoped` never runs (it lives in the Postgres client extension).

Measured (workerd, real platform D1): `withStore(A, tx => tx.storeSubscription.findMany())` returned 18 rows, every store's;
`findUnique({ where: { storeId: B } })` under A returned B's row. Services are isolated today only because each call happens to name
`storeId` in its `where`. A new call that forgets it leaks across tenants and nothing fails. That is the exact class D09-033 forbids
("tenant scope in ONE query layer ... a two-store test fails if the scope is removed").

## Design

One function, applied in the one place every D1 model call passes: `platformRouter.route`, immediately before
`client[model][method](...args)` (the same spot `assertFamilyOrder` runs). Not in each service, not in each model.

### 1. Classification: reuse, do not fork

`tenant-guard.ts` already classifies every model (tenant = has `storeId`; identity models; user-keyed models; global; store root). The D1
families' models are in those classes already (`StoreSubscription`, `BillingEvent`, `StoreFeature`, `StoreStaff` tenant/identity;
`LegalAcceptance`, `LegalNoticeDelivery`, `PasskeyCredential` user-keyed; `Plan`, `SystemSetting`, `BillingGrant`, `LegalNoticeSend` global).
The new code imports that classification; there is no second list. `tests/unit/tenant-guard-models.test.ts` (fails when a model is
unclassified) keeps covering it.

### 2. New pure function `scopeForD1(model, method, args, scope)` in `tenant-guard.ts`

Returns the args to run (possibly narrowed) or throws `TenantScopeViolation`. Pure, unit-testable, exported next to `assertTenantScoped`.
With an AMBIENT STORE `S` (a `withStore(S)` / `runInStoreScope(S)` / `acrossStores` iteration) and a TENANT model:

| call                                                                                     | behaviour                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `find*`, `count`, `aggregate`, `groupBy`, `updateMany`, `deleteMany`, `update`, `delete` | `where` already names `storeId` = `S` (top level, `AND`, `equals`, all-equal `in`, compound unique): unchanged. Names another store: throw (`mismatch`). Names none: **narrow** to `{ AND: [where, { storeId: S }] }`, so an unfiltered `findMany` returns only `S`'s rows (the controller's requirement), and a `findUnique({ id })` of another store's row returns null. |
| `create`, `createMany`, `upsert` (create side)                                           | every row's `storeId` (or `store.connect.id`) must equal `S`; a row that names none gets `S` stamped; names another: throw. An update that writes `storeId`: must equal `S`.                                                                                                                                                                                               |
| nested writes                                                                            | same walk as `checkNestedWrites` today.                                                                                                                                                                                                                                                                                                                                    |

With an ambient USER `U` and no store, a USER-KEYED model (`LegalAcceptance`, `LegalNoticeDelivery`, `PasskeyCredential`): narrowed to `userId = U`;
another user's id in `where`/`data`: throw. IDENTITY models (`StoreStaff`: store OR user): narrowed to `S` or to `userId = U`, exactly the old RLS rule.
Global models and the hatches `owner-role-tx` / `platform-operator` (already defined in `tenant-scope.ts`) pass unchanged. Raw D1 helpers
(`billing-d1.ts`, `platform-d1.ts`) are out of this function's reach by design: each already takes `storeId`, and gets its own two-store test in PR 1c.

**Unresolved store must throw.** `withStore(id)` already refuses a malformed id (`Invalid store ID format`) and an unknown id once the
directory is on D1 (`resolveStoreScope` -> `backendFor` 404). Two-store test asserts both. An ambient store that is `undefined` on a TENANT
model is the contextless case below, never "the first store".

### 3. The contextless case (no ambient store, no user): staged, because enforcing it blind would break production

Many D1 callers legitimately run with no scope today: the billing cron (`findDueSubscriptionIds`), webhook settlement by provider reference,
the super-admin hub, `sweepStuckCharges`. On Postgres these ran through `acrossStores` / definer functions; after cutover they are plain
`prisma.<model>` calls. Refusing them in one step is a P0 outage risk. So:

- **PR 1a (this fix, enforce):** everything above WITH an ambient store or user, plus **report-only** telemetry for the contextless tenant-model call
  (`observed('d1-contextless-tenant-call')` with model, method, and the call-site shape from `argShape`, no values; Sentry breadcrumb at most once per
  model per isolate). No behaviour change for a contextless call.
- **PR 1b (enforce contextless):** after one deploy of telemetry and a sweep of the call sites it names, each is moved to `acrossStores` (the
  documented cross-store entry) or a named hatch, and the contextless call on a tenant model then throws `TenantScopeViolation`, the same fail-closed
  rule the Postgres guard has. A unit test lists the allow-list of hatch call sites so a new one is a reviewed diff.
- **PR 1c (tests on top):** port `legal-tables-rls` (11), `passkey-credentials-rls` (7), `gold-rate-rls` (11) to workers-do against the D1 tables, with the
  two-store / two-user cases above, and delete the Postgres files. gold-rate on D1 is checked first: if those tables are in the DO schema the
  DO already isolates them and the file ports as a two-store DO test.

## Evidence (failing first, and the mutation)

1. `plan-limits.money.test.ts` (#1665): the `it.fails` "store A cannot read, update or insert for store B's subscription" flips to `it` and passes.
2. New `workers-do/d1-platform-tenant-scope.tenant.test.ts`: two stores, per model class (tenant, identity, user-keyed, global): unfiltered
   `findMany`/`count`/`aggregate` return only the ambient store's rows; `findUnique`/`update`/`delete` by another store's id miss (null / count 0);
   `create` naming another store throws; `create` naming none is stamped; `updateMany` cannot move a row to another store; nested write naming another
   store throws; an unknown or malformed store id throws; global models and the `platform-operator` hatch are unchanged.
3. Mutation: delete the `scopeForD1` call in `platformRouter.route` (a defence-mutations entry, unit tier, so CI runs it) -> the two-store test fails.
4. Unit: `scopeForD1` table above, pure, incl. `AND`/`OR`/`NOT` where shapes (an `OR` member can never widen the scope: the narrowing is a top-level `AND`).
5. Regression: the existing D1 workers tests (`billing-grants-d1`, `addon-*-d1`, `subscription-billing.money`, the full `workers-test/` billing suite) run
   unchanged; any that break name a caller that depended on cross-store reads.

## Risks and cost if wrong

- A caller that relied on an unscoped read under a store scope now sees fewer rows (correct, but visible): caught by the regression run before merge.
- `findUnique` with an extra narrowing predicate: the D1 client (`prisma-lite/d1.ts`) must accept a non-unique key in `findUnique.where`; verified in the
  first red test, with `findFirst` as the fallback form.
- Cost: one pure function call per D1 model call (no I/O). Cost if the narrowing is wrong: a store sees too little, never too much (fail closed).
- Not done here, by design: contextless enforcement (PR 1b) and raw-SQL helpers (PR 1c); both named above so they cannot be forgotten.

## Rules touched

D09-033 (one query layer, two-store test), D09-001/[auth/data] label `needs-ahmad`, M11 (workerd tests), D07-021 n/a (no migration), D02-013 n/a.
