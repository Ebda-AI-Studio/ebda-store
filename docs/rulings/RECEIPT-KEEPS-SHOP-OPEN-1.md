# RECEIPT-KEEPS-SHOP-OPEN-1: a receipt that waits for our review keeps the store open

Decided by Ahmad on 2026-12-08 ("yes"). Code: `apps/api/src/services/billing/receipt-hold.ts`.

- An InstaPay receipt for a plan that waits for our review keeps the store open, with no time limit. While it
  waits the billing job writes nothing and the subscription stays due.
- Our team gets one alert per day until every waiting plan receipt is answered, also when the job runs twice.
- Not a hold: an add-on receipt, a transfer older than the last payment, a reference that already paid for
  something.
- A clearer photo of a transfer we rejected for this store is a new receipt and holds, within the limit below.
- Default, open for Ahmad to change: a receipt rejected after the due date gives 3 days to send the right one.
  At most 2 rejected receipts per due date do; a third receipt neither holds nor gives time.
- A receipt sent after the pause does not open the store. The approval does, at once.

Proof: `apps/api/workers-do/receipt-keeps-shop-open-d1.test.ts` (workerd + D1).
