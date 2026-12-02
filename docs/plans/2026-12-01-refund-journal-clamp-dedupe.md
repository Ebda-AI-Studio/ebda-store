# Refund-journal clamp dedupe, no-line returns routed, admin money-route guard widened

Register rows 802 + 803 (money path, rule 19: never abort on an external money fact, record, clamp, alert).

## What must work

- `recordClampedRefundJournal` records and alerts ONCE per refund (`source` is unique per refund). A journal-repair re-run, a replayed job or a retried op no longer writes another review event and pages again for a refund that clamped to zero.
- A completed return with no lines on a partly-returned order is ROUTED through the amount-only op (`journalAmountOnlyRefund`, keyed on the return id, like refund-replay.ts), not skipped as unresolved.
- The admin money-route guard (store#1234, `refund-paths-permission-sweep.test.ts`) reads every `*.routes.ts` router, not only `admin*`, and single-quoted, double-quoted and template paths; its refund-route sweep too. A refund path outside admin is covered by the `orders:refund` sweep, a repair/journal path needs an allowlist entry (the two finance manual-journal routes are allowlisted with an asserted MFA + store_admin chain).
- The refund-journal-repair test restores the accounting switch, the plan gate and the config table even when a test fails halfway (try/finally in the tests plus an afterEach safety net).

## Known limit

The dedupe record is the `refund_reconcile_review` payment event, so it needs a payment on the order (every paid order has one). A refund on an order with no payment row still alerts each time; there is nowhere to record it.

## Done means

Each new assertion fails when its fix is reverted (shown locally and listed in the PR).
