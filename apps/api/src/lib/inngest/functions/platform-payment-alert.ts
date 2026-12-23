import { runInStoreScope, withStore } from '@ebda/database';
import { formatMoney } from '@ebda/shared';
import { config } from '../../../config';
import { sendAlert } from '../../../services/alerts.service';
import { OneSignalService } from '../../../services/onesignal.service';
import type { JobDef } from '../../jobs/types';
import logger from '../../logger';
import { PLATFORM_PAYMENT_WAITING_EVENT } from '../../platform-payment-alert';
import { inngest } from '../client';

/** Where the operator reviews it: the "Payment claims" tab of the super-admin billing page. */
const reviewUrl = () => new URL('/billing-events?tab=claims', config.adminUrl).toString();

/**
 * A store's InstaPay payment to Ebda waits for a person: alert the platform operator at once, on the two channels every other operator
 * alert already uses (the Telegram chat and the admin app push to every super_admin device). Before this the only word was the daily
 * reminder of the billing job, so a store that had paid waited until the operator happened to look.
 *
 * Separate steps: a push that has to be retried never sends the Telegram message twice. A claim somebody already decided sends nothing.
 */
export const platformPaymentAlert: JobDef = inngest.createFunction(
  {
    id: 'platform-payment-alert',
    name: 'InstaPay payment to Ebda: alert the platform operator',
    idempotency: 'event.data.claimId',
    retries: 2,
    triggers: [{ event: PLATFORM_PAYMENT_WAITING_EVENT }],
  },
  async ({ event, step }) => {
    const { storeId, claimId } = (event.data ?? {}) as { storeId?: string; claimId?: string };
    if (!storeId || !claimId) {
      logger.warn({ data: event.data }, 'platformPaymentAlert: missing ids');
      return { skipped: 'missing-ids' };
    }
    const payment = await step.run('load', () =>
      runInStoreScope(storeId, () =>
        withStore(storeId, async tx => {
          const claim = await tx.manualPaymentClaim.findFirst({
            where: { id: claimId, storeId },
            select: { status: true, amountMinor: true, planCode: true },
          });
          if (claim?.status !== 'pending') return null;
          const store = await tx.store.findUnique({
            where: { id: storeId },
            select: { name: true, slug: true },
          });
          return {
            storeName: store?.name ?? storeId,
            slug: store?.slug,
            amountMinor: claim.amountMinor,
            addon: claim.planCode.startsWith('addon:'),
          };
        })
      )
    );
    if (!payment) return { skipped: 'not-waiting' };

    const telegram = await step.run('telegram', () =>
      sendAlert({
        level: 'p1',
        scope: 'store',
        store: { id: storeId, name: payment.storeName, slug: payment.slug },
        source: 'billing.instapay_receipt_waiting',
        title: 'A store paid by InstaPay: review the receipt',
        body: `${formatMoney(payment.amountMinor, 'en')} for ${payment.addon ? 'an add-on' : 'its plan'}. Nothing is activated until you approve it: ${reviewUrl()}`,
        throttleBy: claimId,
      })
    );
    if (telegram === 'failed' || telegram === 'skipped')
      logger.warn({ storeId, claimId, telegram }, '[platform-payment-alert] Telegram not sent');

    const push = await step.run('push', () =>
      OneSignalService.notifySuperAdminsOfPlatformPayment({
        storeId,
        claimId,
        storeName: payment.storeName,
        amountMinor: payment.amountMinor,
        addon: payment.addon,
        url: reviewUrl(),
      })
    );
    return { telegram, push };
  }
);
