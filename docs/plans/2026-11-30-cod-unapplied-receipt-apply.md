# COD unapplied receipt: apply once the order is paid (2026-11-30)

Defect: a courier statement line imported before the order is delivered posts DR 1030 / DR 5700 / CR 2170 (unapplied). When the
order is later paid, its sale posts DR 1020 / CR revenue. Nothing clears 2170 against 1020, so 2170 stays credit and 1020 stays
debit for an order that is delivered, paid and fully remitted.

## What must work

- Statement first, then delivered / mark-paid (single + bulk): after the sale posts, DR 2170 / CR 1020 for min(parked for this
  order, open on 1020 for this order). Both accounts clear for a matching amount.
- Delivered first, statement second: unchanged (the statement credits 1020 directly, no apply entry).
- Idempotent: the same event twice, a re-import of the same file, a second sale post: no second apply entry.
- Amount mismatch: statement lower -> apply the statement amount, rest of 1020 stays open; higher -> apply the receivable, the
  rest stays on 2170; neither account is driven past zero for the order.

## Flows exercised

Node (node:sqlite, real DO schema) and workerd (real StoreDO): statement-then-delivery, delivery-then-statement,
statement-then-mark-paid, re-import after delivery (self-heal), same event twice, amount mismatch low/high, suspected duplicate.

## Design

- ONE helper `applyUnappliedCodReceipts` (ledger.ts), amounts recomputed from the ledger (`planCodReceiptApplication`), lines tied
  to the remittance rows (ref cod_remittances), entry `source cod_remittance`, `sourceId cod_apply:<order>:<n>` (no migration:
  the source CHECK already allows it).
- Called from `postOrderSaleJournal` (the one place the 1020 debit is born: delivered, Mark paid single + bulk, the post-payment
  fan-out and the repair job all end there) and from the statement import (self-heal on re-import).
- Never aborts the sale posting; a failure is reported on the result (`codReceiptApplyError`).
- Read-only detector op `codUnappliedReceipts` for existing data; the repair itself is a follow-up (no live writes here).
- Not changed: a statement does not pay an order that is not delivered (settleCodFromStatement requires a delivered shipment AND
  a delivered order); suspected-duplicate lines are never applied.

## What must NOT change

Statement-after-delivery postings, the S3-O7 settlement rule, the entry shape of an import, existing journal numbers.

## Done

Node + workerd tests for the flows above with balances for 1020/1030/2170 and DR = CR on every entry; mutation check
(remove the helper calls -> red); detector shape documented in the PR.
