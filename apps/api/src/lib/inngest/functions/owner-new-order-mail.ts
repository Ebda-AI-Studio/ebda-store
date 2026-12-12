import type { JobDef } from '../../jobs/types';
import logger from '../../logger';
import { sendOwnerNewOrderMail } from '../../owner-new-order-mail';
import { inngest } from '../client';

/**
 * "Email me every new order": one durable run per ORDER.
 *
 * Once: the order id is the run id (`idempotency`), so a second event for the same order starts nothing (an InstaPay order
 * that is confirmed, a cash order that is marked paid, the hourly check in order-created-stuck-sweep).
 * Never lost: there is no "already sent" mark to take before the send. A run that breaks off anywhere is run again by the
 * Workflow; if it broke off after the mail was queued but before that was recorded, the owner gets it twice, which is
 * better than not at all. Ten retries, 10 s doubling, cover an outage of almost three hours; after that the run pages.
 *
 * `order/placed` is sent for an order the owner has to act on before `order/created` exists for it (InstaPay, waiting for the
 * transfer) and by the hourly check.
 */
export const ownerNewOrderMail: JobDef = inngest.createFunction(
  {
    id: 'owner-new-order-mail',
    name: 'Order placed: email to the shop owner',
    idempotency: 'event.data.orderId',
    retries: 10,
    triggers: [{ event: 'order/created' }, { event: 'order/placed' }],
  },
  async ({ event, step }) => {
    const { orderId, storeId } = (event.data ?? {}) as { orderId?: string; storeId?: string };
    if (!orderId || !storeId) {
      logger.warn({ event: event.name }, '[owner-new-order-mail] event without ids, skipped');
      return;
    }
    return step.run('send', () => sendOwnerNewOrderMail({ storeId, orderId }));
  }
);
