# D2: drop the Postgres service from Store CI (M11), 2026-12-01

Rule M11: tests run on the production runtime (workerd + D1/DO), never a look-alike. Store CI still has three Postgres service jobs in `ci.yml`
(marketing-layout showroom, integration shards 1-2, e2e). This plan removes them in slices; the last slice removes the services with
`scripts/foundation/runtime-tests-guard.mjs` as the enforcer.

## Map (origin/main, measured 2026-12-01)

- 340 test files run in the Postgres lanes: `tests/integration` 255 (accounting 29, warehouse 6, mcp 5, answer-engine 2), `apps/api/src` 74, `tests/e2e` 11.
- About 284 touch Postgres (heuristic: Prisma / DATABASE_URL / setup-e2e usage); 56 do not.
- Rescue PRs already carry 50 of them: #1014 (drop 22), #1034 (drop 16 in-set), #1016/#1020/#1022/#1024/#1026/#1030 (ports). The controller refreshes
  #1016 #1020 #1022 #1024 #1025; #1014/#1034 are superseded by D2a below (the controller closes them after D2a merges).
- About 234 files are not in any rescue PR. Only 3 have a same-name workerd twin (`demo-store`, `instapay-receipt-retention`, `storefront-contact-routing`).
  The rest need per-file triage: PORT unless a twin is proven. No money test is deleted without a named twin.

## Slices (one PR at a time)

| Slice | What                                                                                                                   | Enforcer                                                                               |
| ----- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| D2a   | delete 41 files whose behaviour is covered by a named workerd/D1/DO twin (below); lower the residue ratchet 390 -> 346 | `decommission-neon.mjs residue` ratchet (packages/cf-migrate decommission-guards test) |
| D2b+  | per-domain port batches (accounting first), each with a twin-per-file table                                            | each batch lowers the ratchet                                                          |
| final | remove the `postgres:` service + migrate/seed steps from the three jobs; wire runtime-tests-guard                      | runtime-tests-guard in CI                                                              |

## D2a deletion set and covering twins

The twin paths were taken from the bodies of #1014 and #1034 and re-verified to exist on origin/main (all 41 resolve). `return-order-lock.test.ts`
from #1034 is already gone from main. Coverage for aspects that are Postgres-only by nature (RLS / ebda_app role, `FOR UPDATE` and DB CHECK on the
wallet, `date_trunc` bucketing, advisory locks, pg_indexes assertions) is dropped, not ported: those mechanisms do not exist on the DO/D1 runtime.

