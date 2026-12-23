/**
 * What a store DELETION does after its Postgres transaction committed (Rulings NZ-D14, NZ-D15, NZ-D17): the D1 directory row stops
 * resolving. MARKED deleted for a DO store (its data is retained and the StoreDO was already CLOSED atomically BEFORE the Postgres
 * delete, by `closeDoIfNoMoney`), removed for a Postgres store. There is no code path here that wipes a DO. A physical purge is a
 * separate retention job after the legal period (plan N-24).
 * Retries (idempotent); a persistent failure is a P1 alert naming the store, because a deleted store that keeps resolving fails OPEN
 * and the reconciler never deletes a `do` row.
 */
import logger from './logger';
import { sendAlert } from '../services/alerts.service';
import { retireStoreDirectoryRow } from './store-directory-sync';

const ATTEMPTS = 3;

export async function finishStoreDeletion(
  input: { storeId: string; wasOnDo: boolean },
  deps: {
    retireDirectory?: (id: string, opts: { soft: boolean }) => Promise<void>;
    alert?: (title: string, body: string) => Promise<unknown> | unknown;
  } = {}
): Promise<{ directory: boolean }> {
  const retire = deps.retireDirectory ?? retireStoreDirectoryRow;
  const alert =
    deps.alert ??
    ((title: string, body: string) =>
      sendAlert({ level: 'p1', source: 'store.delete.post_commit', title, body }));
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      await retire(input.storeId, { soft: input.wasOnDo });
      return { directory: true };
    } catch (err) {
      logger.warn(
        { err, storeId: input.storeId, attempt },
        '[STORE_DELETE] directory retire failed'
      );
    }
  }
  await alert(
    'Deleted store still resolvable (D1 directory row not retired)',
    `store ${input.storeId}: D1 update failed ${ATTEMPTS}x; mark or remove the stores row by hand.`
  );
  return { directory: false };
}

/**
 * PDPL anonymisation of a DELETED DO store (Rulings FOLD-ERASURE-2, RETENTION-1): runs AFTER the delete committed, because it cannot
 * be rolled back (a failed delete reopens the DO; anonymised rows would stay anonymised). Four independent steps, each retried and
 * each a P1 alert when it cannot finish, none able to stop the others:
 *   1. the StoreDO: buyer + merchant contact data anonymised, account / cart / consent data deleted, fiscal / VAT / payment rows KEPT
 *   2. the platform D1 rows of the store (memberships, API keys, invitee addresses, card reference)
 *   3. the platform payer fields (InstaPay receipts, manual-payment claims), anonymised not deleted
 *   4. the store's product vectors in Vectorize (embeddings of product text; cost + stale data)
 *   5. the store's VAT-registration change records (platform `system_settings` rows + the private evidence object)
 * Idempotent, so a retry or a second delete call converges.
 */
