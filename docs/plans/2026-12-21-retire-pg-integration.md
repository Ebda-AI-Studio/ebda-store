# Retire the Postgres integration tier (M11 / register row 1083) - PLAN, nothing is deleted by this PR

Ahmad CANON-NOW-1221 (2): "Delete twins, port money/tenant, remove Postgres from CI". Constitution rule 24 (M11): tests run on the production runtime (workerd + D1), never a look-alike.
This file is the plan and the file list. It deletes nothing; the counts were sent to the controller before any deletion, as the brief asked.

## What exists (measured on the CI-SPEED-2 tree, `tests/integration/**/*.test.ts`)

|                                                                              | files                    |
| ---------------------------------------------------------------------------- | ------------------------ |
| total Postgres-tier integration test files                                   | 241                      |
| of those that use the Postgres service (`CI_PG`, `DATABASE_URL`, `postgres`) | 187 (about 64,500 lines) |
| A. with a workerd+D1 twin (same subject, by file name)                       | 12                       |
| B. no twin, money or tenant subject (to PORT)                                | 150                      |
| C. no twin, neither (to port or drop; needs a ruling)                        | 79                       |

Twin = a file in `apps/api/workers-do/` or `apps/api/workers-test/` with the same stem (or one name containing the other, 8+ characters). This is a NAME match. Before a file in A is deleted, its `it(...)` cases are diffed against the twin's; every missing case is ported first. Money/tenant = the path or the first 4000 characters match refund / payment / ledger / wallet / payout / invoice / subscription / billing / coupon / order / checkout / fiscal / vat / tax, or rls / tenant / store_id / cross-store / isolation. It is a keyword list, so B is a superset on purpose: a file in B that proves nothing about money or tenancy moves to C after it is read.

## Findings that change the size of the job

1. Only 12 of 241 files have a twin. "Delete the twins" is a 12-file PR; "remove Postgres from CI" is not, because the other 229 files still run on it.
2. Postgres is not only the `Integration Tests` job: `tap-targets` (ci.yml about line 672), `test-integration` (about 1582) and `test-e2e` (about 1825) each start a Postgres service. Removing the service from ci.yml needs all three off Postgres (tap-targets and e2e boot the apps against it).
3. Porting B (150 files) means rewriting each as a `workers-do` / `workers-test` case on StoreDO + D1 (`op(stub, store, ...)`): a test per behaviour with a mutation check, not a file move. At the pace of the refund build (about 9 workerd tests for one feature) that is a multi-week queue, not one PR.
4. About 25 files of B are `repo-factory-*-contract` / `*-rls` tests whose whole point is Postgres-vs-D1 parity or Postgres row-level security; they have no meaning once Postgres is gone, so for them "port" means "the D1 side already has the money/tenant case, or write it", and the file is then deleted.

## Proposed order (each its own PR, green before the next)

1. **PR 1 (A):** delete the 12 files of A after the case-by-case diff against their twins; add any missing case to the twin first. The runtime-tests guard (`scripts/foundation/runtime-tests-guard.mjs`, wired in `store-canon-guards`) keeps the twin tagged and in a workers-pool config.
2. **PR 2..n (B):** port B in groups by subject (refund and returns, orders and checkout, wallet and loyalty, billing, coupons, tenant/RLS), 10 to 15 files per PR, each file deleted in the PR that ports it. Each ported file is tagged `*.money.test.ts` / `*.tenant.test.ts` so the guard fails when it leaves the workers pool.
3. **C:** read each; port what proves a rule, delete what only tests a Postgres-only path that no longer ships (a Ruling per file group).
4. **Last:** remove the three `postgres:` services and `CI_PG_PORT` from ci.yml, drop `test:integration` and the integration planner paths in `scripts/ci-affected.mjs`, delete `tests/integration/`. Only when it is empty.

## Open questions

- Is C (79 files) in scope? Default taken: out until A and B are done, then read each.
- OK to land this as many PRs instead of one? Default taken: yes (one PR cannot port 150 files reviewably).

## The lists (paths under `tests/integration/` unless a path says otherwise)

### A. twin exists (12): delete after the case diff

