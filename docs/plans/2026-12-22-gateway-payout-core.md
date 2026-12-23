# Card payout core (register row 629)

Builds the card-company half of [the 2026-11-14 plan](2026-11-14-gateway-payout-postings.md), Kashier first
(`KASHIER-ONLY-1222`), with made-up files only (`PAYOUT-PAPERS-1`). It records deposits; it moves no money.

## One payout, one entry

| Account                            | Debit                                         | Credit                                      |
| ---------------------------------- | --------------------------------------------- | ------------------------------------------- |
| 1030 Bank Main                     | the net deposit                               |                                             |
| 5810 Payment Gateway Fees          | fees and their VAT                            | fees given back                             |
| 1010 card clearing                 | booked refunds                                | booked sales                                |
| 2170 Unapplied Settlement Receipts | taken, no booked refund; an earlier shortfall | received, no open sale; a payout below zero |

A payout of exactly 0 has no bank line. All zeros post nothing.

## What changed from the 2026-11-14 plan

- **The match key is our own order reference.** For Kashier `payments.transaction_id` holds the merchant order id, so the
  file's order column comes first and Kashier's id second. Two payments under one reference are not matched.
- **The caps come from the ledger, per order.** Sales clear at most what the first sale entry put on 1010. Refunds clear at
  most what the order's own entries took off it. `refunded_amount` is not used: it also counts cash refunds.
- **A payout is posted whole or held whole.** Held: an unreadable line, another currency, a total that disagrees, a future
  date, books switched off, a possible hand-typed twin, or a failed posting. Its lines are saved; it uses no cap; the same
  file tries again.
- **A deposit that looks booked already is asked about, both ways.** A hand-typed payout of the same amount within 10 days
  holds the import (`possible_manual_entry`). So does a posted payout of the same company and amount within 10 days under
  another reference (`possible_duplicate`). Typing a payout that was imported answers `409 PAYOUT_ALREADY_IMPORTED`. The
  merchant confirms each payout by its reference and the reason shown (`confirmSeparate`), never a whole file at once. If both
  reasons apply, answering the first shows the second.
- **An unclear sign is not guessed.** A positive amount on a refund, chargeback, fee or carried-over row may be money taken or
  given back. If the file states no total, the payout is held (`sign_unclear`). With a total, a wrong guess is a mismatch.
- **No payout reference in the file:** the key is `day:<date>`. A second, different file for that day is a conflict, never a
  second deposit.

## Same file twice, and undo

The payout reference is unique per store and company while the payout stands. Same content: nothing changes. Other content: a
conflict, nothing changes. Undo mirrors the entry, frees matched bank lines and the reference, and keeps the rows.

## The way out of 2170 for a parked chargeback

A person settles one line, with a reason and a recent sign-in. It books an entry; no money moves and no order changes.

- `booked`: the refund is in the books by now. Debit 1010, credit 2170, at most the refund room left on the order.
- `loss`: the merchant accepts it. Debit 5920 Write-off, credit 2170. Refused (`409 REFUND_IN_BOOKS`) while the order has a
  booked refund no payout line used, because that cost is in the books already.

If the refund is booked after the loss, the line comes back for review (`refund_booked_after_loss`, counted in
`lossesToReview`): take the loss back, then settle as `booked`.

For the accountant before the first shop: does a lost chargeback need its own account (5920 also holds stock write-offs), and
what happens to the VAT of the lost sale?

A line's open amount is read from the ledger, so settling twice changes nothing. A settlement can be taken back (a dispute won
later). Undoing the payout takes its settlements back too.

## Not in this change

- An admin screen, also for the two confirmations and for settling a line.
- Money received that no sale explains can only be cleared by undoing the import and repeating it.
- A proven file format. Column names in `gateway-settlement-parser.ts` are assumptions; `verified` stays false until one real
  file has been read.
- A sale booked after its payout was imported stays on 2170 until the import is undone and repeated.
