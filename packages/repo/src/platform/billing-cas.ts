// Guarded single-statement writes on the platform D1's billing tables (Ruling INSTAPAY-AUTO-1). On D1 the router's `updateMany` is a
// SELECT of primary keys followed by an UPDATE by key, with no guard in the statement, so two racing writers would both "win". Each write
// here is ONE statement whose guard is in its WHERE (or its PRIMARY KEY), and the returned `changes` says whether this caller won.
// Callers: apps/api/src/services/billing/claim-cas.ts and instapay-auto-confirm.service.ts (D1 path only; Postgres keeps `updateMany`).

/** The slice of a D1 binding these writes use (D1Database / a test double). */
export interface D1Run {
  prepare(sql: string): {
    bind(...values: unknown[]): { run(): Promise<{ meta?: { changes?: number } }> };
  };
}

const changes = async (d1: D1Run, sql: string, ...values: unknown[]): Promise<number> =>
  Number(
    (
      await d1
        .prepare(sql)
        .bind(...values)
        .run()
    ).meta?.changes ?? 0
  );

/** The columns a guarded claim write may set: the column names go into the SQL text, so they come from this list only. */
const CLAIM_COLUMNS = new Set([
  'status',
  'payer_reference',
  'review_note',
  'reviewed_by',
  'reviewed_at',
  'billing_event_id',
  'updated_at',
]);

/**
 * `UPDATE manual_payment_claims SET <sets>` on a claim that is still `pending` and whose `reviewed_by` is `takenBy` (null: nobody took it).
 * A person who confirmed or rejected the claim in the meantime makes this a no-op (0), never an overwrite. Returns the rows changed.
 */
export function updatePendingClaim(
  d1: D1Run,
  a: { storeId: string; claimId: string; takenBy: string | null },
  sets: ReadonlyArray<readonly [string, unknown]>
): Promise<number> {
  const bad = sets.filter(([c]) => !CLAIM_COLUMNS.has(c)).map(([c]) => c);
  if (bad.length || !sets.length)
    throw new Error(`updatePendingClaim: no or unknown column(s): ${bad.join(', ')}`);
  const vals: unknown[] = sets.map(([, v]) => v);
  const cols = sets.map(([c], i) => `${c} = ?${i + 1}`);
  vals.push(a.claimId, a.storeId);
  let taken = 'reviewed_by IS NULL';
  if (a.takenBy !== null) {
    vals.push(a.takenBy);
    taken = `reviewed_by = ?${vals.length}`;
  }
  return changes(
    d1,
    `UPDATE manual_payment_claims SET ${cols.join(', ')}
      WHERE id = ?${sets.length + 1} AND store_id = ?${sets.length + 2} AND status = 'pending' AND ${taken}`,
    ...vals
  );
}

/**
 * A short lease in `system_settings` (primary key = `id`): a lease older than `ttlMs` is a crashed holder and is cleared first, then ONE
 * conditional insert decides who holds it. True = this caller holds it with `token`; release it with `releaseSettingsLease`.
 */
export async function takeSettingsLease(
  d1: D1Run,
  a: { id: string; token: string; now: number; ttlMs: number }
): Promise<boolean> {
  await changes(
    d1,
    'DELETE FROM system_settings WHERE id = ? AND created_at < ?',
    a.id,
    a.now - a.ttlMs
  );
  return (
    (await changes(
      d1,
      "INSERT OR IGNORE INTO system_settings (id, key, value, category, created_at, updated_at) VALUES (?, ?, ?, 'billing', ?, ?)",
      a.id,
      a.id,
      a.token,
      a.now,
      a.now
    )) > 0
  );
}

/** Releases a lease only if it still holds this caller's token (a lease taken over after a crash is not released by the old holder). */
export async function releaseSettingsLease(
  d1: D1Run,
  a: { id: string; token: string }
): Promise<void> {
  await changes(d1, 'DELETE FROM system_settings WHERE id = ? AND value = ?', a.id, a.token);
}

/** The one compare-and-set of a revert: `auto_confirmed` -> `reverted`. Returns 1 for the caller that won, 0 for everyone else. */
export function revertAutoConfirmation(
  d1: D1Run,
  a: {
    storeId: string;
    id: string;
    actor: string;
    reason: string;
    now: number;
    graceUntil: number;
  }
): Promise<number> {
  return changes(
    d1,
    "UPDATE instapay_auto_confirmations SET state = 'reverted', reverted_at = ?, reverted_by = ?, revert_reason = ?, grace_until = ?, updated_at = ? WHERE id = ? AND store_id = ? AND state = 'auto_confirmed'",
    a.now,
    a.actor,
    a.reason,
    a.graceUntil,
    a.now,
    a.id,
    a.storeId
  );
}
