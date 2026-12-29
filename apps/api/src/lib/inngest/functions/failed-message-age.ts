import type { JobDef } from '../../jobs/types';
import { inngest } from '../client';
import { redis } from '../../../services/redis.service';
import { failedMessageExpiryOn, sweepFailedMessages } from '../../failed-message-age';
import logger from '../../logger';

/**
 * Daily count of failed mails and SMS older than 30 days (lib/failed-message-age.ts). It removes them only when
 * FAILED_MESSAGE_EXPIRY_APPLY=true. No store table is opened. One idempotent unit, so no `step.run`; a failure retries the run.
 */
export const failedMessageAge: JobDef = inngest.createFunction(
  {
    id: 'failed-message-age-daily',
    name: 'Count failed mails and SMS past the 30 day limit (removal is off by default)',
    retries: 1,
    concurrency: { limit: 1 },
    triggers: [{ cron: '30 4 * * *' }],
  },
  async () => {
    const client = redis.getClient();
    // a red run, never a silent zero
    if (!client) throw new Error('failed-message-age: the key store is not available');
    const apply = failedMessageExpiryOn();
    const counts = await sweepFailedMessages(client, Date.now(), apply);
    logger.info({ apply, ...counts }, '[failed-message-age] done');
    return { apply, ...counts };
  }
);
