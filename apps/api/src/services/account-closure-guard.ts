import { withStore } from '@ebda/database';
import { ownedStoreIds } from '../lib/definer';
import { FREE_PLAN_CODE } from './billing/period';

/**
 * Subscription states that are (or are about to be) billed. `comped` is a free grant and `canceled` has stopped,
 * so neither makes closing the owner's account a billing problem.
 */
const BILLED_SUBSCRIPTION_STATUSES: readonly string[] = ['active', 'past_due', 'trialing'];

/**
 * The ONE answer to "is this store still billed?" for closing an account and for deleting a store. The free plan never is,
 * whatever its status: a super admin who assigns `free` leaves it `active`, and cancelling it answers NOTHING_TO_CANCEL, so
 * counting it would lock the owner in for good (Ruling ACCOUNT-CLOSE-2).
 */
export function isBilledSubscription(
  sub: { status: string; planCode: string } | null | undefined
): boolean {
  return (
    !!sub && sub.planCode !== FREE_PLAN_CODE && BILLED_SUBSCRIPTION_STATUSES.includes(sub.status)
  );
}

/**
 * The live stores `ownerId` owns whose subscription is still billed (OFFBOARD-1, Ruling OFFBOARD-1). Closing an
 * owner account with one of these would leave a paying store with no owner to cancel, pay or receive its invoices.
 * Shared by `DELETE /auth/me` and the merchant account-closure trigger so both refuse on the same predicate.
 */
export async function liveBilledStoresOf(ownerId: string): Promise<string[]> {
  const owned = await ownedStoreIds(ownerId);
  const billed: string[] = [];
  for (const storeId of owned) {
    const sub = await withStore(storeId, tx =>
      tx.storeSubscription.findUnique({
        where: { storeId },
        select: { status: true, planCode: true },
      })
    );
    if (isBilledSubscription(sub)) billed.push(storeId);
  }
  return billed;
}

export const OWNER_HAS_BILLED_STORE_MESSAGE_AR =
  'مش هينفع تقفل حسابك دلوقتي لأنك مالك متجر شغال وعليه اشتراك مدفوع. الغي الاشتراك من صفحة الفوترة، ولما يخلص امسح المتجر من إعداداته، وبعدها اقفل حسابك.';