| Deleted                                                            | From  | Covering twin(s)                                                                                                                                      |
| ------------------------------------------------------------------ | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/integration/accounting-cross-tenant.test.ts`                | #1014 | `apps/api/workers-test/tenant-isolation.test.ts`<br>`packages/repo/test/do-stock-books.test.ts`                                                       |
| `tests/integration/accounting/backorder-cancel-stock-heal.test.ts` | #1014 | `apps/api/workers-test/feature-gated-do.test.ts`<br>`packages/repo/test/do-feature-gated-ops.test.ts`                                                 |
| `tests/integration/accounting/rfm-guest-key.test.ts`               | #1014 | `apps/api/workers-test/merchant-orders-do.test.ts`<br>`packages/repo/test/do-analytics-reads.test.ts`                                                 |
| `tests/integration/accounting/tax-report.test.ts`                  | #1014 | `apps/api/workers-test/account-books-do.test.ts`<br>`packages/repo/test/do-tax-report-lines.test.ts`                                                  |
| `tests/integration/accounting/wallet-gl.test.ts`                   | #1014 | `apps/api/workers-do/wallet.test.ts`                                                                                                                  |
| `tests/integration/admin-search-route.test.ts`                     | #1014 | `apps/api/workers-do/palette-search.test.ts`<br>`packages/repo/test/do-search-customers.test.ts`                                                      |
| `tests/integration/analytics-customer-key.test.ts`                 | #1014 | `packages/repo/test/do-analytics-reads.test.ts`                                                                                                       |
| `tests/integration/analytics-sales-chart.test.ts`                  | #1014 | `packages/repo/test/do-analytics-reads.test.ts`                                                                                                       |
| `tests/integration/answer-engine/gsc-ingest.test.ts`               | #1014 | `apps/api/workers-test/answer-engine-do.test.ts`<br>`packages/repo/test/do-analytics-ops.test.ts`                                                     |
| `tests/integration/b2b-price-identity.test.ts`                     | #1014 | `apps/api/workers-test/wholesale-do.test.ts`<br>`packages/repo/test/do-pricing.test.ts`<br>`packages/repo/test/do-promotions.test.ts`                 |
| `tests/integration/b2b-promo-identity.test.ts`                     | #1014 | `packages/repo/test/do-promotions.test.ts`                                                                                                            |
| `tests/integration/billing-grants.test.ts`                         | #1014 | `apps/api/workers-do/billing-grants-d1.test.ts`                                                                                                       |
| `tests/integration/campaign-delete-sent-history.test.ts`           | #1014 | `apps/api/workers-do/campaigns.test.ts`                                                                                                               |
| `tests/integration/customer-crm-erasure.test.ts`                   | #1014 | `apps/api/workers-do/erase-shopper.test.ts`<br>`apps/api/workers-do/erasure.test.ts`                                                                  |
| `tests/integration/customer-privacy-cross-tenant.test.ts`          | #1014 | `apps/api/workers-do/erasure.test.ts`<br>`apps/api/workers-test/tenant-isolation.test.ts`                                                             |
| `tests/integration/customer-wallet.test.ts`                        | #1014 | `apps/api/workers-do/orders.test.ts`<br>`apps/api/workers-do/returns.test.ts`<br>`apps/api/workers-do/wallet.test.ts`                                 |
| `tests/integration/egypt-gateway-webhooks.test.ts`                 | #1014 | `apps/api/workers-do/payments.test.ts`<br>`apps/api/workers-test/money-path.test.ts`                                                                  |
| `tests/integration/erasure-keeps-campaign-send-cap.test.ts`        | #1014 | `apps/api/workers-do/erase-shopper.test.ts`                                                                                                           |
| `tests/integration/instapay-receipts.test.ts`                      | #1014 | `apps/api/workers-do/instapay-receipts.test.ts`<br>`packages/repo/test/do-instapay-receipts.test.ts`                                                  |
| `tests/integration/instapay-routes.test.ts`                        | #1014 | `apps/api/workers-test/merchant-journey.test.ts`<br>`apps/api/workers-test/merchant-orders-do.test.ts`<br>`apps/api/workers-test/route-sweep.test.ts` |
| `tests/integration/legal-signup-acceptance.test.ts`                | #1014 | `apps/api/workers-test/merchant-signup.test.ts`<br>`tests/unit/merchant-signup-legal.test.ts`                                                         |
| `tests/integration/mcp/agent-checkout.test.ts`                     | #1014 | `apps/api/workers-test/merchant-mcp-do.test.ts`                                                                                                       |
| `tests/integration/mcp/agent-key-admin-api.test.ts`                | #1034 | `apps/api/workers-test/merchant-mcp-do.test.ts`                                                                                                       |
| `tests/integration/order-search-guest-contact.test.ts`             | #1034 | `apps/api/workers-do/palette-search.test.ts`                                                                                                          |
| `tests/integration/promotions-preview.test.ts`                     | #1034 | `apps/api/workers-test/merchant-orders-do.test.ts`<br>`packages/repo/test/do-promotions.test.ts`                                                      |
| `tests/integration/provider-verifier-erasure.test.ts`              | #1034 | `packages/repo/test/platform-erasure.test.ts`                                                                                                         |
| `tests/integration/repo-factory-admin-search-contract.test.ts`     | #1034 | `apps/api/workers-do/palette-search.test.ts`                                                                                                          |
| `tests/integration/repo-factory-aggregate-contract.test.ts`        | #1034 | `packages/repo/test/do-analytics-reads.test.ts`<br>`packages/repo/test/prisma-lite-reads.diff.test.ts`                                                |
| `tests/integration/repo-factory-campaign-contract.test.ts`         | #1034 | `apps/api/workers-do/campaigns.test.ts`                                                                                                               |
| `tests/integration/repo-factory-erase-shopper-contract.test.ts`    | #1034 | `apps/api/workers-do/erase-shopper.test.ts`<br>`apps/api/workers-do/erasure.test.ts`                                                                  |
| `tests/integration/repo-factory-orders-contract.test.ts`           | #1034 | `apps/api/workers-do/orders.test.ts`<br>`packages/repo/test/do-money-ops.test.ts`<br>`packages/repo/test/do-order-ops.test.ts`                        |
| `tests/integration/search-insights-route.test.ts`                  | #1034 | `packages/repo/test/do-analytics-ops.test.ts`                                                                                                         |
| `tests/integration/search-log.test.ts`                             | #1034 | `packages/repo/test/do-analytics-ops.test.ts`                                                                                                         |
| `tests/integration/stock-hold-cap-app-role.test.ts`                | #1034 | `packages/repo/test/money-stock.test.ts`                                                                                                              |
| `tests/integration/store-creation-tenant-guard.test.ts`            | #1034 | `apps/api/workers-test/merchant-signup.test.ts`                                                                                                       |
| `tests/integration/tenant-isolation.test.ts`                       | #1034 | `apps/api/workers-test/tenant-isolation.test.ts`                                                                                                      |
| `tests/integration/warehouse-crud.test.ts`                         | #1034 | `packages/repo/test/do-stock-ops.test.ts`                                                                                                             |
| `tests/integration/webhook-resolve-store-scope.test.ts`            | #1034 | `apps/api/workers-test/pg-unreachable.test.ts`<br>`packages/repo/test/entity-index.test.ts`                                                           |
| `tests/unit/order-search-cap-split.test.ts`                        | #1034 | `packages/repo/test/do-search-customers.test.ts`                                                                                                      |
| `tests/unit/stock-hold-cap.test.ts`                                | #1034 | `apps/api/workers-do/orders.test.ts`<br>`packages/repo/test/do-order-ops.test.ts`<br>`packages/repo/test/money-stock.test.ts`                         |
| `tests/unit/wa-store-events-consumer.test.ts`                      | #1034 | `apps/api/workers-do/wa-bridge.test.ts`                                                                                                               |

### Known follow-ups from D2a

- `docs/security/defence-mutations.json`: three `tier: integration` entries (`money-wallet-row-lock`, `money-webhook-per-store-url-crosscheck`,
  `kashier-webhook-confirm-before-apply`) point at deleted tests. The record only runs the unit tier in CI, so nothing goes red, but the entries
  dangle; they need a workerd tier in `scripts/defence-mutation-record.mjs` (or a repoint to the twins) in a port batch.
- Source comments still name the deleted files (e.g. `packages/repo/src/rpc/reads.ts`, `do/erase-shopper.ts`, `enum-order.ts`); harmless, left for the port batches.
