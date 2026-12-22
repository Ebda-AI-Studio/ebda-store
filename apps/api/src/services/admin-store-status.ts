/**
 * A super admin changes a store's status: the ONE path behind `PATCH /stores/:id/status`, `PATCH /admin/stores/:id/status` and
 * `PUT /admin/stores/:id` (SUSPEND-TWO-HOLDS-1222). Two of the three used to suspend a store without a reason, so the merchant read
 * none and nobody could tell the suspension from a billing pause later. Each route writes its own audit line with
 * `statusAuditDetails`.
 */
import { withStore } from '@ebda/database';
import { AppError } from '../middleware/error-handler';
import { featureService } from './feature.service';
import { assertDeliveryBeforeOpening } from './store-opening';
import { StoreService } from './store.service';
import {
  closeAppealsOnReactivation,
  recordSuspension,
  type TrustDb,
} from './trust-requests.service';

type AdminStatus = 'active' | 'inactive' | 'suspended';

/** The refusals, before anything is written: a suspension needs a reason, an opening needs a delivery price. */
export async function assertAdminStatusChange(
  storeId: string,
  status: AdminStatus,
  reason: string | undefined
): Promise<void> {
  if (status === 'suspended' && !reason) {
    const messageEn = 'Write the reason for the suspension. The merchant reads it';
    throw new AppError(400, 'SUSPENSION_REASON_REQUIRED', messageEn, {
      messageEn,
      messageAr: 'اكتب سبب الإيقاف. التاجر هيقراه',
    });
  }
  if (status === 'active') await assertDeliveryBeforeOpening(storeId);
}

/**
 * A13 ordering (Ruling TRUST-2). The Store row and the request notes cannot share one transaction: the Store is written through
 * D1 + its Durable Object, the notes through the platform D1 client. So the note write goes FIRST and FAILS LOUD: a suspension never
 * lands without its reason row, and a reactivation never lands with the appeal still open (which would block every future appeal
 * through the one-open-appeal unique). The failure modes left are harmless and self-healing on retry: an unused note on a store that
 * never got suspended (getSuspension answers `suspended: false`), or an appeal closed on a store still suspended (the merchant can
 * file again).
 */
export async function changeStatusAsAdmin(input: {
  storeId: string;
  status: AdminStatus;
  reason?: string;
  actor: { userId: string };
}) {
  const { storeId, status, reason, actor } = input;
  const current = await withStore(storeId, tx =>
    tx.store.findUnique({ where: { id: storeId }, select: { status: true } })
  );
  if (!current) throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found');
  await assertAdminStatusChange(storeId, status, reason);
  await withStore(storeId, async tx => {
    const trustDb = tx as unknown as TrustDb;
    if (status === 'suspended')
      await recordSuspension(trustDb, storeId, actor, reason, current.status === 'suspended');
    else await closeAppealsOnReactivation(trustDb, storeId);
  });
  const store = await StoreService.setStatus(storeId, status);
  // store.status doesn't change the resolved feature map, but downstream gates read it via the same path on the next request
  await featureService.invalidateCache(storeId).catch(() => {});
  return store;
}

/** What every admin status change writes to the audit trail; `stillPausedFor` = the hold ended, an open bill keeps it closed. */
export function statusAuditDetails(
  store: { status: string; billingSuspendedReason?: string | null },
  asked: AdminStatus,
  reason: string | undefined
) {
  return {
    asked,
    newStatus: store.status,
    ...(reason && { reason }),
    ...(asked !== 'suspended' &&
      store.status === 'suspended' && {
        stillPausedFor: store.billingSuspendedReason ?? 'unknown',
      }),
  };
}
