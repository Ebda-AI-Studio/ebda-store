# GET /stores/:id/billing: faster reads, same answer

Measured on the live admin on 2026-12-22: 2.3 to 5.1 s. Which read is slow is **not measured**.

## What changes

- The route's independent reads start together (they ran one after the other): payable-store check, usage,
  plan list, subscription state, store status.
- `?view=plan` answers the plan's name and code from one read. Used by the plan row on Settings and Features.
- Nothing is cached, so a payment shows on the next request.
- Same card: the billing page's underlined links become 44 px targets.

## Not in this change

- The reads inside `getSubscriptionBillingState` (store#1663 is changing that function).
- The banner and the plan meters share one full request; a smaller answer for the banner waits for that work.
