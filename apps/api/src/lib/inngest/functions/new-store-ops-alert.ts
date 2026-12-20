import { config } from '../../../config';
import { sendAlert } from '../../../services/alerts.service';
import type { JobDef } from '../../jobs/types';
import logger from '../../logger';
import { NEW_STORE_JOINED_EVENT } from '../../new-store-ops-alert';
import { inngest } from '../client';

export const newStoreOpsAlert: JobDef = inngest.createFunction(
  {
    id: 'new-store-ops-alert',
    name: 'New merchant store: notify platform operators',
    idempotency: 'event.data.storeId',
    // Telegram has no sendMessage idempotency key. Don't resend an ambiguous response; the
    // Workflow instance prevents duplicate events and replays from re-running a completed step.
    retries: 0,
    triggers: [{ event: NEW_STORE_JOINED_EVENT }],
  },
  async ({ event, step }) => {
    const storeId = event.data?.storeId;
    if (
      typeof storeId !== 'string' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(storeId) ||
      config.nodeEnv !== 'production' ||
      process.env.DEV_STATS === '1'
    )
      return;
    return step.run('notify-operators', async () => {
      const adminUrl = new URL(`/stores/${storeId}`, config.adminUrl);
      const outcome = await sendAlert({
        level: 'info',
        scope: 'platform',
        source: 'onboarding.store-created',
        title: 'A new merchant store joined Ebda Store',
        body: `The merchant created a store. It may not be live yet. View in Store Admin: ${adminUrl}`,
        throttleBy: storeId,
      });
      if (outcome === 'failed' || outcome === 'skipped')
        logger.warn({ storeId, outcome }, '[new-store-ops-alert] not delivered');
      return outcome;
    });
  }
);
