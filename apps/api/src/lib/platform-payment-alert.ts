import { sendEventAfterCommit } from './inngest/send-after-commit';

export const PLATFORM_PAYMENT_WAITING_EVENT = 'billing/platform-payment.waiting';

/**
 * A store paid Ebda by InstaPay (a plan, an add-on or an AI pack) and the payment waits for a person: tell the platform operator now.
 * One durable run per claim (the job's idempotency key), so calling this twice for the same payment alerts once. Never throws: the
 * merchant's receipt is already saved, and an alert problem must not turn their upload into an error.
 */
export async function enqueuePlatformPaymentAlert(storeId: string, claimId: string): Promise<void> {
  await sendEventAfterCommit(
    'platform-payment-alert',
    {
      name: PLATFORM_PAYMENT_WAITING_EVENT,
      id: `platform-payment-alert-${claimId}`,
      data: { storeId, claimId },
    },
    { ifUnhookable: 'send' }
  );
}
