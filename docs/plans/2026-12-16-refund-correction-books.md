# Refund correction: re-book the kept part of the sale (money design, 2026-12-16)

Status: design for independent review BEFORE code. Third review round on store#1492 found the same class twice (VAT booked twice, VAT
filled wrong), so the patches stop and the model is fixed first.

## The defect being repaired

A part refund reversed the WHOLE sale entry (every credit line and the tender debit). What the books should say is what a normal part
refund says. The repair must leave the books exactly as if the order had been refunded the ordinary way.

## One model

1. **The kept part.** Replay the order's recorded refunds, in order, against the ORIGINAL sale's credits with the ONE splitter that
   every refund already uses, and keep what is left: `kept[account] = sale[account] - sum(split(refund_i))`.
2. **One splitter.** `splitRefundAmount(sale, left, amount)` is extracted from `refundVat` + `refundDebitLines` (ledger.ts) and
   becomes the only place an amount is split: VAT = sale VAT pro rata to the amount (`mulDivRound(amount, vat, saleTotal)`), and the
   refund that uses up what is left takes exactly the VAT left; then goods (4000), then shipping (4010), then COD fee (4020), then
   the remainder as a sales return. `refundDebitLines` calls it, and so does the repair. Nothing else splits VAT.
3. **The correction entry** `<orderId>:correction` = re-book `kept`: Cr each account by `kept[account]`, Dr the tender lines of the sale
   by the same total (the sale's own tender accounts, in the order the sale has them). It never edits a ledger row; idempotent.
4. **Tender by refund method.** After the correction, the existing tender settlement (`settleRefundTender`) posts what was refunded as
   store credit / wallet credit (Dr cash side, Cr 2160 / 2150), so cash that never left stays in. A sale with a wallet debit line is
   reported (`wallet_paid_sale`), not touched. The detector stays red until `reversed == refunded`.
5. **Later refunds book against the correction, not the original sale.** For an order whose sale entry is `reversed` and which has a
   correction, `saleCredits` reads the CORRECTION entry's credits as `booked` and subtracts only refund entries posted after it
   (`rowid >`), and `refundJournalHeadroom` is the correction total less those. So `refundVat` pro rates over the kept VAT / kept
   total, and the refund that takes the last of the headroom takes exactly the VAT left. The original sale is never read again for
   VAT or revenue (this was the double-VAT in round 3).
6. **Flag, never silent.** A corrected order whose recorded refunds exceed what the books reversed is listed by
   `countRefundJournalExcess` (whole-order events still skip a reversed sale: unchanged on purpose, it would re-book covered returns).

## Worked case (the reviewer's repro): sale 18240 = goods 10000 + shipping 6000 + VAT 2240; refunded 9120; sale reversed whole

- Refund as the normal path books it: VAT = round(9120 x 2240 / 18240) = 1120; goods = 9120 - 1120 = 8000. Dr 4000 8000, Dr 2100 1120, Cr tender 9120.
- Kept: 4000 2000, 4010 6000, 2100 1120 (= 9120).
- Correction: Dr tender 9120 / Cr 4000 2000, Cr 4010 6000, Cr 2100 1120. (Round 3 code filled shipping 6000, then ALL VAT 2240.)
- Later refund of the last 9120 against the correction: VAT = all that is left (1120), goods 2000, shipping 6000, Cr tender 9120. Every account ends at 0.

## Cases (expected result = the books of a CONTROL order refunded the ordinary way; the test compares every account net)

| #   | Refund method          | VAT        | Later refund       | Correction lines                                                     | Later refund lines                                | Ends as   |
| --- | ---------------------- | ---------- | ------------------ | -------------------------------------------------------------------- | ------------------------------------------------- | --------- |
| 1   | cash                   | none       | none               | Dr tender K / Cr 4000, 4010 kept                                     | -                                                 | control   |
| 2   | cash                   | 14%        | none               | Dr tender K / Cr kept 4000, 4010, 2100 (pro-rata VAT)                | -                                                 | control   |
| 3   | cash                   | none       | the rest           | as 1                                                                 | Dr 4000 / 4010 / Cr tender, clamped to correction | all 0     |
| 4   | cash                   | 14%        | the rest           | as 2                                                                 | VAT = what the correction holds                   | all 0     |
| 5   | cash                   | 14%        | a part of the rest | as 2                                                                 | VAT pro rata over kept total                      | control   |
| 6   | card (original method) | 14%        | none               | as 2, tender = the card clearing account of the sale                 | -                                                 | control   |
| 7   | store credit           | none / 14% | none / the rest    | as 1 / 2 plus tender entry Dr cash / Cr 2160 for the refunded amount | later refund as the store-credit path books it    | control   |
| 8   | wallet-paid sale       | any        | any                | none: reported `wallet_paid_sale`                                    | -                                                 | untouched |
| 9   | sale not reversed      | any        | any                | none: reported `sale_not_reversed`                                   | -                                                 | untouched |

## Test

ONE table-driven test, rows above x (with / without VAT) x (no later refund / rest / part): for each row, build the defect and repair it,
build a control order refunded the ordinary way with the same amounts, and assert (a) every account net is equal, (b) the trial
balance is balanced, (c) the detector is clear, (d) a second run posts nothing. Red proof: restore the old fill order (shipping, then
all VAT) and the old `saleCredits`; rows 2, 4, 5, 6 must fail.

## Not in this change

Whole-order events on a reversed sale (still skipped, flagged), COGS (reported as `cogsReversed`), any ledger edit.
