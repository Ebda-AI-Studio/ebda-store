import { withStore } from '@ebda/database';
import { ownedStoreIds } from '../lib/definer';

/**
 * Subscription states that are (or are about to be) billed. `comped` is a free grant and `canceled` has stopped,
 * so neither makes closing the owner's account a billing problem.
 */
export const BILLED_SUBSCRIPTION_STATUSES = ['active', 'past_due', 'trialing'] as const;

/**
 * The live stores `ownerId` owns whose subscription is still billed (OFFBOARD-1, Ruling OFFBOARD-1). Closing an
 * owner account with one of these would leave a paying store with no owner to cancel, pay or receive its invoices.
 * Every route that can end a merchant account asks it through account-closure.service, so all refuse on the same predicate.
 */
export async function liveBilledStoresOf(ownerId: string): Promise<string[]> {
  const owned = await ownedStoreIds(ownerId);
  const billed: string[] = [];
  for (const storeId of owned) {
    const sub = await withStore(storeId, tx =>
      tx.storeSubscription.findUnique({ where: { storeId }, select: { status: true } })
    );
    if (sub && (BILLED_SUBSCRIPTION_STATUSES as readonly string[]).includes(sub.status)) {
      billed.push(storeId);
    }
  }
  return billed;
}
