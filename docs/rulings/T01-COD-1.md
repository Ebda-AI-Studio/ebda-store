# T01-COD-1

> Section: 2026-11-11 - open recount track T01, order money edges (S3-O7)

Ruling T01-COD-1 - cash on delivery is paid in three cases only. (a) The order reaches Delivered (Ruling MONEYB-7, both the Postgres path and the Durable Object `orderStatus` op). (b) The merchant marks it paid by hand. (c) A courier statement line exactly matches a delivered, unpaid COD order: the statement cash equals both the COD due and the shipment's `cod_amount` (Ruling S3-O7, store #735). That match is posted to the ledger (store #1184). Mismatched, duplicate and partial lines never pay. They stay report-only and leave a `cod_statement_mismatch` order event for the merchant. A cancelled order and another store's order are never touched by a statement.

Source of truth: the program register; this note records the builder's reasoning.

Evidence: `packages/repo/test/do-order-status.test.ts` (delivered settles an unpaid COD payment), `packages/repo/test/do-stock-books.test.ts` (a matching delivered COD line pays the order; an amount mismatch is flagged and never paid; re-importing a statement changes nothing and leaves one ledger row; the same partial file again never pays). Cost if wrong: a merchant whose courier remits before the order is Delivered sees it paid only when the statement matches exactly, otherwise unpaid until they mark it Delivered or Paid, a one-click catch-up.
