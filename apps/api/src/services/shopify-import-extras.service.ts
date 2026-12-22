/**
 * Shopify cloner, second half: collections (as categories, with membership), pages, publish and the old-URL redirect rows. The phase handlers are called by `runImportChunk` after the products; each call is ONE bounded durable
 * step (one collection, or one page) and answers what the job must do next. Nothing here touches the job row's status.
 *
 * Crash safety is the same shape as the products: ONE claim row (`pending`, naming the id the entity will have) is written
 * before anything exists; a retried step finds it and, when the entity already exists, ADOPTS it (never deletes or rewrites it:
 * the merchant may have edited it since); only a claim whose entity never got made is redone.
 * Every query carries `storeId` from the caller.
 */
import { randomUUID } from 'node:crypto';
import { storeDb, storeWriter } from '../lib/repo-factory';
import logger from '../lib/logger';
import { invalidateStoreProductCaches } from '../lib/public-cache';
import { purgeShopAfterWrite } from '../lib/shop-purge';
import {
  fetchCollectionProductsPage,
  fetchCollectionsPage,
  fetchPagesPage,
} from '../lib/shopify/client';
import { copyImageToStore, ImageCopyError } from '../lib/shopify/image-copy';
import { htmlToText } from '../lib/shopify/html-text';
import {
  categorySlugForHandle,
  decodedHandle,
  htmlToPageBlocks,
  pageSlugForHandle,
} from '../lib/shopify/page-blocks';
import { AppError } from '../middleware/error-handler';
import { StorageService } from './storage.service';
import { BulkService } from './bulk.service';
import { IMAGE_UPLOAD_MAX_BYTES } from '@ebda/shared';
import { createSlugRedirectIfAbsent } from './slug-redirect.service';
import { deleteR2ObjectIfOrphan } from './r2-cleanup.service';

/** Shopify's two built-in collections: not merchant collections, never imported. */
const SYSTEM_COLLECTIONS = new Set(['frontpage', 'all']);
/** The pages the storefront shows by itself (default text, footer links, sitemap). An imported page never takes one of these names. */
const BUILT_IN_PAGE_SLUGS = new Set([
  'about',
  'privacy',
  'terms',
  'shipping',
  'returns',
  'faq',
  'contact',
]);
/** List pages read per source list: a source that ignores ?page= is not read again and again. */
const MAX_LIST_PAGES = 5;
const MAX_COLLECTIONS = 100;
const MAX_PAGES_IMPORTED = 100;
/** Membership pages read per collection (250 products each): 1,000 products per collection. */
const MEMBERSHIP_PAGES = 4;
/** `in` lists stay far below the store's 100 bound parameters per query. */
const IN_CHUNK = 80;
const PUBLISH_PER_CALL = 400;

type PhaseCursor = { page: number; offset: number; fails: number; pauses: number };
/** What one step cost the job: image bytes pulled, failed image copies, estimated calls (charged to the job's budgets). */
export type Spent = { bytes: number; imageFails: number; reqs: number };
/** What the job still has: the same budgets the products draw on. */
type PhaseBudget = { bytesLeft: number; imageFailsLeft: number };
type PhaseStep = (
  | { kind: 'continue'; cursor: Partial<PhaseCursor>; pauseSec?: number }
  | { kind: 'next' }
) &
  Spent;
const NOTHING: Spent = { bytes: 0, imageFails: 0, reqs: 0 };
/** Estimated calls: one membership page, one copied image (the source fetch, the storage calls, the variants). */
const REQS_PER_MEMBERSHIP_PAGE = 5;
const REQS_PER_IMAGE = 25;
/** Removing one copied file (the same count the products use). */
const REQS_PER_FILE_REMOVAL = 25;
const REQS_PER_ENTITY = 20;
/** The old-URL row: one read for a row that already answers, one write (measured on workerd with margin, N3). */
const REQS_PER_REDIRECT = 4;
/** One group of membership: the lookup of the imported products, then the link rows. */
const REQS_PER_MEMBERSHIP_GROUP = 3;
/**
 * The most calls ONE collection or page step can be estimated to use: the entity, four membership pages, one picture, the slug
 * search at its worst (101), the redirect and every membership group of a full collection (1,000 products). A step of these
 * phases is one entity, so this is the whole step; it must stay under the per-step call budget the products phase stops at.
 */
// pq-allow(unused-export): imported by apps/api/workers-do/shopify-import.test.ts (the guard does not count workerd tests)
export const WORST_EXTRA_STEP_REQS =
  REQS_PER_ENTITY +
  MEMBERSHIP_PAGES * REQS_PER_MEMBERSHIP_PAGE +
  REQS_PER_IMAGE +
  2 * REQS_PER_FILE_REMOVAL +
  101 +
  REQS_PER_REDIRECT +
  Math.ceil((MEMBERSHIP_PAGES * 250) / IN_CHUNK) * REQS_PER_MEMBERSHIP_GROUP;
type PhaseJob = { id: string; sourceShopId: string; sourceUrl: string };

