import type { JobDef } from '../../jobs/types';
import { runInStoreScope } from '@ebda/database';
import logger from '../../logger';
import { inngest } from '../client';
import {
  failJob,
  REQUESTS_PER_INSTANCE,
  runImportChunk,
} from '../../../services/shopify-import.service';

/**
 * Shopify cloner: read the merchant's public source store and create DRAFT products, one chunk of products per durable step.
 *
 *  - The cursor (page, offset) lives on the job row, so a replayed or resumed step continues where the last one stopped.
 *  - Pacing: a 1 second sleep after every chunk (about one request/second to the source, plus the image fetches inside a
 *    chunk); a 429 pauses for the source's Retry-After (bounded) instead of retrying in a loop.
 *  - A failed job is never left orphaned: `onFailure` marks it failed, and the read-side sweep catches anything that dies
 *    without even that. Products land as drafts only; nothing here publishes.
 */
const MAX_CHUNKS = 1100; // 5,000 products at 5 per chunk, plus pauses and page turns

export const shopifyImportRun: JobDef = inngest.createFunction(
  {
    id: 'shopify-import-run',
    name: 'Shopify import: copy a public store catalogue as drafts',
    retries: 1,
    concurrency: { key: 'event.data.storeId', limit: 1 },
    triggers: [{ event: 'shopify-import/started' }],
    onFailure: async ({ event }) => {
      const d = event.data?.event?.data as { jobId?: string; storeId?: string } | undefined;
      if (d?.jobId && d.storeId) await failJob(d.storeId, d.jobId, 'JOB_FAILED');
    },
  },
  async ({ event, step }) => {
    const { jobId, storeId } = (event.data ?? {}) as { jobId?: string; storeId?: string };
    if (!jobId || !storeId) {
      logger.warn('shopify-import/started fired without ids');
      return { skipped: 'missing-ids' };
    }
    let chunks = 0;
    let used = 0;
    for (; chunks < MAX_CHUNKS; chunks++) {
      const r = await step.run(`chunk-${chunks}`, () =>
        runInStoreScope(storeId, () => runImportChunk(storeId, jobId))
      );
      if (r.done) return { chunks: chunks + 1 };
      used += r.requests ?? 0;
      if (used >= REQUESTS_PER_INSTANCE) {
        // A Workflow instance is allowed about 10,000 calls: past the budget the run continues in a FRESH instance (the job
        // row holds the cursor; only the next event of the same store runs, the concurrency key is 1).
        await step.run('continue', () =>
          inngest.send({ name: 'shopify-import/started', data: { jobId, storeId } } as never)
        );
        return { chunks: chunks + 1, continued: true };
      }
      await step.sleep(`pace-${chunks}`, `${Math.min(Math.max(r.pauseSec ?? 1, 1), 600)}s`);
    }
    await step.run('cap', () => failJob(storeId, jobId, 'RUN_CAP'));
    return { chunks, capped: true };
  }
);
