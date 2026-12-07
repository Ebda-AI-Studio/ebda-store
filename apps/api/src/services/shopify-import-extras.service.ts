/**
 * Shopify cloner, second half: collections (as categories, with membership), pages, publish, undo of a whole import and the
 * old-URL redirect rows. The phase handlers are called by `runImportChunk` after the products; each call is ONE bounded durable
 * step (one collection, or one page) and answers what the job must do next. Nothing here touches the job row's status.
 *
 * Crash safety is the same shape as the products: ONE claim row (`pending`, naming the id the entity will have) is written
 * before anything exists; a retried step finds it, removes the half-made entity by that id and redoes it.
 * Every query carries `storeId` from the caller.
 */
import { randomUUID } from 'node:crypto';
import { prisma } from '@ebda/database';
import { storeDb, storeWriter } from '../lib/repo-factory';
import logger from '../lib/logger';
import { invalidateStoreProductCaches } from '../lib/public-cache';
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
import { recordSlugRedirect } from './slug-redirect.service';
import { deleteR2ObjectIfOrphan } from './r2-cleanup.service';

/** Shopify's two built-in collections: not merchant collections, never imported. */
const SYSTEM_COLLECTIONS = new Set(['frontpage', 'all']);
const MAX_COLLECTIONS = 100;
const MAX_PAGES_IMPORTED = 100;
/** Membership pages read per collection (250 products each): 1,000 products per collection. */
const MEMBERSHIP_PAGES = 4;
/** `in` lists stay far below the store's 100 bound parameters per query. */
const IN_CHUNK = 80;
const PUBLISH_PER_CALL = 400;
const UNDO_PER_CALL = 400;

export type PhaseCursor = { page: number; offset: number; fails: number; pauses: number };
export type PhaseStep =
  | { kind: 'continue'; cursor: Partial<PhaseCursor>; pauseSec?: number }
  | { kind: 'next' };
export type PhaseJob = { id: string; sourceShopId: string; sourceUrl: string };

const isUnique = (err: unknown) =>
  (err as { code?: string }).code === 'P2002' || /UNIQUE/i.test(String((err as Error)?.message));

const chunks = <T>(list: T[], size = IN_CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

type ItemKind = 'collection' | 'page' | 'image';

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
    await recordSlugRedirect(prisma as never, storeId, entityType, from, slug);
  } catch (err) {
    logger.warn({ err, entityType }, '[shopify-import] redirect row not written');
  }
}