const isUnique = (err: unknown) =>
  (err as { code?: string }).code === 'P2002' || /UNIQUE/i.test(String((err as Error)?.message));

const chunks = <T>(list: T[], size = IN_CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

type ItemKind = 'collection' | 'page' | 'image';

/** The mark on a collection or page the importer KEPT without being sure it is whole or untouched (same word as the products). */
const INCOMPLETE = 'INCOMPLETE_IMPORT';

/** Files of a claim, removed only when nothing in the store still uses them and only from this store's own folder. */
async function dropKeys(storeId: string, keys: string[]) {
  for (const k of keys)
    await deleteR2ObjectIfOrphan(StorageService.getPublicUrl(k), {
      ownerStoreId: storeId,
      ownStoreOnly: true,
    });
}

/** 'no' only when the read answered and found nothing; a failed read is 'unknown' and is treated as "it may exist". */
async function categoryExists(storeId: string, id: string): Promise<'yes' | 'no' | 'unknown'> {
  try {
    const hit = await (
      await storeDb(storeId)
    ).category.findFirst({
      where: { id, storeId },
      select: { id: true },
    });
    return hit ? 'yes' : 'no';
  } catch {
    return 'unknown';
  }
}
async function pageExists(storeId: string, id: string): Promise<'yes' | 'no' | 'unknown'> {
  try {
    const hit = await (
      await storeDb(storeId)
    ).storePage.findFirst({
      where: { id, storeId },
      select: { id: true },
    });
    return hit ? 'yes' : 'no';
  } catch {
    return 'unknown';
  }
}

async function writeFinal(
  storeId: string,
  job: PhaseJob,
  a: {
    kind: ItemKind;
    sourceId: string;
    handle: string | null;
    title: string | null;
    status: 'skipped' | 'failed';
    reasonCode: string;
  }
) {
  try {
    await (
      await storeWriter(storeId)
    ).shopifyImportItem.create({
      data: claimData(storeId, job, a, {
        status: a.status,
        reasonCode: a.reasonCode,
        entityId: null,
      }),
    });
  } catch (err) {
    if (!isUnique(err)) throw err;
  }
}

function claimData(
  storeId: string,
  job: PhaseJob,
  a: { kind: ItemKind; sourceId: string; handle: string | null; title: string | null },
  v: { status: string; reasonCode: string | null; entityId: string | null }
) {
  return {
    jobId: job.id,
    storeId,
    sourceShopId: job.sourceShopId,
    kind: a.kind,
    sourceId: a.sourceId,
    sourceHandle: a.handle,
    title: a.title ? a.title.slice(0, 300) : null,
    status: v.status,
    reasonCode: v.reasonCode,
    entityId: v.entityId,
    createdNew: true,
    r2Keys: [] as string[],
    flags: [] as string[],
  };
}

async function findClaim(storeId: string, jobId: string, kind: ItemKind, sourceId: string) {
  return (await storeDb(storeId)).shopifyImportItem.findFirst({
    where: { storeId, jobId, kind, sourceId },
    select: { id: true, status: true, entityId: true, r2Keys: true },
  });
}

async function updateClaim(
  storeId: string,
  jobId: string,
  kind: ItemKind,
  sourceId: string,
  data: Record<string, unknown>
) {
  await (
    await storeWriter(storeId)
  ).shopifyImportItem.updateMany({ where: { storeId, jobId, kind, sourceId }, data });
}

/** Record that an old Shopify URL handle now lives at `slug` (one hop). Best effort: a failure never fails an import. */
export async function recordHandleRedirect(
  storeId: string,
  entityType: 'PRODUCT' | 'CATEGORY' | 'PAGE',
  handle: string,
  slug: string
) {
  const from = decodedHandle(handle);
  if (!from || from === slug) return;
  try {
    // Only the importer's own row: a redirect the merchant already has (from or to this handle) is never touched.
    await createSlugRedirectIfAbsent(storeId, entityType, from, slug);
  } catch (err) {
    logger.warn({ err, entityType }, '[shopify-import] redirect row not written');
  }
}

/** The first free slug, and how many store calls finding it took (a crowded base costs up to 101: it is charged to the step). */
async function freeSlug(
  storeId: string,
  model: 'category' | 'storePage',
  base: string
): Promise<{ slug: string; calls: number }> {
  const db = await storeDb(storeId);
  const max = model === 'storePage' ? 64 : 80;
  for (let n = 0; n <= 100; n++) {
    // The base is cut BEFORE the suffix is added, so every n gives a different slug.
    const suffix = `-${n + 1}`;
    const slug =
      n === 0 ? base : `${base.slice(0, max - suffix.length).replace(/-+$/, '')}${suffix}`;
    // A built-in page name is taken even with no row: a hidden row of that name switches the store's own page off.
    if (model === 'storePage' && BUILT_IN_PAGE_SLUGS.has(slug)) continue;
    const hit = await (
      db[model] as unknown as { findFirst: (a: unknown) => Promise<unknown> }
    ).findFirst({
      where: { storeId, slug },
      select: { id: true },
    });
    if (!hit) return { slug, calls: n + 1 };
  }
  throw new AppError(409, 'SLUG_COLLISION', 'Too many slug collisions');
}

function sourceFailure(code: string): 'retry' | 'skip' {
  return code === 'RATE_LIMITED' ? 'retry' : 'skip';
}

// ---------------------------------------------------------------------------------------------
// Collections -> categories with membership
// ---------------------------------------------------------------------------------------------

export async function runCollectionsStep(
  storeId: string,
  job: PhaseJob,
  cursor: PhaseCursor,
  budget: PhaseBudget
): Promise<PhaseStep> {
  if (cursor.page > MAX_LIST_PAGES) return { kind: 'next', ...NOTHING };
  const list = await fetchCollectionsPage(job.sourceUrl, cursor.page);
  if (!list.ok) {
    if (sourceFailure(list.code) === 'retry' && cursor.pauses < 5)
      return {
        kind: 'continue',
        cursor: { pauses: cursor.pauses + 1 },
        pauseSec: list.retryAfterSec ?? 30,
        ...NOTHING,
      };
    // Collections are optional: a shop that hides them still imports its products.
    if (list.code === 'SOURCE_ERROR' && cursor.fails < 2)
      return {
        kind: 'continue',
        cursor: { fails: cursor.fails + 1 },
        pauseSec: 5,
        ...NOTHING,
      };
    return { kind: 'next', ...NOTHING };
  }
  if (list.data.rawCount === 0) return { kind: 'next', ...NOTHING };
  const c = list.data.items[cursor.offset];
  if (!c)
    return {
      kind: 'continue',
      cursor: { page: cursor.page + 1, offset: 0, fails: 0, pauses: 0 },
      ...NOTHING,
    };

  const done = await (
    await storeDb(storeId)
  ).shopifyImportItem.count({ where: { storeId, jobId: job.id, kind: 'collection' } });
  if (done >= MAX_COLLECTIONS) return { kind: 'next', ...NOTHING };

  const r = await importCollection(storeId, job, c, budget, cursor.pauses);
  const spent: Spent = { bytes: r.bytes, imageFails: r.imageFails, reqs: r.reqs };
  if (r.outcome === 'retry')
    return {
      kind: 'continue',
      cursor: { pauses: cursor.pauses + 1 },
      pauseSec: r.retryAfterSec ?? 30,
      ...spent,
    };
  const nextOffset = cursor.offset + 1;
  return {
    kind: 'continue',
    cursor:
      nextOffset >= list.data.items.length
        ? { page: cursor.page + 1, offset: 0, fails: 0 }
        : { offset: nextOffset, fails: 0 },
    ...spent,
  };
}

async function importCollection(
  storeId: string,
  job: PhaseJob,
  c: {
    id: string;
    title: string;
    handle: string;
    description?: string | null;
    image?: { src: string } | null;
    products_count?: number;
  },
  budget: PhaseBudget,
  pauses: number
): Promise<{ outcome: 'ok' | 'retry'; retryAfterSec?: number } & Spent> {
  const spent: Spent = { bytes: 0, imageFails: 0, reqs: REQS_PER_ENTITY };
  const base = { kind: 'collection' as const, sourceId: c.id, handle: c.handle, title: c.title };
  const own = await findClaim(storeId, job.id, 'collection', c.id);
  if (own && own.status !== 'pending') return { outcome: 'ok', ...spent };
  if (SYSTEM_COLLECTIONS.has(c.handle)) {
    await writeFinal(storeId, job, { ...base, status: 'skipped', reasonCode: 'SYSTEM_COLLECTION' });
    return { outcome: 'ok', ...spent };
  }
  if (c.products_count === 0) {
    await writeFinal(storeId, job, { ...base, status: 'skipped', reasonCode: 'COLLECTION_EMPTY' });
    return { outcome: 'ok', ...spent };
  }

  // Membership is read BEFORE anything is written: a rate limit here leaves nothing half made.
  const sourceIds: string[] = [];
  let partial = false;
  let returned = false; // the merchant deleted the earlier category: this one only holds this import's products
  for (let page = 1; page <= MEMBERSHIP_PAGES; page++) {
    spent.reqs += REQS_PER_MEMBERSHIP_PAGE;
    const r = await fetchCollectionProductsPage(job.sourceUrl, decodedHandle(c.handle), page);
    if (!r.ok) {
      // a source that keeps answering "slow down" is waited for five times, then the membership read so far is used
      if (sourceFailure(r.code) === 'retry' && pauses < 5)
        return {
          outcome: 'retry',
          ...(r.retryAfterSec !== undefined ? { retryAfterSec: r.retryAfterSec } : {}),
          ...spent,
        };
      partial = true;
      break; // partial membership is better than none: the collection is still created, marked, and left hidden by publish
    }
    if (r.data.rawCount === 0) break;
    for (const p of r.data.items) sourceIds.push(p.id);
  }

  const db = await storeDb(storeId);
  const w = await storeWriter(storeId);
  // A collection an EARLIER import of this shop already made (and that still exists) is not made again: this import's products
  // are added to it, nothing else about it changes, and this job records it as skipped (so a publish never touches it).
  if (!own) {
    const prior = await earlierEntity(storeId, job, 'collection', c.id);
    const earlier = prior.id;
    returned = prior.hadEarlier && !earlier;
    if (earlier) {
      spent.reqs += REQS_PER_MEMBERSHIP_GROUP;
      const have = await db.productCategory.count({ where: { categoryId: earlier } });
      await addMembership(storeId, job, earlier, sourceIds, have, spent);
      await writeFinal(storeId, job, {
        ...base,
        status: 'skipped',
        // links lost to a rate limit are said so (the products are not in the category)
        reasonCode: partial ? 'ALREADY_IMPORTED_LINKS_INCOMPLETE' : 'ALREADY_IMPORTED',
      });
      return { outcome: 'ok', ...spent };
    }
  }
  // A step that died after its claim: when the category already exists it is ADOPTED as it is (it may carry the merchant's edits),
  // never deleted and never rewritten. Only a claim whose category was never made is redone.
  const found =
    own?.entityId &&
    (await db.category.findFirst({
      where: { id: own.entityId, storeId },
      select: { id: true, slug: true },
    }));
  const categoryId = own?.entityId ?? randomUUID();
  let keys: string[] = found ? keysOf(own) : [];
  let slug: string;
  if (found) {
    slug = found.slug;
  } else {
    // Files a step copied before it died, for a category that was never made: ours alone, safe to drop.
    if (own) {
      spent.reqs += REQS_PER_FILE_REMOVAL * keysOf(own).length;
      await dropKeys(storeId, keysOf(own));
    }
    if (!own) {
      try {
        await w.shopifyImportItem.create({
          data: claimData(storeId, job, base, {
            status: 'pending',
            reasonCode: null,
            entityId: categoryId,
          }),
        });
      } catch (err) {
        if (isUnique(err)) return { outcome: 'ok', ...spent };
        throw err;
      }
    } else {
      await updateClaim(storeId, job.id, 'collection', c.id, { r2Keys: [], entityId: categoryId });
    }

    let imageUrl: string | null = null;
    keys = [];
    // The collection picture draws on the same budgets as the product pictures: bytes, and failed copies.
    if (c.image?.src && budget.bytesLeft > 0 && budget.imageFailsLeft > 0) {
      spent.reqs += REQS_PER_IMAGE;
      try {
        const copied = await copyImageToStore(storeId, c.image.src, {
          maxBytes: Math.min(IMAGE_UPLOAD_MAX_BYTES, budget.bytesLeft),
        });
        spent.bytes += copied.bytes;
        imageUrl = copied.url;
        keys.push(copied.key);
        await updateClaim(storeId, job.id, 'collection', c.id, { r2Keys: keys });
      } catch (err) {
        if (err instanceof ImageCopyError) spent.bytes += err.bytesRead;
        spent.imageFails += 1;
        await writeFinal(storeId, job, {
          kind: 'image',
          sourceId: `c${c.id}`,
          handle: c.id,
          title: c.title,
          status: 'failed',
          reasonCode: err instanceof ImageCopyError ? err.code : 'IMAGE_FETCH_FAILED',
        });
      }
    }

    try {
      const free = await freeSlug(storeId, 'category', categorySlugForHandle(c.handle, c.id));
      slug = free.slug;
      spent.reqs += free.calls;
      await w.category.create({
        data: {
          id: categoryId,
          storeId,
          name: c.title.slice(0, 200),
          slug,
          description: c.description ? htmlToText(c.description, 5000) || null : null,
          image: imageUrl,
          // Hidden until the merchant publishes the import: an empty-looking shelf of drafts helps nobody.
          isActive: false,
        },
      });
    } catch (err) {
      logger.error({ err, sourceId: c.id }, '[shopify-import] category create failed');
      spent.reqs += 101; // the worst the slug search can have cost
      // The insert may have committed with the reply lost: then the category (and its picture) exists and is KEPT, marked
      // incomplete. Only when it is surely not there are the files dropped and the claim failed. When in doubt, keep.
      const exists = await categoryExists(storeId, categoryId);
      if (exists === 'no') {
        spent.reqs += REQS_PER_FILE_REMOVAL * keys.length;
        await dropKeys(storeId, keys);
        await updateClaim(storeId, job.id, 'collection', c.id, {
          status: 'failed',
          reasonCode: 'CREATE_FAILED',
          entityId: null,
          r2Keys: [],
        });
      } else {
        await updateClaim(storeId, job.id, 'collection', c.id, {
          status: 'created',
          entityId: categoryId,
          r2Keys: keys,
          flags: [INCOMPLETE],
        });
      }
      return { outcome: 'ok', ...spent };
    }
  }

  // Membership: only products THIS import created (earlier runs' products keep the links they got then). Additive only.
  await addMembership(storeId, job, categoryId, sourceIds, 0, spent);

  spent.reqs += REQS_PER_REDIRECT;
  await recordHandleRedirect(storeId, 'CATEGORY', c.handle, slug);
  // A category a dead step left is ADOPTED, not made by this step: it may carry the merchant's edits, so it is marked and the
  // publish leaves it for the merchant. A category this step made whole is complete.
  await updateClaim(storeId, job.id, 'collection', c.id, {
    status: 'created',
    entityId: categoryId,
    r2Keys: keys,
    ...(found || partial || returned ? { flags: [INCOMPLETE] } : {}),
  });
  return { outcome: 'ok', ...spent };
}

/** Link this job's created products (by source id) to a category. Additive; a link that exists stays. */
async function addMembership(
  storeId: string,
  job: PhaseJob,
  categoryId: string,
  sourceIds: string[],
  startPosition: number,
  spent: Spent
) {
  const db = await storeDb(storeId);
  const w = await storeWriter(storeId);
  let position = startPosition;
  for (const group of chunks(sourceIds)) {
    const rows = await db.shopifyImportItem.findMany({
      where: {
        storeId,
        jobId: job.id,
        kind: 'product',
        status: 'created',
        sourceId: { in: group },
      },
      select: { sourceId: true, entityId: true },
    });
    spent.reqs += REQS_PER_MEMBERSHIP_GROUP;
    const byId = new Map(rows.map(r => [r.sourceId, r.entityId]));
    const data = group.flatMap(id => {
      const productId = byId.get(id);
      return productId ? [{ productId, categoryId, position: position++ }] : [];
    });
    if (data.length) await w.productCategory.createMany({ data, skipDuplicates: true });
  }
}

/** The entity an EARLIER job of the same shop made for this source item, when it still exists (else null). */
async function earlierEntity(
  storeId: string,
  job: PhaseJob,
  kind: 'collection' | 'page',
  sourceId: string
): Promise<{ id: string | null; hadEarlier: boolean }> {
  const db = await storeDb(storeId);
  const rows = await db.shopifyImportItem.findMany({
    where: {
      storeId,
      sourceShopId: job.sourceShopId,
      kind,
      sourceId,
      status: 'created',
      jobId: { not: job.id },
    },
    select: { entityId: true },
    take: 5,
  });
  for (const r of rows) {
    if (!r.entityId) continue;
    const there =
      kind === 'collection'
        ? await db.category.findFirst({
            where: { id: r.entityId, storeId, deletedAt: null },
            select: { id: true },
          })
        : await db.storePage.findFirst({
            where: { id: r.entityId, storeId },
            select: { id: true },
          });
    if (there) return { id: r.entityId, hadEarlier: true };
  }
  return { id: null, hadEarlier: rows.some(r => r.entityId) };
}

// ---------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------

export async function runPagesStep(
  storeId: string,
  job: PhaseJob,
  cursor: PhaseCursor,
  _budget: PhaseBudget
): Promise<PhaseStep> {
  if (cursor.page > MAX_LIST_PAGES) return { kind: 'next', ...NOTHING };
  const list = await fetchPagesPage(job.sourceUrl, cursor.page);
  if (!list.ok) {
    if (sourceFailure(list.code) === 'retry' && cursor.pauses < 5)
      return {
        kind: 'continue',
        cursor: { pauses: cursor.pauses + 1 },
        pauseSec: list.retryAfterSec ?? 30,
        ...NOTHING,
      };
    if (list.code === 'SOURCE_ERROR' && cursor.fails < 2)
      return {
        kind: 'continue',
        cursor: { fails: cursor.fails + 1 },
        pauseSec: 5,
        ...NOTHING,
      };
    return { kind: 'next', ...NOTHING }; // many shops do not expose /pages.json: not an error
  }
  if (list.data.rawCount === 0) return { kind: 'next', ...NOTHING };
  const p = list.data.items[cursor.offset];
  if (!p)
    return {
      kind: 'continue',
      cursor: { page: cursor.page + 1, offset: 0, fails: 0, pauses: 0 },
      ...NOTHING,
    };
  const done = await (
    await storeDb(storeId)
  ).shopifyImportItem.count({ where: { storeId, jobId: job.id, kind: 'page' } });
  if (done >= MAX_PAGES_IMPORTED) return { kind: 'next', ...NOTHING };

  const spentReqs = await importPage(storeId, job, p);
  const nextOffset = cursor.offset + 1;
  return {
    kind: 'continue',
    cursor:
      nextOffset >= list.data.items.length
        ? { page: cursor.page + 1, offset: 0, fails: 0, pauses: 0 }
        : { offset: nextOffset, fails: 0, pauses: 0 },
    ...NOTHING,
    reqs: spentReqs,
  };
}

async function importPage(
  storeId: string,
  job: PhaseJob,
  p: { id: string; title: string; handle: string; body_html?: string | null }
): Promise<number> {
  let reqs = REQS_PER_ENTITY;
  const base = { kind: 'page' as const, sourceId: p.id, handle: p.handle, title: p.title };
  const own = await findClaim(storeId, job.id, 'page', p.id);
  if (own && own.status !== 'pending') return reqs;
  const w = await storeWriter(storeId);
  // A page an EARLIER import of this shop already made (and that still exists) is not made again.
  if (!own && (await earlierEntity(storeId, job, 'page', p.id)).id) {
    await writeFinal(storeId, job, { ...base, status: 'skipped', reasonCode: 'ALREADY_IMPORTED' });
    return reqs + REQS_PER_ENTITY;
  }
  // A claim whose page already exists: adopted as it is (never deleted or rewritten, it may be edited by now).
  const found =
    own?.entityId &&
    (await (
      await storeDb(storeId)
    ).storePage.findFirst({
      where: { id: own.entityId, storeId },
      select: { id: true, slug: true },
    }));
  if (found) {
    reqs += REQS_PER_REDIRECT;
    await recordHandleRedirect(storeId, 'PAGE', p.handle, found.slug);
    // adopted, not made by this step: it may be edited by now, so the publish leaves it for the merchant
    await updateClaim(storeId, job.id, 'page', p.id, {
      status: 'created',
      entityId: found.id,
      flags: [INCOMPLETE],
    });
    return reqs;
  }
  const blocks = htmlToPageBlocks(p.body_html);
  if (blocks.length === 0) {
    if (own)
      await updateClaim(storeId, job.id, 'page', p.id, {
        status: 'skipped',
        reasonCode: 'PAGE_EMPTY',
        entityId: null,
      });
    else await writeFinal(storeId, job, { ...base, status: 'skipped', reasonCode: 'PAGE_EMPTY' });
    return reqs;
  }
  const pageId = own?.entityId ?? randomUUID();
  if (!own) {
    try {
      await w.shopifyImportItem.create({
        data: claimData(storeId, job, base, {
          status: 'pending',
          reasonCode: null,
          entityId: pageId,
        }),
      });
    } catch (err) {
      if (isUnique(err)) return reqs;
      throw err;
    }
  }
  let slug = '';
  try {
    const free = await freeSlug(storeId, 'storePage', pageSlugForHandle(p.handle, p.id));
    slug = free.slug;
    reqs += free.calls;
    await w.storePage.create({
      data: {
        id: pageId,
        storeId,
        slug,
        title: p.title.slice(0, 200),
        contentBlocks: blocks,
        // Hidden until the merchant publishes the import.
        isPublished: false,
      },
    });
  } catch (err) {
    logger.error({ err, sourceId: p.id }, '[shopify-import] page create failed');
    if (!slug) reqs += 101; // the slug search itself failed: the worst it can have cost
    // the insert may have committed with the reply lost: a page that is there (or may be) is kept and marked, never failed
    if ((await pageExists(storeId, pageId)) === 'no')
      await updateClaim(storeId, job.id, 'page', p.id, {
        status: 'failed',
        reasonCode: 'CREATE_FAILED',
        entityId: null,
      });
    else
      await updateClaim(storeId, job.id, 'page', p.id, {
        status: 'created',
        entityId: pageId,
        flags: [INCOMPLETE],
      });
    return reqs;
  }
  reqs += REQS_PER_REDIRECT;
  await recordHandleRedirect(storeId, 'PAGE', p.handle, slug);
  await updateClaim(storeId, job.id, 'page', p.id, { status: 'created', entityId: pageId });
  return reqs;
}

/**
 * A finished, failed or cancelled job leaves no pending collection or page claim. A category or page that exists is KEPT as it is
 * (counted as made: it may carry the merchant's edits); a claim whose entity was never made is closed and its copied files dropped.
 */
export async function settleExtraClaims(storeId: string, jobId: string): Promise<void> {
  const db = await storeDb(storeId);
  const w = await storeWriter(storeId);
  const rows = await db.shopifyImportItem.findMany({
    where: { storeId, jobId, kind: { in: ['collection', 'page'] }, status: 'pending' },
    select: { id: true, kind: true, entityId: true, r2Keys: true },
    take: 100,
  });
  for (const c of rows) {
    const there = c.entityId
      ? c.kind === 'collection'
        ? await db.category.findFirst({ where: { id: c.entityId, storeId }, select: { id: true } })
        : await db.storePage.findFirst({ where: { id: c.entityId, storeId }, select: { id: true } })
      : null;
    if (there) {
      await w.shopifyImportItem.updateMany({
        where: { id: c.id, storeId },
        // a step died with this claim open: the entity may lack its membership or carry the merchant's edits
        data: { status: 'created', flags: [INCOMPLETE] },
      });
      continue;
    }
    // Close the claim FIRST, then the files go (running out of calls leaves a leaked file the sweep finds, never a pending claim).
    await w.shopifyImportItem.updateMany({
      where: { id: c.id, storeId },
      data: { status: 'failed', reasonCode: 'ABANDONED', entityId: null, r2Keys: [] },
    });
    await dropKeys(storeId, keysOf(c));
  }
}

const keysOf = (c: { r2Keys: unknown } | null | undefined): string[] =>
  Array.isArray(c?.r2Keys) ? (c!.r2Keys as string[]) : [];

// ---------------------------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------------------------

async function requireReadyJob(storeId: string, jobId: string, allowed: string[]) {
  const job = await (
    await storeDb(storeId)
  ).shopifyImportJob.findFirst({
    where: { id: jobId, storeId },
    select: { id: true, status: true, sourceCurrency: true, currencyAcknowledged: true },
  });
  if (!job) throw new AppError(404, 'NOT_FOUND', 'Import not found.');
  if (!allowed.includes(job.status))
    throw new AppError(409, 'IMPORT_NOT_READY', `This import is ${job.status}.`);
  return job;
}

async function createdEntities(
  storeId: string,
  jobId: string,
  kind: 'product' | 'collection' | 'page'
) {
  const rows = await (
    await storeDb(storeId)
  ).shopifyImportItem.findMany({
    where: { storeId, jobId, kind, status: 'created' },
    select: { id: true, entityId: true, r2Keys: true, flags: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 5000,
  });
  return rows.filter(r => r.entityId) as Array<{
    id: string;
    entityId: string;
    r2Keys: unknown;
    flags: unknown;
  }>;
}

interface PublishResult {
  published: number;
  remaining: number;
  /** Drafts left alone, each with the reason (a price of zero cannot be sold). */
  refused: string[];
  /** Drafts that have no stock entered: they show as sold out until the merchant enters stock. */
  noStock: number;
  /**
   * Drafts the importer kept after a step died: they may be incomplete (sizes missing) or carry the merchant's edits. They are
   * NEVER published by this call; the merchant reviews each one and publishes it by hand.
   */
  incomplete: number;
  /** The same for collections and pages the importer kept without being sure they are whole or untouched: left hidden. */
  incompleteCollections: number;
  incompletePages: number;
}

/**
 * Flags the importer puts on what it kept instead of finishing or removing (INCOMPLETE_IMPORT on every kept draft, collection and
 * page; KEPT_CHANGED too on a draft kept before its variants write). Either one keeps it out of a publish.
 */
const INCOMPLETE_FLAGS = ['INCOMPLETE_IMPORT', 'KEPT_CHANGED'];
const isIncomplete = (flags: unknown) =>
  Array.isArray(flags) && flags.some(f => INCOMPLETE_FLAGS.includes(String(f)));
/** Put on an item once a publish made it visible: a later publish never makes it visible again (what the merchant hid since stays hidden). */
const PUBLISHED = 'PUBLISHED';
const isPublishedBefore = (flags: unknown) => Array.isArray(flags) && flags.includes(PUBLISHED);

/** Mark items as published: one write per distinct flag set (nearly always one: the empty set). */
async function markPublished(storeId: string, items: Array<{ id: string; flags: unknown }>) {
  const w = await storeWriter(storeId);
  const bySet = new Map<string, { flags: string[]; ids: string[] }>();
  for (const it of items) {
    const flags = Array.isArray(it.flags) ? it.flags.map(String) : [];
    const key = JSON.stringify(flags);
    const g = bySet.get(key) ?? { flags, ids: [] as string[] };
    g.ids.push(it.id);
    bySet.set(key, g);
  }
  for (const g of bySet.values())
    for (const ids of chunks(g.ids))
      await w.shopifyImportItem.updateMany({
        where: { id: { in: ids }, storeId },
        data: { flags: [...g.flags, PUBLISHED] },
      });
}

/**
 * Publish the drafts of one import, a bounded batch per call (call again while `remaining > 0`).
 *  - a currency that is not EGP (or unknown) needs `acknowledgeCurrency`: nothing is converted, the merchant confirms the prices;
 *  - drafts with no stock entered need `acknowledgeStock`: the storefront shows them as SOLD OUT (stock is tracked and 0), never
 *    orderable without limit; the merchant is told how many before anything goes live;
 *  - a price of zero is refused for that product (it stays a draft), the rest go through.
 */
export async function publishImport(
  storeId: string,
  jobId: string,
  opts: { acknowledgeCurrency?: boolean; acknowledgeStock?: boolean; itemIds?: string[] }
): Promise<PublishResult> {
  // A stopped or cancelled import still made drafts: they can be reviewed and published (or confirmed) like any other.
  const job = await requireReadyJob(storeId, jobId, ['review', 'done', 'failed', 'cancelled']);
  if (job.sourceCurrency !== 'EGP' && !job.currencyAcknowledged) {
    if (!opts.acknowledgeCurrency)
      throw new AppError(
        409,
        'CURRENCY_NOT_ACKNOWLEDGED',
        `The prices were read in ${job.sourceCurrency ?? 'an unknown currency'}, not EGP. Review them, then confirm.`,
        { currency: job.sourceCurrency }
      );
    await (
      await storeWriter(storeId)
    ).shopifyImportJob.updateMany({
      where: { id: jobId, storeId },
      data: { currencyAcknowledged: true },
    });
  }

  const db = await storeDb(storeId);
  // `itemIds` (the merchant's own pick): only this job's created products can be named, anything else is ignored. Every gate
  // above and below still applies to the picked ones; a pick never publishes collections or pages and never closes the job.
  const picked = opts.itemIds ? new Set(opts.itemIds) : null;
  const allProducts = (await createdEntities(storeId, jobId, 'product')).filter(
    p => !picked || picked.has(p.id)
  );
  const products = allProducts.filter(p => !isIncomplete(p.flags) && !isPublishedBefore(p.flags));
  const incomplete = allProducts.filter(p => isIncomplete(p.flags)).length;
  const itemOf = new Map(products.map(p => [p.entityId, p]));
  const drafts: Array<{ id: string; noStock: boolean }> = [];
  for (const group of chunks(products.map(p => p.entityId))) {
    const all = await db.product.findMany({
      where: { id: { in: group }, storeId, deletedAt: null },
      select: {
        id: true,
        status: true,
        inventory: true,
        variants: { select: { inventory: true, isActive: true } },
      },
    });
    // Already live (made live by hand, or by an earlier call that died before it could mark): marked now, so a product the
    // merchant hides later is never brought back by a repeat.
    await markPublished(
      storeId,
      all.filter(r => r.status === 'active').flatMap(r => itemOf.get(r.id) ?? [])
    );
    const rows = all.filter(r => r.status === 'draft');
    for (const r of rows) {
      const stock =
        (r.inventory ?? 0) +
        r.variants.reduce((n, v) => n + (v.isActive ? (v.inventory ?? 0) : 0), 0);
      drafts.push({ id: r.id, noStock: stock <= 0 });
    }
  }
  const noStock = drafts.filter(d => d.noStock).length;
  if (noStock > 0 && !opts.acknowledgeStock)
    throw new AppError(
      409,
      'STOCK_NOT_ENTERED',
      `${noStock} products have no stock entered and will show as sold out until you enter it.`,
      { count: noStock }
    );

  const batch = drafts.slice(0, PUBLISH_PER_CALL);
  const refused: string[] = [];
  let published = 0;
  for (const group of chunks(batch.map(d => d.id))) {
    const r = await BulkService.bulkUpdateStatus(storeId, group, 'active');
    published += r.updated;
    refused.push(...r.errors);
    // what is live now was published by this call: it is marked, so a later call (another batch, a pick) never repeats it
    const live = await db.product.findMany({
      where: { id: { in: group }, storeId, status: 'active' },
      select: { id: true },
    });
    await markPublished(
      storeId,
      live.flatMap(l => itemOf.get(l.id) ?? [])
    );
  }
  // Refused ones stay drafts and would be offered again: they do not count as "remaining" work.
  const remaining = Math.max(0, drafts.length - batch.length);

  // Collections and pages this import made whole go live with it (idempotent). One the importer kept without being sure (a dead step
  // left it) stays hidden and is reported: when in doubt, keep.
  const w = await storeWriter(storeId);
  const allCollections = await createdEntities(storeId, jobId, 'collection');
  const allPages = await createdEntities(storeId, jobId, 'page');
  if (!picked) {
    let collections = allCollections.filter(
      c => !isIncomplete(c.flags) && !isPublishedBefore(c.flags)
    );
    let pages = allPages.filter(c => !isIncomplete(c.flags) && !isPublishedBefore(c.flags));
    // Already visible: marked first (the same catch-up as the products), only the rest is switched on.
    const liveCats = new Set<string>();
    for (const group of chunks(collections.map(c => c.entityId)))
      for (const r of await db.category.findMany({
        where: { id: { in: group }, storeId, isActive: true },
        select: { id: true },
      }))
        liveCats.add(r.id);
    const livePages = new Set<string>();
    for (const group of chunks(pages.map(c => c.entityId)))
      for (const r of await db.storePage.findMany({
        where: { id: { in: group }, storeId, isPublished: true },
        select: { id: true },
      }))
        livePages.add(r.id);
    await markPublished(storeId, [
      ...collections.filter(c => liveCats.has(c.entityId)),
      ...pages.filter(c => livePages.has(c.entityId)),
    ]);
    collections = collections.filter(c => !liveCats.has(c.entityId));
    pages = pages.filter(c => !livePages.has(c.entityId));
    for (const group of chunks(collections.map(c => c.entityId)))
      await w.category.updateMany({
        where: { id: { in: group }, storeId },
        data: { isActive: true },
      });
    for (const group of chunks(pages.map(c => c.entityId)))
      await w.storePage.updateMany({
        where: { id: { in: group }, storeId },
        data: { isPublished: true },
      });
    await markPublished(storeId, collections);
    await markPublished(storeId, pages);
  }

  if (remaining === 0 && !picked)
    await w.shopifyImportJob.updateMany({
      where: { id: jobId, storeId, status: { in: ['review', 'done'] } },
      data: { status: 'done' },
    });
  await invalidateStoreProductCaches(storeId);
  // Published pages join the footer (the store record's answer) and their own tagged page read.
  await purgeShopAfterWrite(storeId, [`pages:${storeId}`]);
  return {
    published,
    remaining,
    refused,
    noStock,
    incomplete,
    incompleteCollections: allCollections.filter(c => isIncomplete(c.flags)).length,
    incompletePages: allPages.filter(c => isIncomplete(c.flags)).length,
  };
}
