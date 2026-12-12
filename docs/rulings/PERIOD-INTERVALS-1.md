# PERIOD-INTERVALS-1

Ruling PERIOD-INTERVALS-1 (2026-12-02, Opus review relayed by the controller; ports the missing half of #860 onto the BILLING-AMOUNT-GUARD-1 guard of #1067) - a manual payment is checked against the paid time it buys, not against one interval.

Gap. BILLING-AMOUNT-GUARD-1 compared the amount with the plan price (or the claim's amount) for ONE interval. A super admin who also gave an explicit `periodStart` / `periodEnd` could record a 12-month period at the 1-month price and grant a year.

Rule. In `recordManualPayment` (`apps/api/src/services/billing/account.service.ts`), after the replay check and under the subscription row lock:
(1) NO claim: expected = `chargeFor(price).totalMinor` x the intervals an explicit period spans (`intervalsCovered`, `period.ts`: rounded up, calendar months from where paid time RESUMES, `max(now, current paid end, trial end)`, month-end and leap clamps; yearly = 12 months). More than 120 intervals is 400 `INVALID_PERIOD`. A different amount is 409 `AMOUNT_MISMATCH` (with `periodIntervals`) unless `overrideAmountReason` is given; the reason and the expected total land in the ledger `raw`, with `periodIntervals`.
(2) With a claim: the claim fixes BOTH amount and period. Its amount is what the merchant was quoted for ONE interval of the claim's own `billing_interval` (`instapayDetails`), so expected = `claim.amountMinor` with no multiplication, and an explicit period longer than one claim interval is 409 `PERIOD_NOT_IN_CLAIM`. The amount override reason does NOT lift it: a different period needs a new claim.

Evidence: `tests/unit/billing-period-intervals.test.ts` (month-end, leap, yearly, cap) and `apps/api/workers-test/manual-payment-amount-guard-d1.test.ts` (workerd + D1: 12 months at the 1-month price refused with nothing written, 12x recorded as one row, override with a reason, cap, claim with its period recorded, claim with a longer period refused even with a reason, yearly claim unit). Cost if wrong: too strict, a legitimate multi-month prepay needs the override reason (no-claim) or a new claim; too loose, a year of access is granted for one month's money.
