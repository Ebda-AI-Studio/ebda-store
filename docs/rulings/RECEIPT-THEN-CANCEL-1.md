# RECEIPT-THEN-CANCEL-1: a cancellation and a waiting InstaPay receipt

Decided by the controller on 2026-12-08, with an addition the same day. Code: `cancellationStays` and `receiptHolds` in
`apps/api/src/services/billing/receipt-hold.ts`, `cancelSubscription` and `endCanceledPlan` in
`subscription-billing.service.ts`, `recordManualPayment` in `account.service.ts`.

While a receipt holds, the cancellation waits for our answer, also past the due date. What the answer does depends on
which step came last:

| Order                        | Approved                                         | Rejected                                                   |
| ---------------------------- | ------------------------------------------------ | ---------------------------------------------------------- |
| Receipt first, then cancel   | The paid period runs, then the plan ends         | The plan ends at once, or on the due date if that is later |
| Cancel first, then a receipt | The cancellation is removed and the plan goes on | The cancellation stays as it was: same dates as above      |

- No refund by itself. The 3 days to send the right receipt are not given to a merchant who cancelled.
- The order is kept, not guessed: every press of cancel writes `store_subscriptions.cancel_requested_at`, and the approval
  compares it with the time the approved receipt was sent. Cancelled before this column existed (NULL): the approval
  removes the cancellation, as before.
- Cancel, receipt, cancel again: the last press counts, so the plan ends with the paid period.
- A payment recorded by hand without a receipt removes the cancellation, as before.
- The cancellation already ended the plan (overdue, and the receipt no longer kept the store open), and we approve that
  receipt later: the paid period runs from the approval, then the plan ends, because the cancellation came last.

Payment due on day 0, receipt first, then cancel:

| Our answer            | Result                                                         |
| --------------------- | -------------------------------------------------------------- |
| Approved on day 5     | Paid from day 0, ends after one month                          |
| Approved on day 12    | Paid from day 5 (RECEIPT-PERIOD-START-1), ends after one month |
| Rejected before day 0 | Ends on day 0                                                  |
| Rejected on day 5     | Ends on day 5                                                  |
| No answer for 12 days | Open, nothing is written                                       |

Cost if wrong: a merchant who wanted to go on loses the plan after a month they paid for, or one who wanted to leave gets
payment requests for a month they do not want. No card is charged in either case, and "Keep my plan" or "Cancel plan"
corrects it. A false receipt keeps a store open until we answer, as RECEIPT-KEEPS-SHOP-OPEN-1 already allows: at most two
rejected receipts for one due date.

Known limit: with one receipt from before the cancellation and one from after it, the page describes the newest, and the
approval follows the receipt that is approved.

Proof: `apps/api/workers-do/receipt-keeps-shop-open-d1.test.ts` (workerd + D1).
