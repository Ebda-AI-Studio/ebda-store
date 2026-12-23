import type { JobDef } from '../../jobs/types';
import { writeBulkRowFields } from '../../../services/ai-autofill.service';
import { replaceTextWithBackup } from '../../../services/catalogue-replace-backup.service';
import { lazyStoreDb, lazyStoreWriter } from '../../jobs/store-db';
import { runInStoreScope } from '@ebda/database';
import { config } from '../../../config';
import { assertAiQuota, isAiQuotaCapError } from '../../ai-quota';
import logger from '../../logger';
import { markProductEdited } from '../../mark-product-edited';
import { callWithRetry } from '../ai-retry';
import { inngest } from '../client';
import { aiRunTotal, productScope } from '../../ai-run-estimate';
import { generateProductAltText } from '../../ai/product-alt-text-generator';
import { AiTextWithheld } from '../../ai/true-facts';
import { AppError } from '../../../middleware/error-handler';
import { BULK_AI_BATCH_SIZE, chunk } from '../batch-utils';
import { invalidateStoreProductCaches } from '../../public-cache';

/**
 * Catalogue-wide image alt-text sweep (Gemini Vision).
 *
 * Walks every active product, looks at up to IMAGES_PER_PRODUCT_CAP images
 * (ordered by position) that are still missing `alt`, and asks Gemini
 * Vision to write a concise, descriptive alt string for each. A product
 * whose capped image set is already fully alt-filled is skipped entirely
 * (no Gemini calls). `ProductImage` has no AI-vs-human provenance field, so
 * — like category assignment — an image that already has `alt` (however it
 * got there) is NEVER overwritten, regardless of `force`. Re-running the
 * sweep only ever fills gaps left by new images.
 *
 * The per-product image cap protects the Gemini quota from a single
 * many-image product burning the whole sweep's budget; assertAiQuota +
 * the throttle apply PER IMAGE (each is its own Vision call), not per
 * product.
 *
 * Progress is tracked at PRODUCT granularity (matches every other bulk
 * sweep's BulkAiJob shape): a product counts `filled` if at least one of
 * its images got a fresh alt, `skipped` if none needed one, `failed` if
 * every attempted image failed.
 *
 * PR2 — crash-resumable batching. The product id list is loaded ONCE inside
 * `step.run('load-items', ...)`, then split into `BULK_AI_BATCH_SIZE`-sized
 * batches, each processed inside its own `step.run(\`batch-${i}\`, ...)`. A
 * crash mid-sweep resumes at the first unfinished batch. Each product's
 * images are re-read fresh at batch-processing time (not the load-items
 * snapshot) so a retried batch never re-spends a Vision call on an image
 * already alt-filled by a prior attempt.
 */

const ERROR_CAP = 50;
const THROTTLE_MS = parseInt(process.env.AI_BULK_THROTTLE_MS || '2500', 10);
const MODEL = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
const IMAGES_PER_PRODUCT_CAP = 4;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

interface BulkError {
  entityKind: 'product';
  entityId: string;
  entityName: string;
  error: string;
}

interface BatchResult {
  processed: number;
  filled: number;
  skipped: number;
  failed: number;
  errors: BulkError[];
  quotaReached: boolean;
  cancelled: boolean;
}

