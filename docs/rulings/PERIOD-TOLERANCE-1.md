# PERIOD-TOLERANCE-1

Ruling PERIOD-TOLERANCE-1 (2026-12-02, Opus review of #1314 relayed by the controller) - amends PERIOD-INTERVALS-1: the interval count of an explicit manual period is rounded up, with a fixed 3-day tolerance.

Rule. `intervalsCovered` (`apps/api/src/services/billing/period.ts`) returns the smallest k such that `end <= (start + k calendar intervals, month-end clamped) + 3 days` (`PERIOD_TOLERANCE_MS`); beyond that it rounds up to k + 1. An operator's "a month" of 30 days starting Jan 29-31 (which runs past the clamped end of February) is therefore 1 interval, one month + 3 days is 1, one month + 4 days is 2. The tolerance is a constant, not a setting, and gives away at most 3 days of paid time per payment. It applies to both paths of PERIOD-INTERVALS-1: the no-claim price x intervals, and the claim path's "longer than one claim interval" refusal.

Alternatives considered and not taken: round up with no tolerance (refused a 30-day "month" for three days of the year), a percentage tolerance, and a month picker instead of free dates in the admin form.

Evidence: `tests/unit/billing-period-intervals.test.ts` (Jan 29-31 + 30 days = 1; month + 3 days = 1; month + 4 days = 2; month-end clamp, leap Feb 29 start, yearly) and the workerd + D1 cases in `apps/api/workers-test/manual-payment-amount-guard-d1.test.ts` (30 days at the 1-month price is recorded; 36 days is 2 intervals and refused). `tests/integration/signup-funnel.test.ts` keeps its 30-day explicit periods, which only pass because of this tolerance. Cost if wrong: an operator can record up to 3 days of access beyond the paid interval without a reason; too small a tolerance would refuse or double-charge an ordinary 30-day month.
