# RECEIPT-PERIOD-START-1: where the paid period starts after a receipt waited

Decided by the controller on 2026-12-08. Code: `manualPeriodFor` and `receiptWaitedOpen` in
`apps/api/src/services/billing/account.service.ts`.

- The store stayed open while a plan receipt waited for our review: the new period starts at the old due date,
  so the waiting days are paid days. Also after rejected receipts, as long as the store is still open.
- The store was paused: the new period starts at the approval, as before.
- A payment before the due date still starts at the due date. No period that already runs changes.
- The super-admin queue, the suggestion in the payment form and the recorded payment use this one rule. The
  next due date and its reminders follow from the recorded period.
- A receipt that waited longer than the paid period gives a period that is already over at the approval.

Proof: `apps/api/workers-do/receipt-keeps-shop-open-d1.test.ts` (workerd + D1).
