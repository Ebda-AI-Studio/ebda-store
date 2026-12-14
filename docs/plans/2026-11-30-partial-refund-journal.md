# Partial refund journal: reverse exactly the refunded amount (2026-11-30)

Defect (live, money, P1): COD order 16000 = item 10000 + shipping 6000. A refund by line of the only line (cash, restock) recorded 10000, but the journal reversed the WHOLE sale (Dr 4000 10000, Dr 4010 6000, Cr Cash COD 16000).

Root cause: `ReturnService.complete` / `do/returns.ts planReturn` set `isFullReturn` when every line is returned, ignoring shipping. A full return sends the whole-order `order/refunded` event (no `partial`), and `accounting-post-refund-journal` sends it to `postRefundJournal` (`do/ledger.ts`), which reverses the sale, COGS and partial entries in full. The later shipping refund then finds the sale `reversed` and posts nothing.

Fix (single posting layer, `do/ledger.ts`):

1. `postRefundJournal`: whole reversal only when the order is cancelled/refunded, refunded in full, or has no refund money recorded. If 0 < refunded < paid, `postExactRefundJournal` books each completed return that has no entry yet with ITS OWN refund amount under `<order>:partial:<returnId>` (the key the item-level path uses), so each refund is booked once in any event order and a refund whose event is still queued is never counted here; shipping only for what exceeds the item side; plus the COGS netting once every unit is returned. Provider/dashboard amounts are booked only by their amount-only event.
2. Invariant `refundJournalHeadroom` (sale booked minus refund entries already posted): used by the new branch, `postPartialReturnJournal` (lines clamped, DR=CR kept) and `postAmountOnlyRefundJournal`; over the headroom, clamp, record a `refund_reconcile_review` payment event, raise the money alert `refund_journal_clamped`, never abort.
3. Daily reconcile: `journalStaleCount` also returns `refundExcess` (orders whose refund journals exceed their refund records); the sweep raises a P1 once a day.
   Not changed: async posting of the journal (3 s stale finance read), the Postgres twin, postPartialReturnJournal (item allocation cannot exceed the order by construction).
   Tests: `apps/api/workers-do/refund-journal-exact.test.ts` (workerd + DO), `packages/repo/test/do-partial-refund-journal.test.ts`, plus the existing refund/return/ledger files and the full workers lanes.