```
admin-order-coupon-rules.test.ts          <-> apps/api/workers-do/admin-order.test.ts
billing-grants.test.ts                    <-> apps/api/workers-do/billing-grants-d1.test.ts
demo-store.test.ts                        <-> apps/api/workers-test/demo-store.test.ts
instapay-receipt-retention.test.ts        <-> apps/api/workers-do/instapay-receipt-retention.test.ts
instapay-receipts.test.ts                 <-> apps/api/workers-do/instapay-receipts.test.ts
mcp/agent-checkout.test.ts                <-> apps/api/workers-do/agent-checkout-link.test.ts
merchant-signup-abuse.test.ts             <-> apps/api/workers-test/merchant-signup.test.ts
repo-factory-erase-shopper-contract.test.ts        <-> apps/api/workers-do/erase-shopper.test.ts
repo-factory-instapay-receipts-contract.test.ts    <-> apps/api/workers-do/instapay-receipts.test.ts
repo-factory-notification-config-contract.test.ts  <-> apps/api/workers-do/notification-config.test.ts
repo-factory-payments-contract.test.ts             <-> apps/api/workers-do/payments.test.ts
storefront-contact-routing.test.ts        <-> apps/api/workers-test/storefront-contact-routing.test.ts
```

### B. no twin, money or tenant (150): port, then delete

```
accounting/accounting-coa-seed  accounting/accounting-expense-lifecycle  accounting/accounting-idempotency
accounting/accounting-partial-return  accounting/accounting-refund  accounting/accounting-sale
accounting/analytics-rollup  accounting/backorder-cancel-stock-heal  accounting/backorder-line-cancel-ledger
accounting/bank-reconcile-difference  accounting/deadstock-scan  accounting/expense-ocr
accounting/financial-reports  accounting/journal-service  accounting/ledger-order-state
accounting/owner-money-decisions  accounting/po-receive-concurrency  accounting/po-service
accounting/profit-anomaly-revenue-floor  accounting/profit-anomaly  accounting/reorder-per-variant
accounting/reorder-scan  accounting/rfm-guest-key  accounting/tax-report  accounting/wallet-gl
admin-search-norm  affiliate-commission-race  after-tenant-commit  analytics-customer-key
analytics-sales-chart  b2b-abandoned-cart  b2b-invoice-analytics  b2b-price-identity  b2b-price-parity
b2b-promo-identity  b2b-return-adjustment  b2b-review-fixes  b2b-rls  b2b-storefront-visibility
backfill-slug-redirects  backorder-checkout-rls  backorder-variant-inherits  barcode-pick-count-race
barcode-scan  bundle-fk-restrict  bundle-public-detail  bundle-returns  card-testing-guard
cart-personalisation  cart-recovery-email  cart-variant-required  coupon-per-customer-limit
cron-strict-tenant  customer-privacy-cross-tenant  customer-wallet  customers-search-sql
deferred-work-lifecycle  egypt-gateway-webhooks  export-response-lifecycle  finance-reports-store-tz
fiscal-documents  flatten-single-variant-products  gold-checkout  gold-cron-definers
gold-gate-review-fixes  gold-price-guard-trigger  gold-rate-apply  gold-rate-rls  hybrid-search
insights-product-velocity  instapay-manual-payment  instapay-refund-lock  instapay-routes
inventory-decrement-concurrency  legal-tables-rls  lifecycle-events  listing-flag-off-golden
loyalty-redemption  mcp/admin-write-tools  mcp/agent-key-admin-api  mcp/merchant-admin-read-tools
order-anonymize-json-path  order-bundles  order-checkout-idempotency  order-customer-search-rls-index
order-delivery-date  order-line-cost-snapshot  order-personalisation-http  order-search-indexes
orphan-tx-guard-pool  partial-return-refund-effects  partial-unique-indexes  passkey-credentials-rls
payment-create-idempotency  payment-outage-isolation  payment-route-scope  payment-scope-and-events
payment-state-claims  phone-order-stock-take-race  plan-limits  product-embeddings-schema
product-list-cursor-paging  product-search-floor  provider-verifier-erasure  public-store-faqs-rls
public-testimonials-rls  qa-coupon-and-holds  r2-strict-visibility-guard  refund-reversal-rollback-marker
refund-transaction-boundaries  repo-factory-admin-search-contract  repo-factory-barcode-contract
repo-factory-carts-contract  repo-factory-import-contract  repo-factory-last-contract
repo-factory-money-contract  repo-factory-orders-contract  repo-factory-payment-service-contract
repo-factory-r6b-contract  repo-factory-r7-books-contract  repo-factory-returns-contract
repo-factory-stock-contract  repo-factory-wallet-contract  repo-factory-writes-contract
repo-factory-writes-d1b-contract  report-filters-apply  report-filters-finance  rls-async-context
search-definer-authz  search-insights-route  search-lexical-rls-index  search-normalize-parity
self-serve-onboarding-live  self-serve-onboarding  signup-funnel  slug-redirect-admin-list
sms-marketing-consent  soft-deleted-product-checkout-block  stock-adjustment-csv-import
stock-hold-cap-app-role  stock-hold-cap  stock-value-variant-cost  store-creation-tenant-guard
store-resolve-parity  subscription-billing  tenant-guard-ebda-app  tenant-time-zone
warehouse/reconcile-orders  warehouse/reconcile  webhook-resolve-store-scope
```

