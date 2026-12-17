# REFUND-AFTER-DISCARD-1217: a refund of the whole order after units were thrown away

Register rows 740, 3353, 3155 and 3322. Tests: `apps/api/workers-do/refund-after-discard-1217.test.ts` (same numbers as below).

## Rules

1. A unit goes back to stock at most once, and only if it was restocked.
2. The cost that comes back into inventory value is the cost of the units that came back to stock.
3. Money, revenue and VAT taken back never exceed the order.
4. The credit side is the account the money really left: cash 1020, bank transfer 1030, wallet 2150, store credit 2160, otherwise
   the account the customer paid into.
5. Every correcting entry posts the difference from what the books hold, so a retry posts nothing.

## Order used in the table

Two tees (price 10000, cost 4000) and one cap (5000, cost 2000), discount 2500, VAT 3150, total 25650, paid by card (1010).
Stock after the sale: 3 tees, 4 caps. One tee pays back 10260, the cap 5130. All amounts are piasters.

"Books left" is every account that does not read zero at the end, debit positive. `lost c` = 1200 -c, 5000 +c.

| #   | Sequence                                                                    | Stock (tees, caps) | Books left                                   | Main before this change                            |
| --- | --------------------------------------------------------------------------- | ------------------ | -------------------------------------------- | -------------------------------------------------- |
| 1   | whole order                                                                 | 5, 5               | nothing                                      | right                                              |
| 2   | cap restocked, cash; whole                                                  | 5, 5               | 1010 +5130, 1020 -5130                       | cash account not credited                          |
| 3   | cap discarded, cash; whole                                                  | 5, 4               | 1010 +5130, 1020 -5130, lost 2000            | stock 5, 5; nothing written off; cash not credited |
| 4   | tee discarded, cash; tee restocked, card; whole                             | 4, 5               | 1010 +10260, 1020 -10260, lost 4000          | stock, cost and cash wrong                         |
| 5   | cap discarded, then both tees restocked, all cash; whole                    | 5, 4               | 1010 +25650, 1020 -25650, lost 2000          | stock, cost and cash wrong                         |
| 6   | card amount 1000; cap discarded, cash; whole                                | 5, 4               | 1010 +5130, 1020 -5130, lost 2000            | stock, cost and cash wrong                         |
| 7   | cap discarded, bank transfer; whole                                         | 5, 4               | 1010 +5130, 1030 -5130, lost 2000            | stock, cost and bank wrong                         |
| 8   | cap discarded, customer wallet; whole                                       | 5, 4               | 1010 +5130, 2150 -5130, lost 2000            | stock and cost wrong                               |
| 9   | cap discarded, store credit; whole                                          | 5, 4               | 1010 +5130, 2160 -5130, lost 2000            | stock and cost wrong                               |
| 10  | every line in one cash return; whole                                        | 5, 5               | 1010 +25650, 1020 -25650                     | cash account not credited                          |
| 11  | cap discarded, card; the rest in cash                                       | 5, 4               | 1010 +20520, 1020 -20520, lost 2000          | stock, cost and cash wrong                         |
| 12  | cap discarded, card; provider refunds the rest                              | 5, 4               | lost 2000                                    | stock and cost wrong                               |
| 13  | tees restocked, card; last return is the discarded cap, card                | 5, 4               | lost 2000                                    | stock and cost wrong                               |
| 14  | as 3, but the return's books event runs last                                | 5, 4               | as 3                                         | as 3                                               |
| 15  | as 3, but the books job runs before "the rest was paid in cash" is recorded | 5, 4               | 1010 +25650, 1020 -25650, lost 2000          | stock, cost and cash wrong                         |
| 16  | a do-not-restock return opened and never completed; whole                   | 5, 5               | nothing                                      | right                                              |
| 24  | cash on delivery: cap discarded, cash; whole, cash                          | 5, 4               | lost 2000                                    | stock wrong (the test stops there)                 |
| 25  | paid from the wallet: cap discarded, cash; whole                            | 5, 4               | 1020 -5130, 2150 +5130, lost 2000            | stock wrong (the test stops there)                 |
| 26  | cap cost raised after the sale                                              | not checked        | write-off capped at the cost the sale booked | nothing written off, cash not credited             |

Rows 1 to 16 each run every step again, with and without an idempotency key: same stock, same books, no new entry.

Line refund (an engine operation; no screen or route sends lines to it, the completion of a return is its only caller):

| #   | Sequence                                                              | Expected                                             | Main before             |
| --- | --------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------- |
| 18  | every unit came back in two returns; line refund                      | refused, nothing moves                               | accepted and recorded   |
| 19  | one return of every line; line refund                                 | refused                                              | accepted                |
| 20  | line refund of a tee; the same event again; two tees; a return of two | replay changes nothing; both larger requests refused | second request accepted |
| 21  | whole order refunded while a cash return is being completed           | the late completion restocks nothing                 | stock one too high      |

A refund that already happened (`external`) is never refused: it is recorded for the units left and flagged
`quantity_already_returned`.

## Doors

The stock defect depends on how the rest of the order is given back. Same start for each: one tee discarded (cash), stock 3, 4.
Expected at every door: stock 4, 5 and 1200 at -4000.

| Door                                                                                                 | Whole-order restore runs                       | Discarded unit back in stock on main |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------ |
| A. order status set to refunded (order page, orders list, assistant tools, WhatsApp)                 | yes                                            | yes                                  |
| B. refund via provider                                                                               | yes                                            | yes                                  |
| C. provider webhook for a full refund                                                                | yes                                            | yes                                  |
| D. InstaPay refund recorded, then the status is set                                                  | yes                                            | yes                                  |
| E. the rest as a return paid in cash, store credit or bank transfer (returns page, "partial refund") | no                                             | no                                   |
| F. the rest as a card return                                                                         | only when it uses up the card payment (row 13) | yes in row 13, otherwise no          |
| G. line refund                                                                                       | no                                             | no                                   |

Setting the status when nothing is left: returns paid in cash leave the order `delivered`, so the option was still offered. When
completed returns gave back every unit AND all the money, the engine refuses it (409 `ALREADY_REFUNDED`) and the order page does
not offer it. Both halves are needed: an order whose money is back while goods are still out needs this door to restock them.
InstaPay sets the status right after recording the last money, so it is exempt.

There is no bulk refund. A courier return to origin leaves a delivered order to the returns flow.

An on-hand count alone can hide it: with another order for one tee placed in between, main ends at 4, the same number a correct
refund gives without that order. The right number is 3.

## Where

- `refundable.ts` `discardedByItem`: one list, read by stock and by books. It includes a return whose refund is claimed but not
  completed, which is the state in row 13.
- `refund.ts`: the whole-order restore leaves those units out; the line refund checks what is left on each line.
- `ledger.ts`: `settleDiscardedCost` (`<order>:write-off:<n>`) and the cash and bank targets in `settleRefundTender`.
- `payments.ts`: the merchant's record of a refund settles the account when the sale was reversed first (row 15).
- Nightly check: `countStoreCreditJournalMissing`, its own counter and alert. The repair tool's set is unchanged.

## Not changed

- Cancel with "do not restock" still reverses the whole cost of the sale. Found while reading, separate decision.
- No migration and no repair of past orders. The PR describes a read-only way to find them.
