/**
 * The subscription fields `recordManualPayment` OVERWRITES, and the snapshot of them kept on the ledger row (`raw.previousSub`).
 *
 * A full void of a payment that still owns its period puts the subscription back to exactly this state (recordManualRefund), in ONE place: no
 * field is re-written by hand there, so a field the payment starts writing can never be forgotten by the void. The guard test
 * (tests/unit/payment-snapshot-guard.test.ts) fails when `recordManualPayment` writes a field that is not in this list.
 */
// pq-allow(unused-export): tests/unit/payment-snapshot-guard.test.ts diffs it against the fields recordManualPayment writes
export const PAYMENT_SNAPSHOT_FIELDS = [
  'planCode',
  'status',
  'billingInterval',
  'currentPeriodStart',
  'currentPeriodEnd',
  'billingAnchorDay',
  'trialEndsAt',
  'pendingPlanCode',
  'pendingBillingInterval',
  'cancelAtPeriodEnd',
  'dunningAttempts',
  'nextRetryAt',
  'billingMethod',
] as const;

type PaymentSnapshotField = (typeof PAYMENT_SNAPSHOT_FIELDS)[number];
const DATE_FIELDS = new Set<string>([
  'currentPeriodStart',
  'currentPeriodEnd',
  'trialEndsAt',
  'nextRetryAt',
]);

/** JSON-safe copy of the fields (dates as ISO text); null when the store had no subscription row. */
export function snapshotSubscription(
  sub: Partial<Record<PaymentSnapshotField, unknown>> | null | undefined
): Record<string, string | number | boolean | null> | null {
  if (!sub) return null;
  const out: Record<string, string | number | boolean | null> = {};
  for (const k of PAYMENT_SNAPSHOT_FIELDS) {
    const v = sub[k];
    out[k] =
      v instanceof Date
        ? v.toISOString()
        : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
          ? v
          : null;
  }
  return out;
}

/**
 * True only when EVERY snapshotted field of the subscription still equals the "after" snapshot the payment recorded: nothing the merchant, the
 * billing cycle or an operator did since (a cancellation, a plan change, a dunning step) is hidden behind a restore. No "after" on the
 * ledger row (an older row) is never "unchanged".
 */
export function unchangedSincePayment(
  sub: Partial<Record<PaymentSnapshotField, unknown>> | null | undefined,
  after: unknown
): boolean {
  const now = snapshotSubscription(sub);
  if (!now || !after || typeof after !== 'object') return false;
  const a = after as Record<string, unknown>;
  return PAYMENT_SNAPSHOT_FIELDS.every(k => (now[k] ?? null) === (a[k] ?? null));
}

/** The update data that puts a snapshot back (dates parsed again); null when `raw` carries no usable snapshot (an older ledger row). */
export function restoreDataFrom(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const snap = raw as Record<string, unknown>;
  if (typeof snap.planCode !== 'string') return null;
  const data: Record<string, unknown> = {};
  for (const k of PAYMENT_SNAPSHOT_FIELDS) {
    const v = snap[k];
    data[k] = DATE_FIELDS.has(k) && typeof v === 'string' ? new Date(v) : (v ?? null);
  }
  return data;
}
