# Stuck sweep: daily keyed counts must take day-only arguments (prod alert 2026-12-02)

- **What must work:** every hourly tick of `order-created-stuck-sweep` on a DO store succeeds; the once-a-day stale counts replay within a day and count afresh the next day.
- **Flows exercised:** sweep tick -> `codReceiptStaleCount` / `journalStaleCount` keyed money ops on the StoreDO (built Worker).
- **Must NOT change:** the keyed-op marker (a key reused with other arguments stays refused), the repair passes, alert wording, the DO ops.
- **Done:** workerd `daily-keyed-count-do.test.ts` (two ticks an hour apart = replay; next day fresh; reuse with other args still 409) and the unit pin in `jobs-money-on-do.test.ts`; both RED on the old argument building.

Root cause: `repairMissingCodReceipts` keyed the count `cod-receipt-stale:<UTC day>` but built `paidBeforeMs` / `sinceMs` from `Date.now()`. The second tick of a day sent the same key with different arguments: `runKeyed` (packages/repo/src/do/keyed-op.ts:64) threw IDEMPOTENCY_KEY_REUSED, the step failed, the job alerted. The journal count already used `{ day, maxAgeHours }` (the op derives its window from the day). Fix: both calls build their arguments in `apps/api/src/lib/jobs/daily-keyed-count.ts` from the UTC day only; the COD window is measured from the start of the day (an order paid in the last hours of the window is counted by the next day's tick).

Class sweep: the only keyed money/stock calls in scheduled functions (`apps/api/src/lib/inngest`, `apps/api/src/lib/jobs`) are these two day-keyed counts.
