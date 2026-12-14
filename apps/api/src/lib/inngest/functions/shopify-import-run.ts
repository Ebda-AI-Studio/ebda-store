import type { JobDef } from '../../jobs/types';
import { runInStoreScope } from '@ebda/database';
import logger from '../../logger';
import { inngest } from '../client';
import { failJob, HANDOVER, runImportChunk } from '../../../services/shopify-import.service';

/**
 * Shopify cloner: read the merchant's public source store and create DRAFT products, one chunk of products per durable step.
 *
 *  - The cursor (page, offset) lives on the job row, so a replayed or resumed step continues where the last one stopped.
 *  - Pacing: a 1 second sleep after every chunk (about one request/second to the source, plus the image fetches inside a
 *    chunk); a 429 pauses for the source's Retry-After (bounded) instead of retrying in a loop.
 *  - A failed job is never left orphaned: `onFailure` marks it failed, and the read-side sweep catches anything that dies
 *    without even that. Products land as drafts only; nothing here publishes.
 */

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
    // One instance runs at most HANDOVER.chunks steps (it hands over below). The whole-run limit (RUN_CAP) is counted by the service
    // in the job's cursor, so it holds across every instance of the same job.
    for (; ; chunks++) {
      const r = await step.run(`chunk-${chunks}`, () =>
        runInStoreScope(storeId, () => runImportChunk(storeId, jobId))
      );
      if (r.done) return { chunks: chunks + 1 };
      used += r.requests ?? 0;
      if (chunks + 1 >= HANDOVER.chunks || used >= HANDOVER.requests) {
        // A Workflow instance is allowed 10,000 subrequests and a step costs about 20 per image and 55 per product (measured), so the
        // run hands over after a small fixed number of steps or the estimated budget, far inside the limit. It continues in a FRESH
        // instance: the job row holds the cursor, the byte budget and the claims; only the next event of the store runs (key 1).
        // a pause the source asked for (429 Retry-After) is served before the hand-over, never skipped by it
        if (r.pauseSec)
          await step.sleep(`pace-${chunks}`, `${Math.min(Math.max(r.pauseSec, 1), 600)}s`);
        await step.run('continue', () =>
          inngest.send({ name: 'shopify-import/started', data: { jobId, storeId } } as never)
        );
        return { chunks: chunks + 1, continued: true };
      }
      await step.sleep(`pace-${chunks}`, `${Math.min(Math.max(r.pauseSec ?? 1, 1), 600)}s`);
    }
  }
);
