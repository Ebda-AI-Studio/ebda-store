# T01-COD-1

> Section: 2026-11-11 - open recount track T01, order money edges (S3-O7)

Ruling T01-COD-1 - cash on delivery is paid in three cases only. (a) The order reaches Delivered (Ruling MONEYB-7, both the Postgres path and the Durable Object `orderStatus` op). (b) The merchant marks it paid by hand. (c) Courier statement cash for a delivered, unpaid COD order equals both the COD due and the shipment's `cod_amount` (Ruling S3-O7, store #735). The statement cash is the sum of every non-duplicate statement line for that shipment, so one line or several lines that total exactly the COD due pay. A total that does not equal the COD due or the shipment's `cod_amount` never pays and leaves a `cod_statement_mismatch` order event. A suspected duplicate line never pays and leaves a `cod_statement_duplicate` order event. A cancelled, refunded or already paid order, and another store's order, are left alone with no event. Every booked statement line is posted to the ledger when the store has accounting on (store #1184), whether or not it paid an order.

Source of truth: the program register; this note records the builder's reasoning.

Evidence: `packages/repo/test/do-order-status.test.ts` (delivered settles an unpaid COD payment), `packages/repo/test/do-stock-books.test.ts` (a matching delivered COD line pays the order; an amount mismatch is flagged and never paid; re-importing a statement changes nothing and leaves one ledger row; the same partial file again never pays; a genuine second half after a partial line completes the order). Cost if wrong: a merchant whose courier remits before the order is Delivered sees it paid only when the statement cash matches exactly, otherwise unpaid until they mark it Delivered or Paid, a one-click catch-up.
