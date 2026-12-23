import { sendEventAfterCommit } from './inngest/send-after-commit';

export const PLATFORM_PAYMENT_WAITING_EVENT = 'billing/platform-payment.waiting';

/** One event per claim: the claim id is the job's idempotency key, so raising it twice for the same payment alerts once. */
export const platformPaymentWaiting = (storeId: string, claimId: string) => ({
  name: PLATFORM_PAYMENT_WAITING_EVENT as typeof PLATFORM_PAYMENT_WAITING_EVENT,
  id: `platform-payment-alert-${claimId}`,
  data: { storeId, claimId },
});

/**
 * A store paid the platform by InstaPay (a plan, an add-on or an AI pack) and the payment waits for a person: tell the platform operator
 * now. Never throws: the merchant's receipt is already saved, and an alert problem must not turn their upload into an error. Inside a job
 * use `step.sendEvent` with `platformPaymentWaiting` instead: that one is retried.
 */
export async function enqueuePlatformPaymentAlert(storeId: string, claimId: string): Promise<void> {
  await sendEventAfterCommit('platform-payment-alert', platformPaymentWaiting(storeId, claimId), {
    ifUnhookable: 'send',
  });
}
