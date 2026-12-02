import { cfBindings } from '../cf/bindings';
import { eraseStorePlatformData, type D1Like } from '../cf/erasure/platform-subject';
import { paymentsErasurePort } from '../services/billing/payments-erasure';
import { purgeStoreVectors } from './search/purge-store-vectors';
import { purgeTaxChangeRecords } from './tax-change-purge';
import { purgeStoreCi, purgeStoreMedia } from './store-media-purge';
import { storeDo } from './store-backend';
import type { anonymiseDeletedStore } from './store-delete-post-commit';

type AnonymiseDeps = Parameters<typeof anonymiseDeletedStore>[1];

/**
 * The steps `anonymiseDeletedStore` runs after a store's delete committed (PDPL, Rulings FOLD-ERASURE-2 and STORE-LIFECYCLE-1), in ONE
 * place: `StoreService.delete` runs them right after the commit and the owner deletion's job RESUMES them (from the durable
 * "erasure pending" marker) when the process died in between. Every step is idempotent. A store that never lived on its Durable Object
 * has no DO, platform or payer data to anonymise here (its people go with the delete's own cascade): only the VAT-change records and
 * the media apply.
 */
export function storeErasureDeps(
  storeId: string,
  opts: { ownerUserId: string; wasOnDo: boolean }
): AnonymiseDeps {
  const purgeMedia = (id: string, requestId: string) =>
    purgeStoreMedia(id, requestId, opts.ownerUserId);
  const purgeCi = (id: string, requestId: string) => purgeStoreCi(id, requestId, opts.ownerUserId);
  if (!opts.wasOnDo)
    return { purgeTaxChange: id => purgeTaxChangeRecords(id), purgeMedia, purgeCi };
  void storeId;
  return {
    eraseDo: async (id, requestId) =>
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
    eraseD1: async id => {
      const d1 = (cfBindings() as { PLATFORM_DB?: D1Like } | undefined)?.PLATFORM_DB;
      if (d1) await eraseStorePlatformData(d1, id);
    },
    erasePayments: (id, requestId) => paymentsErasurePort.scrub([id], requestId),
    purgeVectors: id => purgeStoreVectors(id),
    purgeTaxChange: id => purgeTaxChangeRecords(id),
    purgeMedia,
    purgeCi,
  };
}