export async function anonymiseDeletedStore(
  storeId: string,
  deps: {
    eraseDo?: (
      storeId: string,
      requestId: string
    ) => Promise<{ refused?: unknown; remaining: number }>;
    eraseD1?: (storeId: string) => Promise<void>;
    /** The platform payer fields, through the erasure job's own payments surface: throws while any row still holds a payer value. */
    erasePayments?: (storeId: string, requestId: string) => Promise<{ remaining: number }>;
    /** The store's product vectors in Vectorize (P2-7): idempotent, throws on failure so the retry + P1 alert apply. */
    purgeVectors?: (storeId: string) => Promise<unknown>;
    /** The store's VAT-registration change records (a pending request, its private evidence object, the decision notice): platform rows with a legal name and a registration number. */
    purgeTaxChange?: (storeId: string) => Promise<unknown>;
    /** The store's R2 media (`stores/<id>/`), through the erasure job's own media surface: throws while any object remains. */
    purgeMedia?: (storeId: string, requestId: string) => Promise<{ remaining: number }>;
    /** The store's PRIVATE files (`stores/<id>/` in the private bucket: transfer receipts, tax papers). Same contract as `purgeMedia`. */
    purgePrivateFiles?: (storeId: string, requestId: string) => Promise<{ remaining: number }>;
    /** The store's failed mails and texts on the dead-letter lists (addresses and bodies). Idempotent, throws on failure. */
    purgeFailedMessages?: (storeId: string) => Promise<unknown>;
    /** The store's customer-intelligence objects in `CI_BUCKET` (outcomes per order, the aggregate prefix), through the erasure job's own CI surface. */
    purgeCi?: (storeId: string, requestId: string) => Promise<{ remaining: number }>;
    /** Evicts the store's cached lookups (slug, domain, public storefront caches). Best effort: never fails the run. */
    evictCaches?: (storeId: string) => Promise<void>;
    alert?: (title: string, body: string) => Promise<unknown> | unknown;
    requestId?: string;
  }
): Promise<{ failed: string[] }> {
  const alert =
    deps.alert ??
    ((title: string, body: string) =>
      sendAlert({ level: 'p1', source: 'store.delete.anonymise', title, body }));
  const requestId = deps.requestId ?? `store-delete-${storeId}`;
  const failed: string[] = [];
  const step = async (name: string, fn: () => Promise<void>) => {
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        await fn();
        return;
      } catch (err) {
        logger.warn({ err, storeId, attempt }, `[STORE_DELETE] anonymise ${name} failed`);
      }
    }
    failed.push(name);
  };
  if (deps.eraseDo) {
    const eraseDo = deps.eraseDo;
    await step('store-do', async () => {
      const r = await eraseDo(storeId, requestId);
      if (r.refused) throw new Error('refused: money in flight');
      if (r.remaining > 0) throw new Error(`${r.remaining} row(s) remain`);
    });
  }
  if (deps.eraseD1) {
    const eraseD1 = deps.eraseD1;
    await step('platform-d1', () => eraseD1(storeId));
  }
  if (deps.erasePayments) {
    const erasePayments = deps.erasePayments;
    await step('platform-payments', async () => {
      const r = await erasePayments(storeId, requestId);
      if (r.remaining > 0) throw new Error(`${r.remaining} payer row(s) remain`);
    });
  }
  if (deps.purgeVectors) {
    const purgeVectors = deps.purgeVectors;
    await step('vectorize', async () => void (await purgeVectors(storeId)));
  }
  if (deps.purgeTaxChange) {
    const purgeTaxChange = deps.purgeTaxChange;
    await step('tax-change-records', async () => void (await purgeTaxChange(storeId)));
  }
  if (deps.purgeMedia) {
    const purgeMedia = deps.purgeMedia;
    await step('media', async () => {
      const r = await purgeMedia(storeId, requestId);
      if (r.remaining > 0) throw new Error(`${r.remaining} media object(s) remain`);
    });
  }
  if (deps.purgePrivateFiles) {
    const purgePrivateFiles = deps.purgePrivateFiles;
    await step('private-files', async () => {
      const r = await purgePrivateFiles(storeId, requestId);
      if (r.remaining > 0) throw new Error(`${r.remaining} private file(s) remain`);
    });
  }
  if (deps.purgeFailedMessages) {
    const purgeFailedMessages = deps.purgeFailedMessages;
    await step('failed-messages', async () => void (await purgeFailedMessages(storeId)));
  }
  if (deps.purgeCi) {
    const purgeCi = deps.purgeCi;
    await step('customer-intelligence', async () => {
      const r = await purgeCi(storeId, requestId);
      if (r.remaining > 0) throw new Error(`${r.remaining} CI object(s) remain`);
    });
  }
  // The cached lookups of the store (by slug and by domain, the public storefront caches): idempotent, and it never fails the run, so it
  // is safe to repeat on a RESUMED run (the process that committed the delete may have died before it got here).
  if (deps.evictCaches) {
    const evictCaches = deps.evictCaches;
    await evictCaches(storeId).catch(() => undefined);
  }
  if (failed.length) {
    await alert(
      'Deleted store still holds personal data',
      `store ${storeId}: anonymisation did not finish for: ${failed.join(', ')}. The deletion job resumes it (idempotent): re-run the store-deletion job for request ${requestId} (the owner deletion keeps a durable "erasure pending" marker), or anonymise by hand.`
    );
    // The caller must NOT report the store as deleted while personal data remains: throw, so the job fails and retries.
    throw new StoreErasureIncompleteError(storeId, failed);
  }
  return { failed };
}

/** Thrown by `anonymiseDeletedStore` when a step could not finish: the deletion is committed but the erasure is not complete. */
class StoreErasureIncompleteError extends Error {
  constructor(
    readonly storeId: string,
    readonly failed: string[]
  ) {
    super(`store ${storeId}: erasure incomplete (${failed.join(', ')})`);
    this.name = 'StoreErasureIncompleteError';
  }
}
