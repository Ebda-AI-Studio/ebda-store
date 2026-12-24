# Books that follow the money by themselves: switching a store on, and the undo

Step 1 of `docs/plans/2026-12-14-books-self-correct.md`. Off for every store until a super admin turns one on. Nothing here has been run on production.

## Before switching a store on

Both queries only read. Run them on the store's own data: a restored copy of its nightly backup, or its export loaded into SQLite. The switch needs no other preparation.

1. **Old refund entries** (`books-self-correct/count-old-key-entries.sql`). Entries booked from 2026-11-23 to 2026-12-08 under an old key. They are recognised as posted, so a count above zero does not stop the switch. It tells you which store to look at first after switching on: the next refund of such an order must add exactly one entry.
2. **Refunds the books do not show** (`books-self-correct/refunds-not-in-books.sql`). The next payment, refund or return of each listed order also books the refunds listed for it. For each row, ask whether a person already entered that refund by hand in the journal.
   - Entered by hand: reverse the manual entry first (Finance > Journal), then switch on. Otherwise the refund is in the books twice.
   - Not entered: nothing to do, it will be booked.
   - The order was returned in full: the list can name it although its books are right, because the sale was reversed as a whole and the single refund has no entry of its own. Open the order's entries first; if the sale is already reversed, there is nothing to do.

**Why the second check is a person's job.** A manual entry has free text and its own lines; it names no order and no refund. An amount and a date that match can be a coincidence (two refunds of the same amount), and skipping a real refund on a coincidence would be a silent gap in the books. So the store never guesses. The query's `manual_same_amount` is a hint only: zero does not prove that nobody entered it (another amount, or several refunds in one entry).

Switch on: `POST /admin/accounting/books-self-correct {"storeId": "...", "on": true}` (super admin). It posts no history.

## While a store is on

- The plan feature `accounting.basic` is looked up by the hourly job. When a store loses it, the store's own posting stops within the hour and goes on when the feature is back. Its books do not stand still meanwhile, the same as for every store with accounting on:
  - The hourly repair does not ask the plan. It still books each sale paid in the last 72 hours that has no entry, with the refunds made before that moment. This is on purpose: otherwise sales older than 72 hours would be missing for good when the plan comes back. It skips cancelled and fully refunded orders.
  - A refund made after its sale was booked is not posted. The daily check names a manual refund like this (cash, bank transfer). After the feature is back, the next payment, refund or return of that order books it too.
  - To stop the entries of a store altogether, turn its accounting setting off.
- An entry that failed three times is alerted once a day per order, and an entry trimmed to what the sale still held is alerted once. Both count as told only after the alert was delivered; a lost one is sent again the next hour.

## Undo

Turning the switch off stops the posting at once and is enough for every fault in the posting itself.

The triggers stay in every store, switched on or not. If one of them could not run (a missing table or column), every order, return and order-event write would fail, and neither the switch nor a Worker rollback would help. Then ship `books-self-correct/undo-triggers.sql` as a forward migration:

1. Copy it to `packages/cf-schema/migrations/store/<next number>_books_outbox_triggers_undo.sql`.
2. Add it to `STORE_MIGRATIONS` in `packages/cf-schema/scripts/generate.mjs`, the way `0018_books_outbox_triggers.sql` is, and to `packages/cf-schema/test/generated-current.test.ts`; run the generator.
3. Release. Each store runs it at its next start. No data is lost.

`0018` stays recorded as applied, so the triggers do not come back by themselves; a new version needs a new migration. The file and both queries are tested on workerd in `apps/api/workers-do/books-outbox.test.ts`.
