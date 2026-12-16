import type { BillingInterval, PaymentClaim } from './types';

/**
 * Row 364: was the receipt for the plan the merchant CHOSE rejected? Read from the claims the page already loads (newest first, as the
 * server orders them): the newest PLAN claim (an add-on claim is never about the plan card) is a rejected one for exactly the pending
 * plan and interval. A rejection of an earlier choice, or of another plan, says nothing about this choice.
 */
export function rejectedChoice(
  claims: readonly Pick<PaymentClaim, 'planCode' | 'billingInterval' | 'status'>[],
  chosen: { pendingPlanCode: string | null; billingInterval: BillingInterval } | null | undefined
): boolean {
  if (!chosen?.pendingPlanCode) return false;
  const newest = claims.find(c => !c.planCode.startsWith('addon:'));
  return (
    newest?.status === 'rejected' &&
    newest.planCode === chosen.pendingPlanCode &&
    newest.billingInterval === chosen.billingInterval
  );
}