(each name is `<name>.test.ts`)

### C. no twin, neither money nor tenant (79): a ruling per group

```
abandoned-cart-bundles  accounting/accounting-stock-adjustment  accounting/sequence-service
accounting/supplier-route-clear  accounting/supplier-service  admin-search-route  agent-feed
ai-autofill-ebda-app  ai-autofill  amelia-catalogue-import  answer-engine/citation-scan
answer-engine/gsc-ingest  api  auth-gdpr  b2b-applications  b2b-price-tier-api  blog-slug-redirect
bulk-export-reimport-roundtrip  bulk-variant-import  bundle-public-list  campaign-send-pacer
cart-bundles  cart-nested-transaction  cart-session-race  catalog-import  customer-crm-erasure
dahab-apply-look  db-maintenance-indexes  domain-claim  erasure-keeps-campaign-send-cap
feature-flag-enforcement  hybrid-search-abuse  hybrid-search-cache  import-slug-redirect
json-404-catch-all  lazy-request-tx  legal-signup-acceptance  mcp/merchant-admin
merchant-password-reset  mfa-enforcement  mfa  on-hand-sql-disabled-variants  on-sale-source
onboarding-look  pdp-rating-bundle  product-index  product-search-ebda-app  product-search-normalised
product-search-terms-field  product-slug-redirect  promotions-preview  r2-reference-registry
redis-revocation  refresh-token-rotation  repo-factory-aggregate-contract  repo-factory-campaign-contract
repo-factory-contract  search-log  self-serve-abuse  shipping-carrier-credentials-cache  slug-redirect
staff-invite  store-locations  store-settings-atomic  store-settings-instalments  swallowed-write-savepoint
tag-admin-routes  tag-chips-source  token-revocation-logout  token-revocation  upload-video
usage-history-periods  user-status-enforcement  warehouse/reconcile-admin-writers  warehouse/reconcile-endpoint
warehouse/stock-race  warehouse/sync-aggregate-store-scope  warehouse-crud  wishlist-card-projection
```

(each name is `<name>.test.ts`)

## Status and ownership (2026-12-21, controller decision: delete twins, then port B in groups of 10-15 files per PR)

Case-title diff of the 12 "twins" (by it() titles, not by name). A name match is NOT a twin:

