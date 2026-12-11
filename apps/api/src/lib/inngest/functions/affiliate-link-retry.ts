import type { JobDef } from '../../jobs/types';
import { runInStoreCtx } from '../../jobs/store-db';
import {
  AFFILIATE_LINK_RETRY_EVENT,
  affiliateService,
  type AffiliateLinkRetry,
} from '../../../services/affiliate.service';
import { inngest } from '../client';

/**
 * An order whose affiliate link failed after it was placed (`AffiliateService.linkPlacedOrder`). The jobs queue tries again with
 * backoff; when the retries are spent the job layer alerts and the message stays in the dead-letter queue. Safe to repeat: an
 * order is linked once and a commission is claimed once.
 */
export const affiliateLinkRetry: JobDef = inngest.createFunction(
  {
    id: 'affiliate-link-retry',
    name: 'Affiliates: link an order whose link failed at checkout',
    retries: 6,
    triggers: [{ event: AFFILIATE_LINK_RETRY_EVENT }],
  },
  async ({ event, step }) => {
    const data = event.data as AffiliateLinkRetry;
    return step.run('link', () =>
      runInStoreCtx(data.storeId, () => affiliateService.retryLink(data))
    );
  }
);