// NOTE: inferred WITHOUT the `JobDef` contextual type on this
// `const` — annotating that directly here breaks TS's inference of
// `step.run`'s return type when the returned object mixes a plain string[]
// with a richer array-of-objects sibling (the annotation widens the
// contextual type fed into `createFunction`'s generics, and Jsonify then
// collapses the string[] to `unknown[]`). Assigning to the annotated export
// on a separate line avoids feeding the annotation back into inference.
const bulkAiImageAltFn = inngest.createFunction(
  {
    id: 'bulk-ai-image-alt',
    name: 'Bulk: generate image alt-text across catalogue',
    concurrency: { key: 'event.data.storeId', limit: 1 },
    retries: 2,
    triggers: [{ event: 'bulk-ai/image-alt-requested' }],
  },
  async ({ event, step }) => {
    const { jobId, storeId } = event.data as {
      jobId: string;
      storeId: string;
      force?: boolean;
    };

    if (!jobId || !storeId) {
      logger.warn('bulk-ai/image-alt-requested fired without ids');
      return;
    }
    // NEVER-OVERWRITE-1 (Ruling RF-833-2): this sweep never replaces merchant-written content, whatever a caller sends. The
    // `force` flag on the event or the job row is ignored; only empty fields are filled.
    const force = false as boolean;

    return runInStoreScope(storeId, async () => {
      // the store's backend (Ruling CF-JOBS-4): Postgres (`prisma`) or its Durable Object

      const sdb = lazyStoreDb(storeId);

      const sw = lazyStoreWriter(storeId);
      await step.run('mark-running', () =>
        sw.bulkAiJob.update({
          where: { id: jobId, storeId },
          data: { status: 'running', startedAt: new Date() },
        })
      );

      const apiKey = config.googleAiKey;
      if (!apiKey) {
        throw new Error('AI_NOT_CONFIGURED: GOOGLE_GENERATIVE_AI_KEY missing');
      }

      const productIds = await step.run('load-items', async () => {
        const products = await sdb.product.findMany({
          where: productScope.active(storeId),
          select: { id: true },
        });
        await sw.bulkAiJob.update({
          where: { id: jobId, storeId },
          data: { total: aiRunTotal('image-alt', { products: products.length, categories: 0 }) },
        });
        return products.map(p => p.id);
      });

      const batches = chunk(productIds, BULK_AI_BATCH_SIZE);

      const errors: BulkError[] = [];
      let processed = 0;
      let filled = 0;
      let skipped = 0;
      let failed = 0;
      let quotaReached = false;

      for (let i = 0; i < batches.length; i++) {
        const batchIds = batches[i];

        const result: BatchResult = await step.run(`batch-${i}`, async () => {
          const currentJob = await sdb.bulkAiJob.findUnique({
            where: { id: jobId, storeId },
            select: { status: true, userId: true },
          });
          if (currentJob?.status === 'cancelled') {
            return {
              processed: 0,
              filled: 0,
              skipped: 0,
              failed: 0,
              errors: [],
              quotaReached: false,
              cancelled: true,
            };
          }

          // Fresh per-batch read of each product's images — the idempotency
          // re-check. Images already alt-filled by a prior partial attempt
          // (this batch retried, or the per-product endpoint) drop out of
          // `missingAlt` naturally.
          const items = await sdb.product.findMany({
            where: { id: { in: batchIds }, storeId },
            select: {
              id: true,
              name: true,
              nameAr: true,
              images: {
                orderBy: { position: 'asc' },
                take: IMAGES_PER_PRODUCT_CAP,
                select: { id: true, url: true, alt: true },
              },
            },
          });
          const byId = new Map(items.map(p => [p.id, p]));

          let bProcessed = 0;
          let bFilled = 0;
          let bSkipped = 0;
          let bFailed = 0;
          let bQuotaReached = false;
          const bErrors: BulkError[] = [];

          outer: for (const id of batchIds) {
            const product = byId.get(id);
            if (!product) {
              bSkipped++;
              bProcessed++;
              continue;
            }

            const missingAlt = force
              ? product.images
              : product.images.filter(img => !img.alt?.trim());
            if (missingAlt.length === 0) {
              bSkipped++;
              bProcessed++;
              continue;
            }

            let productFilled = 0;
            let productFailed = 0;

            for (const image of missingAlt) {
              try {
                const aiSlot = await assertAiQuota({ storeId, bulk: true });
                try {
                  const alt = await callWithRetry(
                    () =>
                      generateProductAltText(
                        {
                          storeId,
                          imageUrl: image.url,
                          product: { name: product.name, nameAr: product.nameAr },
                        },
                        apiKey,
                        MODEL
                      ),
                    `image-alt:${image.id}`
                  );

                  // the merchant asked for this text: the draft is no longer untouched (lib/mark-product-edited.ts)
                  await markProductEdited(storeId, product.id);
                  if (image.alt?.trim()) {
                    // replace run: the previous alt is backed up in the same atomic write
                    const out = await replaceTextWithBackup(
                      {
                        storeId,
                        userId: currentJob?.userId ?? null,
                        jobId,
                        tool: 'image_alt',
                      },
                      {
                        entityKind: 'product_image',
                        entityId: image.id,
                        productId: product.id,
                        field: 'alt',
                        previous: image.alt,
                        next: alt,
                      }
                    );
                    if (out === 'replaced') productFilled++;
                  } else {
                    // fill-only: guarded write, a merchant edit made during the AI wait wins (NEVER-OVERWRITE-1)
                    await writeBulkRowFields(storeId, 'productImage', image.id, image, { alt });
                    productFilled++;
                  }
                } finally {
                  await aiSlot.release(); // the slot is held until the model call is over (Ruling AI-SLICE-ATOMIC-1)
                }
              } catch (err) {
                if (isAiQuotaCapError(err)) {
                  logger.warn(
                    { storeId, jobId },
                    'bulk-ai-image-alt: quota cap hit, aborting sweep'
                  );
                  bQuotaReached = true;
                  // Tally whatever this product accomplished before the abort,
                  // matching the pre-batch semantics of not counting the
                  // in-flight image, then stop the whole batch.
                  if (productFilled > 0) bFilled++;
                  else if (productFailed > 0) bFailed++;
                  break outer;
                }
                // The guard withheld a text that stated a claim outside the facts: this image is skipped, no failure.
                if (err instanceof AiTextWithheld) continue;
                if (bErrors.length < ERROR_CAP) {
                  bErrors.push({
                    entityKind: 'product',
                    entityId: product.id,
                    entityName: product.name,
                    error:
                      err instanceof AppError
                        ? err.message
                        : 'AI request failed — please try again shortly.',
                  });
                }
                productFailed++;
              }

              await sleep(THROTTLE_MS);
            }

            if (productFilled > 0) bFilled++;
            else if (productFailed > 0) bFailed++;
            else bSkipped++;

            bProcessed++;
          }

          return {
            processed: bProcessed,
            filled: bFilled,
            skipped: bSkipped,
            failed: bFailed,
            errors: bErrors,
            quotaReached: bQuotaReached,
            cancelled: false,
          };
        });

        processed += result.processed;
        filled += result.filled;
        skipped += result.skipped;
        failed += result.failed;
        for (const e of result.errors) {
          if (errors.length < ERROR_CAP) errors.push(e);
        }

        await step.run(`progress-${i}`, () =>
          sw.bulkAiJob.update({
            where: { id: jobId, storeId },
            data: { processed, filled, skipped, failed, errors: errors as object },
          })
        );

        if (result.cancelled) {
          logger.info(
            { jobId, storeId, processed, filled, skipped, failed },
            'bulk-ai-image-alt: cancelled by merchant'
          );
          break;
        }
        if (result.quotaReached) {
          quotaReached = true;
          if (errors.length < ERROR_CAP) {
            errors.push({
              entityKind: 'product',
              entityId: storeId,
              entityName: 'sweep',
              error: 'AI quota cap reached',
            });
          }
          break;
        }
      }

      // A bulk AI sweep rewrites product-facing content (titles, descriptions,
      // SEO, translations, tags, categories, image alt, FAQs) with raw Prisma
      // writes that carry no cache awareness, so the storefront kept serving
      // the pre-sweep copy until the TTL expired. Bust ONCE at the end, never
      // per item — same discipline as bulk-import (a per-row sweep would be an
      // invalidation storm). This also purges the storefront's Next data cache
      // via the tag the public fetches carry.
      await step.run('bust-product-caches', () => invalidateStoreProductCaches(storeId));
      await step.run('finalize', async () => {
        const finalRow = await sdb.bulkAiJob.findUnique({
          where: { id: jobId, storeId },
          select: { status: true },
        });

        await sw.bulkAiJob.update({
          where: { id: jobId, storeId },
          data: {
            status: finalRow?.status === 'cancelled' ? 'cancelled' : 'completed',
            processed,
            filled,
            skipped,
            failed,
            errors: errors as object,
            completedAt: new Date(),
          },
        });
      });

      logger.info(
        { jobId, storeId, filled, skipped, failed, quotaReached },
        'bulk-ai-image-alt complete'
      );
    }); // end runInStoreScope
  }
);
export const bulkAiImageAlt: JobDef = bulkAiImageAltFn;