| file                                                                  | verdict                                                                                                                                                   |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| repo-factory-erase-shopper-contract                                   | DELETED in PR 1649 (Postgres-vs-D1 parity; D1 side has the money/tenant cases)                                                                            |
| repo-factory-payments-contract                                        | DELETED in PR 1649 (same; gold repricing is in workers-do/gold-pricing)                                                                                   |
| admin-order-coupon-rules                                              | NOT a twin: the D1 file tests phone-order concurrency, not coupon scope/group/first-order/dates/override. Moves to port, group orders                     |
| demo-store                                                            | near twin; missing "contact with no resolvable store" and "contact on the demo HOST"; the two RLS-role cases are Postgres-only and drop                   |
| instapay-receipt-retention                                            | partial; missing viewer 410 after approval, erasure scrub of receipts                                                                                     |
| instapay-receipts                                                     | partial (23 vs 3): upload/pre-fill, 48h expiry exemption, reject/hold, refund, subscription approve/void, authorisation cases. Port, group wallet/billing |
| billing-grants                                                        | partial (18 vs 8): referral timing, pending grants, sweep, upgrade carry, refund takes back, append-only ledger. Port, group billing                      |
| mcp/agent-checkout                                                    | partial (22 vs 15)                                                                                                                                        |
| merchant-signup-abuse                                                 | partial (18 vs 1)                                                                                                                                         |
| repo-factory-instapay-receipts-contract, notification-config-contract | parity files; delete once the subject file above is ported                                                                                                |
| storefront-contact-routing                                            | partial (8 vs 5)                                                                                                                                          |

Order and owners (controller 2026-12-21):

- PR 1649: the two parity deletions above (builder2).
- builder2 owns groups **refund + returns** and **orders + checkout** (including admin-order-coupon-rules).
- builder6 owns **wallet + loyalty**, **billing** (including instapay-receipts, billing-grants) and **tenant/RLS**.
- C (79 files) stays out until A and B land.
- Postgres leaves ci.yml (three services: tap-targets, test-integration, test-e2e) only in the PR that lands the last group. B4's #1642 lock logging is not touched here.
- builder1 owns **accounting** (every `accounting/*` file of B and C) EXCEPT `accounting-refund` and `accounting-partial-return` (parked with the refund set, builder2) and `accounting/wallet-gl` (wallet, builder6). Plan and case mapping: `docs/plans/2026-12-22-retire-pg-accounting-1.md` (PR 1673: coa-seed, journal-service, sequence-service, accounting-idempotency). Rule for every accounting PR: each case is ported before its Postgres file is deleted; a Postgres-only mechanism is deleted with a mapping line (PG-NO-PORT-1222).

### ACCOUNTING-2 (builder1, folded into this PR per GROUPS-1222): 5 Postgres files, 15 cases, ported to workerd

| deleted file                 | cases | where each went                                                                                                                                                                                                 |
| ---------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| accounting-stock-adjustment  | 5     | `workers-do/accounting-books-ops.test.ts` "stock adjustment posting per type": damage/theft/write_off/found/return_to_supplier -> counterpart account, balanced, 20000 impact, side by sign, idempotent re-book |
| accounting-expense-lifecycle | 3     | same file, "expense lifecycle": happy path (numbered, approve, post, DR 5200 / CR 1000), reject path, never-approved cannot post; plus the paid-from guard (INVALID_PAID_FROM)                                  |
| bank-reconcile-difference    | 2     | same file, "bank ledger side" (`bankLedgerSideOp`): no period start resolves; period start filters                                                                                                              |
| supplier-service             | 1     | `workers-do/accounting-suppliers.test.ts` "supplier service" (+ a two-store isolation case the Postgres file never had)                                                                                         |
| supplier-route-clear         | 3     | `workers-test/supplier-route-clear.test.ts`: all three cases over HTTP through the real PATCH handler (null clears, an omitted key stays, null on the name is 422 and writes nothing)                           |

Still to do in accounting: expense-ocr, profit-anomaly, profit-anomaly-revenue-floor, then reports, PO/stock, owner-money-decisions, accounting-sale. Ledger core (coa-seed, journal-service, sequence-service, accounting-idempotency) is in PR 1673 for the consolidator to fold.

### ACCOUNTING-3 (builder1, same PR): receipt reader + profit anomaly, 3 Postgres files, 7 cases ported (+1 new)

| deleted file                 | cases | where each went                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| expense-ocr                  | 2     | `workers-do/accounting-ocr-anomaly.test.ts` "expense ocr": draft with the receipt reference; OCR metadata + piastres + category account 5200. The receipt comes from a `private:` bucket reference (the production path); the Postgres file mocked node `https`, which the Worker does not use. Added a case: a reference outside the store's folder reads nothing. |
| profit-anomaly               | 2     | same file, "profit anomaly scan": documented shape, no crash on an empty ledger (now asserts zero detected, not >= 0)                                                                                                                                                                                                                                               |
| profit-anomaly-revenue-floor | 3     | same file, "revenue_drop": thin store does not page, real drop pages p0, baseline is the three weeks before the current one (journal entries posted through the DO ledger `postJournalEntry`)                                                                                                                                                                       |

