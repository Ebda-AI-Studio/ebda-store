import { withStore } from '@ebda/database';

/**
 * THE SWITCH (Ruling ACCOUNT-CLOSE-2, for the owner of the platform to decide). `true`: an owner's request to delete a store the
 * platform suspended is recorded and waits until a super admin releases it. `false`: it runs after the 14 days like any other.
 * The ops alert goes out in both cases.
 */
export const PLATFORM_SUSPENSION_HOLDS_DELETION: boolean = true;

/**
 * Did the PLATFORM suspend this store (abuse, fraud), as opposed to billing (unpaid, over the store limit)? Deleting such a store
 * would take the evidence and the customers' claims with it.
 *
 * The billing reason alone does not answer it: a super admin can suspend a store that is already suspended over billing, and
 * the row keeps its billing reason. The suspension note of that episode (trust_requests, `recordSuspension`) tells them apart.
 * A read that fails throws, so the caller deletes nothing.
 */
export async function suspendedByPlatform(storeId: string): Promise<boolean> {
  return withStore(storeId, async tx => {
    const store = await tx.store.findUnique({
      where: { id: storeId },
      select: { status: true, billingSuspendedReason: true, billingSuspendedAt: true },
    });
    if (store?.status !== 'suspended') return false;
    if (!store.billingSuspendedReason) return true;
    const note = await tx.trustRequest.findFirst({
      where: {
        storeId,
        kind: 'suspension',
        createdAt: { gte: store.billingSuspendedAt ?? new Date(0) },
      },
      select: { id: true },
    });
    return note !== null;
  });
}
