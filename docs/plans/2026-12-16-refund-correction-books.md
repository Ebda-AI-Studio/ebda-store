# Refund correction: re-post the sale, then book each refund the ordinary way (money design v2, 2026-12-16)

Status: v2 after the independent design review (CHANGES-REQUIRED on v1). v1 computed a "kept part" with its own split; the review
showed that cannot match the ordinary books (cash/bank refund of a card sale, multi-tender sales, VAT rounding). v2 reuses the
ordinary refund paths, so the result matches a control order by construction.

## The defect being repaired

A part refund reversed the WHOLE sale entry. The repair must leave the books as if the order had been refunded the ordinary way.

## One model

1. **Re-post the sale.** `<orderId>:correction` re-posts the original sale's lines exactly (same accounts, same debits and credits,
   memo "Correction: sale restored"), in ONE `transactionSync` with step 2 and the tender entry of step 4, per order. The whole
   reversal then stands as a reversal of an entry that is back in force.
2. **Re-book every recorded refund through its ordinary path**, in recorded order: a completed return via `postPartialReturnJournal`
   (its splitter, `refundCashAccountId(method)`, the legs 2150 / 2160), an amount-only refund via `postAmountOnlyRefundJournal`.
   Each uses its OWN refund key (`<orderId>:partial:<key>`). When that key already exists (it booked, then was reversed whole) the
   re-book uses `<orderId>:partial:<key>:rebook`. So VAT, cash account, store-credit and wallet legs are exactly what a control order
   gets. The repair has no splitter of its own.
3. **Reads against the re-posted sale.** `refundJournalHeadroom` and `saleCredits` read the correction entry (the re-posted sale) when
   the sale entry is `reversed`; refund entries count against it only when posted after it (`rowid >`). The VAT of a refund is
   `mulDivRound(amount, saleVat, saleTotal)` on the ORIGINAL sale total (the formula the refund document uses, fiscal.ts:732), capped
   by the VAT left, and the refund that uses up the headroom takes what is left. Repro: sale 18240 / VAT 2240, refund 5639 (VAT 693)
   then 7001 gives 860, not 859.
4. **Tender by method** comes from step 2 (each refund's own legs). `settleRefundTender` is NOT run on top (it would double). A sale with
   a wallet debit line is reported `wallet_paid_sale`.
5. **Refuse unless it adds up.** Per order, before posting: (a) the replayed refund total equals `refundableBalance().refunded`;
   (b) for each refund that has a refund document, the replayed VAT equals the document's `vat_amount`; (c) every refund resolves to
   a path above; otherwise skip and report (`refunds_do_not_add_up`, `vat_differs_from_document`, `unknown_refund`). If the
   defect run also issued a whole-order credit note, that is reported as a separate finding (`whole_credit_note_issued`), never edited.
6. **Late events are no-ops.** A refund event still queued when the repair ran finds its key (or the `:rebook` key) booked and posts
   nothing (`already-posted`). Orders with a return completed inside the grace window (default 1 h) are skipped
   (`return_in_grace_window`) so a live refund is never raced.
7. **Two phases.** The dry run returns its figures with a digest. The real run recomputes them and refuses to post if they differ
   (`changed_since_dry_run`). Nothing posts partly: one transaction per order.
8. **Detector.** Per account, not only a total: 2100 against the refund documents' VAT, 2150 / 2160 against the wallet and store-credit
   records, plus the total. Errors are no longer swallowed silently (`catch { continue }` becomes a counted, reported `unreadable`
   order). The 2000-order LIMIT is documented and reported as `truncated` when hit. COGS accounts (5000, 1200) are outside the check
   (reported as `cogsReversed`).

## Worked case: sale 18240 = goods 10000 + shipping 6000 + VAT 2240; refund 5639 then 7001 (sale reversed whole)

- Re-post the sale (Dr tender 18240 / Cr 4000 10000, 4010 6000, 2100 2240).
- Refund 5639 through the ordinary path: VAT = round(5639 x 2240 / 18240) = 693; Dr 4000 4946, 2100 693, Cr tender 5639.
- Refund 7001: VAT = round(7001 x 2240 / 18240) = 860 (cap: 1547 left); Dr 4000 5054 (goods left), 4010 1087, 2100 860, Cr tender 7001.

## Cases (expected = the books of a CONTROL order refunded the ordinary way; every account net compared, 5000 / 1200 excluded)

| #   | Sale tender                     | Refund method            | VAT  | Extra                                           | Expected                        |
| --- | ------------------------------- | ------------------------ | ---- | ----------------------------------------------- | ------------------------------- |
| 1   | cash                            | cash                     | none | -                                               | equals control                  |
| 2   | cash                            | cash                     | 14%  | -                                               | equals control                  |
| 3   | card                            | card (original)          | 14%  | -                                               | tender = card clearing account  |
| 4   | card                            | cash                     | 14%  | -                                               | Cr 1020, card account untouched |
| 5   | card                            | bank transfer            | none | -                                               | Cr 1030                         |
| 6   | cash                            | store credit             | 14%  | -                                               | Cr 2160, cash stays in          |
| 7   | cash                            | wallet                   | none | -                                               | Cr 2150                         |
| 8   | cash                            | split (gateway + wallet) | 14%  | -                                               | both legs as the ordinary path  |
| 9   | cash                            | cash                     | 14%  | later refund of the rest                        | all accounts 0                  |
| 10  | cash                            | cash                     | 14%  | 5639 then 7001                                  | 693 then 860                    |
| 11  | cash                            | cash                     | 14%  | refund event queued during the repair           | no second booking               |
| 12  | cash                            | cash                     | 14%  | error between posts                             | nothing posted (transaction)    |
| 13  | multi-tender / wallet-paid sale | any                      | any  | -                                               | skipped `wallet_paid_sale`      |
| 14  | any                             | any                      | any  | refund total differs from `refundableBalance()` | skipped, reported               |
| 15  | any                             | any                      | any  | dry run, then data changes                      | refused `changed_since_dry_run` |

## Test

ONE table-driven test over the rows: build the defect, repair it, build a control order refunded the ordinary way with the same
amounts, assert every account net equal (5000 / 1200 excluded), the trial balance balanced, the detector clear, a second run posts
nothing. Red proof: the old code (shipping-first fill, original-sale reads) fails rows 2 to 10.

## Not in this change

Whole-order events on a reversed sale (still skipped, flagged), COGS, any ledger edit.
