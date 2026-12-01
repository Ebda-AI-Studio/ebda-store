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

export interface OpenClaimSet {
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
