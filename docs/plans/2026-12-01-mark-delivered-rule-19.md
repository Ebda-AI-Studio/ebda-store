# Mark delivered is never blocked by the receipt (M13)

Defect: since #998 delivering a COD order issued the sale document strictly; a missing store profile or an order total
that does not match its lines aborted the whole status change (DO: `changeOrderStatus`; Postgres: `OrderService.updateStatus`).

Fix: delivered + payment record always commit. The receipt runs tolerant (own savepoint). A failure leaves the existing derived
marker (paid COD order + COD payment row + no sale document), which `codReceiptRepair` / bulk mark-paid / the daily stale count
already find; an alert is raised after commit (DO: `queueMoneyAlert` -> `moneyAlerts`; PG: `alertCodReceiptsPending`).
No migration.

Sweep: placement (`checkout`, `admin-order`, PG `createOrder`) stays strict on purpose: no money fact exists yet, the order is
refused whole. Refund path is already tolerant. Other mark-paid / webhook / statement paths already use the tolerant helper.

Tests: apps/api/workers-do/order-status-receipt.test.ts (profile missing, total != lines, retry once, healthy).
