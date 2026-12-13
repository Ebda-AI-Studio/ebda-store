import type { Prisma } from '@ebda/database';
import { cfBindings } from '../../cf/bindings';
import { platformFamilyOnD1 } from '../platform/cutover';

/**
 * The compare-and-set on a manual-payment claim that nobody has taken: `pending` AND `reviewed_by IS NULL`.
 *
 * Why this is not the ORM's claim `updateMany`: on the platform D1 the prisma-lite `updateMany` is TWO statements, a
 * `SELECT id ... WHERE <full predicate>` and then `UPDATE ... WHERE id = ?` with NO status or reviewer condition. A reject and an
 * approval that meet between those two statements both "win", and the later UPDATE overwrites the earlier decision (a granted
 * add-on behind a rejected claim). Here the predicate is part of the ONE `UPDATE`, so the database decides and `changes()` is the
 * answer. Off D1 (no binding) the ORM call is kept.
 *
 * Used by the reject (it closes the claim) and by the approval's "take" (it only stamps the reviewer). Never for any other write.
 */
type ClaimD1 = {
  prepare(sql: string): {
    bind(...v: unknown[]): { run(): Promise<{ meta?: { changes?: number } }> };
  };
};

interface OpenClaimSet {
  /** set only by a reject */
  status?: 'rejected';
  payerReference?: string;
  reviewNote?: string;
  reviewedBy: string;
  reviewedAt: Date;
}

export async function updateOpenClaim(
  tx: Prisma.TransactionClient,
  a: { storeId: string; claimId: string; set: OpenClaimSet }
): Promise<{ count: number }> {
  const db = (cfBindings() as { PLATFORM_DB?: ClaimD1 } | undefined)?.PLATFORM_DB;
  if (!db || !(await platformFamilyOnD1('payments'))) {
    return tx.manualPaymentClaim.updateMany({
      where: { id: a.claimId, storeId: a.storeId, status: 'pending', reviewedBy: null },
      data: a.set,
    });
  }
  const cols: string[] = [];
  const vals: unknown[] = [];
  const put = (col: string, v: unknown) => {
    vals.push(v);
    cols.push(`${col} = ?${vals.length}`);
  };
  if (a.set.status) put('status', a.set.status);
  if (a.set.payerReference !== undefined) put('payer_reference', a.set.payerReference);
  if (a.set.reviewNote !== undefined) put('review_note', a.set.reviewNote);
  put('reviewed_by', a.set.reviewedBy);
  put('reviewed_at', a.set.reviewedAt.getTime());
  put('updated_at', Date.now());
  vals.push(a.claimId, a.storeId);
  const res = await db
    .prepare(
      `UPDATE manual_payment_claims SET ${cols.join(', ')}
        WHERE id = ?${vals.length - 1} AND store_id = ?${vals.length} AND status = 'pending' AND reviewed_by IS NULL`
    )
    .bind(...vals)
    .run();
  return { count: res.meta?.changes ?? 0 };
}

/**
 * Two more guarded writes on a claim the AUTOMATIC path took (`reviewed_by` = its actor while the claim is still `pending`). Same reason as
 * `updateOpenClaim`: the predicate is part of the ONE `UPDATE`, so a person who confirmed or rejected the claim in the meantime wins and
 * `changes()` says so (a plain read-then-write would clear that person's `reviewed_by`).
 *  - `releaseTakenClaim`: give the claim back to the human flow (clear the take).
 *  - `confirmTakenClaim`: finish a claim whose payment IS recorded in the ledger (`billing_event_id` = that row), instead of handing it back.
 */
async function guardedTakenUpdate(
  tx: Prisma.TransactionClient,
  a: { storeId: string; claimId: string; by: string },
  orm: Prisma.ManualPaymentClaimUpdateManyMutationInput,
  sets: Array<[string, unknown]>
): Promise<{ count: number }> {
  const db = (cfBindings() as { PLATFORM_DB?: ClaimD1 } | undefined)?.PLATFORM_DB;
  if (!db || !(await platformFamilyOnD1('payments'))) {
    return tx.manualPaymentClaim.updateMany({
      where: { id: a.claimId, storeId: a.storeId, status: 'pending', reviewedBy: a.by },
      data: orm,
    });
  }
  const cols = sets.map(([c], i) => `${c} = ?${i + 1}`);
  const vals: unknown[] = sets.map(([, v]) => v);
  vals.push(a.claimId, a.storeId, a.by);
  const n = vals.length;
  const res = await db
    .prepare(
      `UPDATE manual_payment_claims SET ${cols.join(', ')}
        WHERE id = ?${n - 2} AND store_id = ?${n - 1} AND status = 'pending' AND reviewed_by = ?${n}`
    )
    .bind(...vals)
    .run();
  return { count: res.meta?.changes ?? 0 };
}

export const releaseTakenClaim = (
  tx: Prisma.TransactionClient,
  a: { storeId: string; claimId: string; by: string }
) =>
  guardedTakenUpdate(tx, a, { reviewedBy: null, reviewedAt: null }, [
    ['reviewed_by', null],
    ['reviewed_at', null],
    ['updated_at', Date.now()],
  ]);

export const confirmTakenClaim = (
  tx: Prisma.TransactionClient,
  a: { storeId: string; claimId: string; by: string; billingEventId: string; at: Date }
) =>
  guardedTakenUpdate(
    tx,
    a,
    { status: 'confirmed', billingEventId: a.billingEventId, reviewedAt: a.at },
    [
      ['status', 'confirmed'],
      ['billing_event_id', a.billingEventId],
      ['reviewed_at', a.at.getTime()],
      ['updated_at', Date.now()],
    ]
  );
