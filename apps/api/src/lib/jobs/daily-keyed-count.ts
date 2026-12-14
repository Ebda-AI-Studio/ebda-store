/**
 * Arguments + idempotency key of the once-a-UTC-day keyed counts the hourly order-created stuck sweep asks a store's Durable
 * Object for (journal reconcile, COD receipt reconcile).
 *
 * The money-op marker refuses a key reused with OTHER arguments (`IDEMPOTENCY_KEY_REUSED`, packages/repo/src/do/keyed-op.ts).
 * The key is per UTC day, so every argument must be a function of that day ONLY: an argument built from `Date.now()` differs
 * on every hourly tick and the second tick of the day failed the job with "key used for another operation" (prod alert
 * 2026-12-02, order-created-stuck-sweep, group 7-money). A same-day tick is then a genuine replay and returns the stored count.
 */
const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` (UTC) of `nowMs`, and the start of that UTC day in ms. */
export function utcDay(nowMs: number): { day: string; dayStartMs: number } {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return { day, dayStartMs: Date.parse(`${day}T00:00:00.000Z`) };
}

/** COD receipts still missing for orders paid before the repair window (measured from the start of the UTC day). */
export function codReceiptStaleCountCall(
  nowMs: number,
  repairMaxAgeDays: number
): { args: { day: string; paidBeforeMs: number; sinceMs: number }; key: string } {
  const { day, dayStartMs } = utcDay(nowMs);
  const paidBeforeMs = dayStartMs - repairMaxAgeDays * DAY_MS;
  return {
    args: { day, paidBeforeMs, sinceMs: paidBeforeMs - 365 * DAY_MS },
    key: `cod-receipt-stale:${day}`,
  };
}

/** Sale journals still missing for orders paid before the repair window. */
export function journalStaleCountCall(
  nowMs: number,
  maxAgeHours: number
): { args: { day: string; maxAgeHours: number }; key: string } {
  const { day } = utcDay(nowMs);
  return { args: { day, maxAgeHours }, key: `journal-stale:${day}` };
}
