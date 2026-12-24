import { cfBindings } from '../cf/bindings';
import { ciSurface, mediaSurface } from '../cf/erasure/surfaces';
import type { R2BucketLike } from '../cf/erasure/types';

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