async function freeSlug(
  storeId: string,
  model: 'category' | 'storePage',
  base: string
): Promise<string> {
  const db = await storeDb(storeId);
  for (let n = 0; n <= 100; n++) {
    const slug = n === 0 ? base : `${base}-${n + 1}`.slice(0, 80);
    const hit = await (
      db[model] as unknown as { findFirst: (a: unknown) => Promise<unknown> }
    ).findFirst({
      where: { storeId, slug },
      select: { id: true },
    });
    if (!hit) return slug;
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
  cursor: PhaseCursor
): Promise<PhaseStep> {
  const list = await fetchCollectionsPage(job.sourceUrl, cursor.page);
  if (!list.ok) {
    if (sourceFailure(list.code) === 'retry' && cursor.pauses < 5)
      return {
        kind: 'continue',
        cursor: { pauses: cursor.pauses + 1 },
        pauseSec: list.retryAfterSec ?? 30,
      };
    // Collections are optional: a shop that hides them still imports its products.
    if (list.code === 'SOURCE_ERROR' && cursor.fails < 2)
      return { kind: 'continue', cursor: { fails: cursor.fails + 1 }, pauseSec: 5 };
    return { kind: 'next' };
  }
  if (list.data.rawCount === 0) return { kind: 'next' };
  const c = list.data.items[cursor.offset];
  if (!c)
    return { kind: 'continue', cursor: { page: cursor.page + 1, offset: 0, fails: 0, pauses: 0 } };

  const done = await (
    await storeDb(storeId)
  ).shopifyImportItem.count({ where: { storeId, jobId: job.id, kind: 'collection' } });
  if (done >= MAX_COLLECTIONS) return { kind: 'next' };

  const outcome = await importCollection(storeId, job, c);
  if (outcome === 'retry')
    return { kind: 'continue', cursor: { pauses: cursor.pauses + 1 }, pauseSec: 30 };
  const nextOffset = cursor.offset + 1;
  return {
    kind: 'continue',
    cursor:
      nextOffset >= list.data.items.length
        ? { page: cursor.page + 1, offset: 0, fails: 0, pauses: 0 }
        : { offset: nextOffset, fails: 0, pauses: 0 },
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
  }
): Promise<'ok' | 'retry'> {
  const base = { kind: 'collection' as const, sourceId: c.id, handle: c.handle, title: c.title };
  const own = await findClaim(storeId, job.id, 'collection', c.id);
  if (own && own.status !== 'pending') return 'ok';
  if (SYSTEM_COLLECTIONS.has(c.handle)) {
    await writeFinal(storeId, job, { ...base, status: 'skipped', reasonCode: 'SYSTEM_COLLECTION' });
    return 'ok';
  }
  if (c.products_count === 0) {
    await writeFinal(storeId, job, { ...base, status: 'skipped', reasonCode: 'COLLECTION_EMPTY' });
    return 'ok';
  }

  // Membership is read BEFORE anything is written: a rate limit here leaves nothing half made.
  const sourceIds: string[] = [];
  for (let page = 1; page <= MEMBERSHIP_PAGES; page++) {
    const r = await fetchCollectionProductsPage(job.sourceUrl, decodedHandle(c.handle), page);
    if (!r.ok) {
      if (sourceFailure(r.code) === 'retry') return 'retry';
      break; // partial membership is better than none: the collection is still created
    }
    if (r.data.rawCount === 0) break;
    for (const p of r.data.items) sourceIds.push(p.id);
  }

  // Discard what a step that died after its claim left behind.
  if (own) {
    if (own.entityId)
      await (
        await storeWriter(storeId)
      ).category.deleteMany({ where: { id: own.entityId, storeId } });
    const keys = Array.isArray(own.r2Keys) ? (own.r2Keys as string[]) : [];
    await Promise.all(keys.map(k => StorageService.delete(k).catch(() => undefined)));
  }
  const categoryId = own?.entityId ?? randomUUID();
  if (!own) {
    try {
      await (
        await storeWriter(storeId)
      ).shopifyImportItem.create({
        data: claimData(storeId, job, base, {
          status: 'pending',
          reasonCode: null,
          entityId: categoryId,
        }),
      });
    } catch (err) {
      if (isUnique(err)) return 'ok';
      throw err;
    }
  } else {
    await updateClaim(storeId, job.id, 'collection', c.id, { r2Keys: [], entityId: categoryId });
  }

  let imageUrl: string | null = null;
  const keys: string[] = [];
  if (c.image?.src) {
    try {
      const copied = await copyImageToStore(storeId, c.image.src);
      imageUrl = copied.url;
      keys.push(copied.key);
      await updateClaim(storeId, job.id, 'collection', c.id, { r2Keys: keys });
    } catch (err) {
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

  const slug = await freeSlug(storeId, 'category', categorySlugForHandle(c.handle, c.id));
  const w = await storeWriter(storeId);
  try {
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
    await Promise.all(keys.map(k => StorageService.delete(k).catch(() => undefined)));
    logger.error({ err, sourceId: c.id }, '[shopify-import] category create failed');
    await updateClaim(storeId, job.id, 'collection', c.id, {
      status: 'failed',
      reasonCode: 'CREATE_FAILED',
      entityId: null,
      r2Keys: [],
    });
    return 'ok';
  }

  // Membership: only products THIS import created (earlier runs' products keep the links they got then).
  const db = await storeDb(storeId);
  let position = 0;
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
    const byId = new Map(rows.map(r => [r.sourceId, r.entityId]));
    const data = group.flatMap(id => {
      const productId = byId.get(id);
      return productId ? [{ productId, categoryId, position: position++ }] : [];
    });
    if (data.length) await w.productCategory.createMany({ data, skipDuplicates: true });
  }

  await recordHandleRedirect(storeId, 'CATEGORY', c.handle, slug);
  await updateClaim(storeId, job.id, 'collection', c.id, {
    status: 'created',
    entityId: categoryId,
    r2Keys: keys,
  });
  return 'ok';
}

// ---------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------

export async function runPagesStep(
  storeId: string,
  job: PhaseJob,
  cursor: PhaseCursor
): Promise<PhaseStep> {
  const list = await fetchPagesPage(job.sourceUrl, cursor.page);
  if (!list.ok) {
    if (sourceFailure(list.code) === 'retry' && cursor.pauses < 5)
      return {
        kind: 'continue',
        cursor: { pauses: cursor.pauses + 1 },
        pauseSec: list.retryAfterSec ?? 30,
      };
    if (list.code === 'SOURCE_ERROR' && cursor.fails < 2)
      return { kind: 'continue', cursor: { fails: cursor.fails + 1 }, pauseSec: 5 };
    return { kind: 'next' }; // many shops do not expose /pages.json: not an error
  }
  if (list.data.rawCount === 0) return { kind: 'next' };
  const p = list.data.items[cursor.offset];
  if (!p)
    return { kind: 'continue', cursor: { page: cursor.page + 1, offset: 0, fails: 0, pauses: 0 } };
  const done = await (
    await storeDb(storeId)
  ).shopifyImportItem.count({ where: { storeId, jobId: job.id, kind: 'page' } });
  if (done >= MAX_PAGES_IMPORTED) return { kind: 'next' };

  await importPage(storeId, job, p);
  const nextOffset = cursor.offset + 1;
  return {
    kind: 'continue',
    cursor:
      nextOffset >= list.data.items.length
        ? { page: cursor.page + 1, offset: 0, fails: 0, pauses: 0 }
        : { offset: nextOffset, fails: 0, pauses: 0 },
  };
}

async function importPage(
  storeId: string,
  job: PhaseJob,
  p: { id: string; title: string; handle: string; body_html?: string | null }
) {
  const base = { kind: 'page' as const, sourceId: p.id, handle: p.handle, title: p.title };
  const own = await findClaim(storeId, job.id, 'page', p.id);
  if (own && own.status !== 'pending') return;
  const blocks = htmlToPageBlocks(p.body_html);
  if (blocks.length === 0) {
    if (own)
      await updateClaim(storeId, job.id, 'page', p.id, {
        status: 'skipped',
        reasonCode: 'PAGE_EMPTY',
        entityId: null,
      });
    else await writeFinal(storeId, job, { ...base, status: 'skipped', reasonCode: 'PAGE_EMPTY' });
    return;
  }
  if (own?.entityId)
    await (
      await storeWriter(storeId)
    ).storePage.deleteMany({ where: { id: own.entityId, storeId } });
  const pageId = own?.entityId ?? randomUUID();
  if (!own) {
    try {
      await (
        await storeWriter(storeId)
      ).shopifyImportItem.create({
        data: claimData(storeId, job, base, {
          status: 'pending',
          reasonCode: null,
          entityId: pageId,
        }),
      });
    } catch (err) {
      if (isUnique(err)) return;
      throw err;
    }
  }
  const slug = await freeSlug(storeId, 'storePage', pageSlugForHandle(p.handle, p.id));
  try {
    await (
      await storeWriter(storeId)
    ).storePage.create({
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
    await updateClaim(storeId, job.id, 'page', p.id, {
      status: 'failed',
      reasonCode: 'CREATE_FAILED',
      entityId: null,
    });
    return;
  }
  await recordHandleRedirect(storeId, 'PAGE', p.handle, slug);
  await updateClaim(storeId, job.id, 'page', p.id, { status: 'created', entityId: pageId });
}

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
    select: { entityId: true, r2Keys: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 5000,
  });
  return rows.filter(r => r.entityId) as Array<{ entityId: string; r2Keys: unknown }>;
}

export interface PublishResult {
  published: number;
  remaining: number;
  /** Drafts left alone, each with the reason (a price of zero cannot be sold). */
  refused: string[];
  /** Drafts that have no stock entered: they show as sold out until the merchant enters stock. */
  noStock: number;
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
  opts: { acknowledgeCurrency?: boolean; acknowledgeStock?: boolean }
): Promise<PublishResult> {
  const job = await requireReadyJob(storeId, jobId, ['review', 'done']);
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
  const products = await createdEntities(storeId, jobId, 'product');
  const drafts: Array<{ id: string; noStock: boolean }> = [];
  for (const group of chunks(products.map(p => p.entityId))) {
    const rows = await db.product.findMany({
      where: { id: { in: group }, storeId, deletedAt: null, status: 'draft' },
      select: { id: true, inventory: true, variants: { select: { inventory: true } } },
    });
    for (const r of rows) {
      const stock = (r.inventory ?? 0) + r.variants.reduce((n, v) => n + (v.inventory ?? 0), 0);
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
  }
  // Refused ones stay drafts and would be offered again: they do not count as "remaining" work.
  const remaining = Math.max(0, drafts.length - batch.length);

  // Collections and pages created by this import go live with it (idempotent).
  const w = await storeWriter(storeId);
  for (const group of chunks(
    (await createdEntities(storeId, jobId, 'collection')).map(c => c.entityId)
  ))
    await w.category.updateMany({
      where: { id: { in: group }, storeId },
      data: { isActive: true },
    });
  for (const group of chunks((await createdEntities(storeId, jobId, 'page')).map(c => c.entityId)))
    await w.storePage.updateMany({
      where: { id: { in: group }, storeId },
      data: { isPublished: true },
    });

  if (remaining === 0)
    await w.shopifyImportJob.updateMany({
      where: { id: jobId, storeId, status: { in: ['review', 'done'] } },
      data: { status: 'done' },
    });
  await invalidateStoreProductCaches(storeId);
  return { published, remaining, refused, noStock };
}

// ---------------------------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------------------------

export interface UndoResult {
  removedProducts: number;
  remaining: number;
  removedCategories: number;
  keptCategories: number;
  removedPages: number;
}

/**
 * Undo a whole import, a bounded batch of products per call (call again while `remaining > 0`; the job is `undone` when none
 * are left). REFUSED for the whole import while any of its products is on an order. Copied images go too, but each only if
 * nothing else in the store still uses it (`deleteR2ObjectIfOrphan`). Categories the import made are kept if the merchant has
 * put other products in them.
 */
export async function undoImport(storeId: string, jobId: string): Promise<UndoResult> {
  await requireReadyJob(storeId, jobId, ['review', 'done', 'failed', 'cancelled']);
  const db = await storeDb(storeId);
  const products = await createdEntities(storeId, jobId, 'product');
  const ids = products.map(p => p.entityId);

  // Which of them still exist, and is any on an order? Checked for ALL of them before anything is deleted.
  const existing: string[] = [];
  for (const group of chunks(ids)) {
    const rows = await db.product.findMany({
      where: { id: { in: group }, storeId },
      select: { id: true },
    });
    existing.push(...rows.map(r => r.id));
    const ordered = await db.orderItem.count({ where: { productId: { in: group } } });
    if (ordered > 0)
      throw new AppError(
        409,
        'UNDO_BLOCKED_HAS_ORDERS',
        'Some of the imported products already have orders, so this import cannot be undone.',
        { orderLines: ordered }
      );
  }

  const w = await storeWriter(storeId);
  const batch = existing.slice(0, UNDO_PER_CALL);
  for (const group of chunks(batch))
    await w.product.deleteMany({ where: { id: { in: group }, storeId } });
  const remaining = existing.length - batch.length;

  const result: UndoResult = {
    removedProducts: batch.length,
    remaining,
    removedCategories: 0,
    keptCategories: 0,
    removedPages: 0,
  };
  if (remaining > 0) return result;

  // Everything else the import made: pages, then categories that are now empty, then the images nothing else uses.
  const pages = await createdEntities(storeId, jobId, 'page');
  for (const group of chunks(pages.map(p => p.entityId))) {
    const r = await w.storePage.deleteMany({ where: { id: { in: group }, storeId } });
    result.removedPages += r.count;
  }
  const categories = await createdEntities(storeId, jobId, 'collection');
  for (const c of categories) {
    const links = await db.productCategory.count({ where: { categoryId: c.entityId } });
    if (links > 0) {
      result.keptCategories++;
      continue;
    }
    const r = await w.category.deleteMany({ where: { id: c.entityId, storeId } });
    result.removedCategories += r.count;
  }
  const keys = [...products, ...categories].flatMap(r =>
    Array.isArray(r.r2Keys) ? (r.r2Keys as string[]) : []
  );
  for (const key of keys)
    await deleteR2ObjectIfOrphan(StorageService.getPublicUrl(key), { ownerStoreId: storeId });

  await w.shopifyImportJob.updateMany({
    where: { id: jobId, storeId },
    data: { status: 'undone' },
  });
  await invalidateStoreProductCaches(storeId);
  return result;
}
