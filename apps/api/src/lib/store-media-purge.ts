import { cfBindings } from '../cf/bindings';
import { ciSurface, mediaSurface } from '../cf/erasure/surfaces';
import type { R2BucketLike } from '../cf/erasure/types';
import { isArchivedDocument, readRecordsManifest, type R2RecordsBucket } from './records-archive';

/**
 * The deleted store's R2 media (`stores/<storeId>/` in `MEDIA_BUCKET`): the SAME surface the PDPL erasure job and the account closure use
 * (`mediaSurface` in cf/erasure/surfaces.ts), not a copy of its listing and deleting. Idempotent; the caller throws when `remaining` > 0 so
 * the retry and the P1 alert apply. Off a Worker (Node tests) there is no bucket and nothing to purge; on a Worker a missing binding is an
 * error, never a silent skip.
 */
export async function purgeStoreMedia(
  storeId: string,
  requestId: string,
  ownerUserId: string
): Promise<{ erased: number; remaining: number }> {
  const bindings = cfBindings() as { MEDIA_BUCKET?: R2BucketLike } | undefined;
  if (!bindings) return { erased: 0, remaining: 0 };
  if (!bindings.MEDIA_BUCKET)
    throw new Error('MEDIA_BUCKET is not bound: the store media was not purged');
  const r = await mediaSurface(bindings.MEDIA_BUCKET).eraseSubject({
    kind: 'merchant',
    requestId,
    storeId,
    ownerUserId,
  });
  return { erased: r.erased, remaining: r.remaining };
}

/**
 * Ruling RECORDS-ARCHIVE-1: a class the records archive holds (tax papers, expense receipts, import files) is deleted only once the
 * archive holds it. This reads the store's manifest and refuses when it is missing, or when it does not list one of those files: a purge
 * that ran before the archive, or after an archive that failed, would destroy the only copy there is. Media is not in the archive and
 * needs no manifest.
 */
async function assertArchiveHoldsRecords(r2: R2BucketLike, storeId: string): Promise<void> {
  const prefix = `stores/${storeId}/`;
  const archived: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await r2.list({ prefix, ...(cursor ? { cursor } : {}), limit: 1000 });
    for (const o of page.objects) {
      const name = o.key.slice(prefix.length);
      if (isArchivedDocument(name)) archived.push(name);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (archived.length === 0) return;
  const manifest = await readRecordsManifest(r2 as unknown as R2RecordsBucket, storeId);
  const held = new Set((manifest?.files ?? []).map(f => f.name));
  const missing = archived.filter(name => !held.has(name));
  if (!manifest || missing.length > 0)
    throw new Error(
      `records archive does not hold ${manifest ? `${missing.length} of ${archived.length}` : archived.length} archived file(s) of store ${storeId}: nothing purged`
    );
}

/**
 * The deleted store's PRIVATE files (`stores/<storeId>/` in `ebda-private`, bound as `STORE_BACKUPS`): transfer receipts with the payer's
 * name, tax papers, expense receipts, import files. Same surface and contract as `purgeStoreMedia`, on the private bucket. The prefix is
 * the store's own folder, so the bucket's other trees (`fiscal-archive/`, `store-do-backups/`, `audit-archive/`) are never listed.
 */
export async function purgeStorePrivateFiles(
  storeId: string,
  requestId: string,
  ownerUserId: string
): Promise<{ erased: number; remaining: number }> {
  const bindings = cfBindings() as { STORE_BACKUPS?: R2BucketLike } | undefined;
  if (!bindings) return { erased: 0, remaining: 0 };
  if (!bindings.STORE_BACKUPS)
    throw new Error('STORE_BACKUPS is not bound: the store private files were not purged');
  await assertArchiveHoldsRecords(bindings.STORE_BACKUPS, storeId);
  const r = await mediaSurface(bindings.STORE_BACKUPS).eraseSubject({
    kind: 'merchant',
    requestId,
    storeId,
    ownerUserId,
  });
  return { erased: r.erased, remaining: r.remaining };
}

/**
 * The deleted store's customer-intelligence objects (`outcomes/v1/store=<id>/` and its aggregate prefix in `CI_BUCKET`): the SAME `ciSurface`
 * merchant erasure the account closure uses. Same contract as `purgeStoreMedia`.
 */
export async function purgeStoreCi(
  storeId: string,
  requestId: string,
  ownerUserId: string
): Promise<{ erased: number; remaining: number }> {
  const bindings = cfBindings() as { CI_BUCKET?: R2BucketLike } | undefined;
  if (!bindings) return { erased: 0, remaining: 0 };
  if (!bindings.CI_BUCKET)
    throw new Error('CI_BUCKET is not bound: the store CI data was not purged');
  const r = await ciSurface(bindings.CI_BUCKET).eraseSubject({
    kind: 'merchant',
    requestId,
    storeId,
    ownerUserId,
  });
  return { erased: r.erased, remaining: r.remaining };
}
