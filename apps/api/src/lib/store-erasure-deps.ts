import { cfBindings } from '../cf/bindings';
import { eraseStorePlatformData, type D1Like } from '../cf/erasure/platform-subject';
import { paymentsSurface } from '../cf/erasure/surfaces';
import { paymentsErasurePort } from '../services/billing/payments-erasure';
import { redis } from '../services/redis.service';
import { dropStoreDeadLetters } from './dead-letter';
import { purgeStoreVectors } from './search/purge-store-vectors';
import { purgeTaxChangeRecords } from './tax-change-purge';
import { purgeStoreCi, purgeStoreMedia, purgeStorePrivateFiles } from './store-media-purge';
import { storeDo } from './store-backend';
import type { anonymiseDeletedStore } from './store-delete-post-commit';

type AnonymiseDeps = Parameters<typeof anonymiseDeletedStore>[1];

/**
 * The steps `anonymiseDeletedStore` runs after a store's delete committed (PDPL, Rulings FOLD-ERASURE-2 and STORE-LIFECYCLE-1), in ONE
 * place: `StoreService.delete` runs them right after the commit and the owner deletion's job RESUMES them (from the durable
 * "erasure pending" marker) when the process died in between. Every step is idempotent.
 *
 * Which steps apply: the platform D1 rows (staff, API keys, invite addresses, the card reference), the payer fields of InstaPay receipts
 * and claims, the Vectorize product vectors, the VAT-change records, the R2 media, the private files, the failed mails and texts and the customer-intelligence objects hold the store's
 * people or payment instruments WHEREVER the store lived, and no store-side cascade reaches them, so they run for EVERY store. Only the
 * StoreDO's own anonymisation (`eraseDo`) is limited to a store that lived on its Durable Object. `evict` (the cache eviction, supplied by
 * the caller because it lives in StoreService) is the last step and never fails the run (a cache that cannot be evicted expires on its TTL).
 */
export function storeErasureDeps(
  storeId: string,
  opts: {
    ownerUserId: string;
    wasOnDo: boolean;
    evict?: (storeId: string) => Promise<void>;
  }
): AnonymiseDeps {
  void storeId;
  return {
    ...(opts.wasOnDo
      ? {
          eraseDo: async (id: string, requestId: string) =>
            (
              storeDo(id) as unknown as {
                eraseSubject(
                  s: Record<string, unknown>
                ): Promise<{ refused?: unknown; remaining: number }>;
              }
            ).eraseSubject({
              kind: 'merchant',
              requestId,
              storeId: id,
              ownerUserId: opts.ownerUserId,
            }),
        }
      : {}),
    eraseD1: async id => {
      const d1 = (cfBindings() as { PLATFORM_DB?: D1Like } | undefined)?.PLATFORM_DB;
      if (d1) await eraseStorePlatformData(d1, id);
    },
    // the surface scrubs, then counts what is left; anything above 0 fails the step
    erasePayments: (id, requestId) =>
      paymentsSurface(paymentsErasurePort, async () => [id]).eraseSubject({
        kind: 'merchant',
        requestId,
        storeId: id,
        ownerUserId: opts.ownerUserId,
      }),
    purgeVectors: id => purgeStoreVectors(id),
    purgeTaxChange: id => purgeTaxChangeRecords(id),
    purgeMedia: (id, requestId) => purgeStoreMedia(id, requestId, opts.ownerUserId),
    purgePrivateFiles: (id, requestId) => purgeStorePrivateFiles(id, requestId, opts.ownerUserId),
    purgeFailedMessages: async id => {
      if (!cfBindings()) return 0; // Node tests, like the bucket steps
      const client = redis.isAvailable() ? redis.getClient() : null;
      if (!client) throw new Error('the failed-message lists are not reachable');
      return dropStoreDeadLetters(client, id);
    },
    purgeCi: (id, requestId) => purgeStoreCi(id, requestId, opts.ownerUserId),
    ...(opts.evict ? { evictCaches: opts.evict } : {}),
  };
}
