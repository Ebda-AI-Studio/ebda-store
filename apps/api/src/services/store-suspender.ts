import { withStore } from '@ebda/database';

/**
 * Who suspended a store (Ruling ACCOUNT-CLOSE-2): billing (its owner may ask for the deletion) or us (the deletion waits for our
 * approval). `billingSuspendedReason` alone cannot say: billing sets it, and an admin who suspends the paused store later changes
 * only the status, so the reason stays. The admin's `suspension` note, written since the pause began, tells the two apart.
 *
 * FAIL CLOSED: a suspension with no reason, a reason we do not know, or no readable start counts as ours, and a failed read throws.
 */
/**
 * THE SWITCH (Ruling ACCOUNT-CLOSE-2, for the owner of the platform to decide). `true`: an owner's request to delete a store we
 * suspended is recorded and HELD until a super admin releases it (store-deletion.service.ts, `releaseHeldDeletion`). `false`: the
 * request is refused as it always was. Either way the owner is told, and the legal hold (LEGAL-STOP-1223) outranks both.
 */
export const PLATFORM_SUSPENSION_HOLDS_DELETION: boolean = true;

const BILLING_PAUSES: readonly string[] = ['unpaid', 'over_store_limit'];
export const isBillingPause = (reason: string | null | undefined): boolean =>
  BILLING_PAUSES.includes(reason ?? '');

interface SuspensionFacts {
  id: string;
  status: string;
  billingSuspendedReason?: string | null;
  billingSuspendedAt?: Date | string | number | null;
  platformSuspendedReason?: string | null;
}

export async function suspendedByPlatform(store: SuspensionFacts): Promise<boolean> {
  if (store.status !== 'suspended') return false;
  // our recorded hold (SUSPEND-TWO-HOLDS-1222): a bill can be dated after it, and the note below would then read as older than the pause
  if (store.platformSuspendedReason != null) return true;
  if (!isBillingPause(store.billingSuspendedReason)) return true;
  const since = new Date(store.billingSuspendedAt ?? NaN).getTime();
  if (Number.isNaN(since)) return true;
  const note = await withStore(store.id, tx =>
    tx.trustRequest.findFirst({
      where: { storeId: store.id, kind: 'suspension' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })
  );
  return !!note && !(new Date(note.createdAt).getTime() < since);
}

/**
 * An admin suspends a store that carries a billing reason: leave the note above when the caller left none (only one of the three
 * admin writers takes a reason). Whatever its status is now: an admin who reopened a paused store left the reason on it, so the
 * new suspension would read as billing's. Called before the status is written, like the caller's own note.
 */
export async function noteAdminSuspension(store: SuspensionFacts): Promise<void> {
  if (await suspendedByPlatform({ ...store, status: 'suspended' })) return;
  await withStore(store.id, tx =>
    tx.trustRequest.create({ data: { kind: 'suspension', storeId: store.id, message: null } })
  );
}
