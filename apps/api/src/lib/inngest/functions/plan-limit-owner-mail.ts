import { sendOverLimitMail } from '../../../services/plan-limit.service';
import type { JobDef } from '../../jobs/types';
import logger from '../../logger';
import { inngest } from '../client';

/**
 * "You passed your plan's monthly order limit", to the shop owner: one durable run per marked month.
 *
 * Once: `noticeId` (the shop and the moment the month was marked) is the run id, so every over-limit order that hands it over
 * starts the same run. Never lost: no "sent" mark is taken before the send, and no order waits for it. Ten retries, 10 s
 * doubling, cover an outage of almost three hours; after that the run fails and `alerts-failure-watch` pages.
 */
export const planLimitOwnerMail: JobDef = inngest.createFunction(
  {
    id: 'plan-limit-owner-mail',
    name: 'Monthly order limit passed: email to the shop owner',
    idempotency: 'event.data.noticeId',
    retries: 10,
    triggers: [{ event: 'plan/order-limit.passed' }],
  },
  async ({ event, step }) => {
    const data = (event.data ?? {}) as Parameters<typeof sendOverLimitMail>[0];
    if (!data.storeId) {
      logger.warn({ event: event.name }, '[plan-limit-owner-mail] event without a shop, skipped');
      return;
    }
    return step.run('send', () => sendOverLimitMail(data));
  }
);
