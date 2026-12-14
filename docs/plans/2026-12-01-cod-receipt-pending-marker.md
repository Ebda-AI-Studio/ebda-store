# Merchant marker for a pending cash-on-delivery receipt, and the strict Postgres caller

Follow-ups to #1237 (marking a COD order delivered is never blocked by its receipt).

## Part 1: the merchant sees it

Problem: a paid COD order whose receipt could not be issued is repaired later, but only the operator is alerted; the merchant
saw nothing on the order. Fix: a calm status line on the order page. The orders-list badge was dropped: the extra Durable Object read costs +2 remote calls / +2 serial waves on the hottest merchant screen and turned the latency-budget test red (8 > 6 calls, 6 > 4 waves).

- No column, no migration. The state stays DERIVED. `COD_RECEIPT_PENDING_WHERE` (packages/repo `job-ops-b.ts`) is the ONE
  predicate (paid COD order, not cancelled/refunded/deleted, a completed payment, a COD payment row, no sale document). The
  repair job selects with it and the new read op `codReceiptPending` reads with it; a workerd test pins that the two agree.
- API: `OrderService.getById` / `getByOrderNumber` add `receiptPending` for store viewers only (the route opts in; a
  shopper's read never carries it). One DO read per order page (the helper chunks at 90 for a future list).
  Unknown is not empty: if the state cannot be read the field is omitted, the UI renders nothing, the failure is logged masked
  (store id + error class).
- Admin: `ReceiptPendingNotice` (existing `Alert`, info tone) under the status row. No button: the receipt is retried automatically (hourly repair) and
  no merchant retry control exists for an already-paid order, so nothing is linked and no money action is built.
- Copy is Egyptian Arabic + English, product named "Ebda Store", no technical words. The body says "delivered and paid" only
  when the order is delivered, otherwise "paid".

## Part 2: the Postgres path (legacy)

Evidence: the Worker answers 410 for a `pg` store (`store-backend.ts`, `isWorkers`), live reports postgres "removed". The
Node build (`Dockerfile.api`, `npm start`, local dev, tests) still serves `pg` stores, so the path is NOT provably unreachable.
Choice (a): the single mark-paid caller now uses `issueOnCodPaymentTolerant` (own savepoint inside the same unit, flip never
undone), and the delivered path's `alertCodReceiptsPending` moves from inside the open transaction to
`deferAfterTenantCommit`. Same helpers as the DO twin. Also removes the unused `hasTenantContext` import.

## Tests

- workerd + real StoreDO (`apps/api/workers-do/cod-receipt-pending.test.ts`): op = repair predicate; false after repair; false
  healthy / non-COD; two-store no leak.
- API unit (`tests/unit/order-receipt-state.test.ts`): read model flag, unknown omitted, masked log.
- Admin component tests: notice in ar + en, nothing on healthy or unknown.
- Postgres ambient-transaction path: no harness; code read only (stated in the PR).