Still to do in accounting: reports, PO/stock, owner-money-decisions, accounting-sale.

### ACCOUNTING-4 (builder1, same PR): GL reports, 1 Postgres file, 12 cases ported

| deleted file      | cases | where each went                                                                                                                                                                                                                                                                                     |
| ----------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| financial-reports | 12    | `workers-do/accounting-reports.test.ts`: profitAndLoss (5), trialBalance (3), balanceSheet (3), cashflowTrend (1). Same fixture (Jan-Mar 2026 entries, a Feb sale refunded in March) posted through the DO ledger; the March mirror's posted_at is set in SQL as the Postgres file did with Prisma. |

Still to do in accounting: analytics-rollup, tax-report, ledger-order-state, rfm-guest-key (need orders and customers in the DO), then PO/stock, owner-money-decisions, accounting-sale.

## Coverage map: the 49 deleted files (2026-12-22)

How it was checked. **Assertion level** (every old assertion read against the new test): b2b-storefront-visibility, b2b-price-tier-api, supplier-route-clear, order-checkout-idempotency, partial-unique-indexes, gold-price-guard-trigger. **Title level** (every old `it()` title matched to a new case, bodies not compared line by line): all the others. The accounting files are in the tables above.

### Ported under the same subject

| deleted file                                                                            | now in                                                                                                                       | dropped or moved, and why                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| b2b-storefront-visibility                                                               | `workers-test/b2b-storefront-visibility.test.ts`                                                                             | nothing dropped; the search helpers are asserted through the routes that call them                                                                                                                                                     |
| b2b-price-tier-api                                                                      | `workers-test/price-tier-api.test.ts`                                                                                        | the invalidation spy became "the cached public payload changes" for tiers; group writes keep `tests/unit/b2b-invalidate-callsites.test.ts` (no public payload carries a group price); the discount CHECK is asserted at the edge (400) |
| order-checkout-idempotency                                                              | `workers-do/orders.test.ts`, `workers-test/checkout-idempotency-key.test.ts`                                                 | "same key, other ADDRESS is 409" is kept as `it.fails`: a real product gap on StoreDO shops                                                                                                                                            |
| coupon-per-customer-limit, stock-hold-cap, stock-hold-cap-app-role                      | `workers-do/orders.test.ts`                                                                                                  | the configured cap values are in `tests/unit/stock-hold-cap.test.ts`; the app-role case is the "ANOTHER store" case (there is no database role)                                                                                        |
| inventory-decrement-concurrency                                                         | `workers-do/orders.test.ts` "60 concurrent orders for the last 25 items"                                                     | the same rule with other numbers                                                                                                                                                                                                       |
| customer-wallet, loyalty-redemption, accounting/wallet-gl, repo-factory-wallet-contract | `workers-do/*.money.test.ts` of the same names                                                                               | every title kept; the parity file asserts absolute figures                                                                                                                                                                             |
| subscription-billing, plan-limits                                                       | `workers-do/*.money.test.ts` of the same names                                                                               | every title kept; one plan-limits case is `it.fails` (store scope on the platform tables, #1671)                                                                                                                                       |
| customer-privacy-cross-tenant                                                           | `workers-do/customer-privacy-cross-tenant.tenant.test.ts`                                                                    | every title kept                                                                                                                                                                                                                       |
| instapay-refund-lock                                                                    | `workers-do/instapay-refund-lock.test.ts`                                                                                    | every title kept                                                                                                                                                                                                                       |
| instapay-receipt-retention                                                              | `workers-do/instapay-receipt-retention.test.ts`                                                                              | the viewer's 410 is in `tests/unit/instapay-receipt-image-gone.test.ts`; the receipts of an erased shopper are in `workers-do/erase-shopper.test.ts`                                                                                   |
| legal-tables-rls, gold-rate-rls                                                         | `workers-do/legal-tables.tenant.test.ts`, `workers-do/gold-rate-tables.tenant.test.ts`                                       | role grants and row-level security are Postgres mechanisms; append-only history is kept as `it.fails` until #1676                                                                                                                      |
| public-store-faqs-rls, storefront-contact-routing, demo-store                           | `workers-test/` files of the same subject                                                                                    | the contact cap window is in `tests/unit/redis-fixed-window.test.ts`, the recipient in `tests/unit/store-contact-target-on-do.test.ts`; the two demo cases about the `ebda_app` role are Postgres-only                                 |
| merchant-signup-abuse                                                                   | `tests/unit/merchant-signup-abuse.test.ts`                                                                                   | moved to the unit lane                                                                                                                                                                                                                 |
| b2b-invoice-analytics                                                                   | `tests/unit/b2b-price-labels.test.ts`, `tests/unit/b2b-invoice-labels.test.ts`, `tests/unit/analytics-service-on-do.test.ts` | moved to the unit lane                                                                                                                                                                                                                 |
| partial-unique-indexes                                                                  | `packages/cf-schema/test/raw-index-parity.test.ts`                                                                           | every translated index keeps table, uniqueness and columns; the two loyalty guards are asserted by what they refuse                                                                                                                    |
| gold-price-guard-trigger                                                                | `packages/cf-schema/test/store-invariants.test.ts`                                                                           | "the GUC does not leak to the next pooled transaction" and the dropped-trigger control are Postgres-only; the flag is a row the repricer sets and clears in one transaction                                                            |

### No port under the same name

| deleted file                                                        | what covers the rule now                                                                                                                                                                                             | not covered / reason                                                                                                                                                                                                      |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| payment-state-claims                                                | `packages/repo/test/do-payments.test.ts` (replay has one effect; a late failure never downgrades a paid order; processing / shipped stays; a cancelled order), `workers-do/payments.test.ts` (20 deliveries at once) | rule change: a capture on a CANCELLED order is recorded and flagged on the DO (P08), not refused. "Paid and expired racing, 12 times" has no race test: the DO runs one section at a time, both orders are tested in turn |
| gold-cron-definers                                                  | `tests/unit/jobs-blocked-gold-on-do.test.ts`, `workers-do/gold-warn-before-block.test.ts`                                                                                                                            | the SECURITY DEFINER / grant cases are Postgres-only. "A karat used only by a VARIANT override counts" was not found in the DO tests: open                                                                                |
| order-search-indexes                                                | `packages/repo/test/do-search-customers.test.ts` (store scope, deleted orders, limits)                                                                                                                               | index existence and the query plan are Postgres-only                                                                                                                                                                      |
| db-maintenance-indexes                                              | none                                                                                                                                                                                                                 | it checks a Postgres cleanup migration (dropped duplicate indexes, foreign-key indexes)                                                                                                                                   |
| passkey-credentials-rls                                             | `apps/accounts/test/passkeys.test.ts` (own passkeys only, one failure answer)                                                                                                                                        | the table moved to the identity database; row-level security and definers are gone. "A password reset removes every passkey" (PASSKEY-10) is proven in #1676                                                              |
| rls-async-context, tenant-guard-ebda-app                            | `workers-do/two-store-isolation.test.ts`, `workers-do/store-do-schema.test.ts`                                                                                                                                       | they test the Postgres role, session settings and Prisma guard; on the DO each store is its own database                                                                                                                  |
| store-creation-tenant-guard                                         | every `workers-test` file creates its shop through the onboarding route (`merchant-fixture.ts`)                                                                                                                      | the super-admin and "add a store" paths were not matched to a named case: open                                                                                                                                            |
| after-tenant-commit                                                 | `tests/unit/after-tenant-commit.test.ts`                                                                                                                                                                             | the P2028 reproduction needs a Postgres transaction                                                                                                                                                                       |
| repo-factory-erase-shopper-contract, repo-factory-payments-contract | `workers-do/erase-shopper.test.ts`, `workers-do/payments.test.ts`, `workers-do/gold-pricing.test.ts`                                                                                                                 | Postgres-versus-DO parity has no second side any more                                                                                                                                                                     |
