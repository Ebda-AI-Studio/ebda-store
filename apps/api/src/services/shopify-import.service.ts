/**
 * Shopify cloner: a merchant pastes their OWN public Shopify storefront URL; the importer reads the public catalogue feed and
 * creates DRAFT products in their store, with the images copied to our storage.
 *
 * Writes go through the SAME create path the rest of the app uses: `ProductService.create` (plan limit, slug de-duplication,
 * barcode rules, draft status) and the variant writer the catalogue import uses (`money.importBatch` on a Durable Object store).
 * Nothing here writes `status: 'active'`; publishing is a later, explicit action (next PR).
 *
 * Every query puts `storeId` (from the route, never the body) in its `where`; the Inngest function re-reads the job with
 * `{ id, storeId }` inside `runInStoreScope`.
 */
import { randomUUID } from 'node:crypto';
import { prisma, runInStoreScope, withMoneyTx } from '@ebda/database';
import { storeDb, storeMoney, storeWriter } from '../lib/repo-factory';
import { AppError } from '../middleware/error-handler';
import logger from '../lib/logger';
import { inngest } from '../lib/inngest/client';
import { deferAfterTenantCommit } from '../lib/after-tenant-commit';
import { invalidateStoreProductCaches } from '../lib/public-cache';
import {
  fetchProductsPage,
  fetchShopMeta,
  MAX_PAGES,
  normalizeShopifyOrigin,
  type ShopifyFailureCode,
} from '../lib/shopify/client';
import { mapProduct, type MappedProduct } from '../lib/shopify/mappers';
import { copyImageToStore, ImageCopyError } from '../lib/shopify/image-copy';
import { StorageService } from './storage.service';
import { ProductService } from './product.service';
import { createVariantsForProductTx, type VariantImportRow } from './bulk.service';
import { assertWithinLimit, countUsage } from './plan-limit.service';
import { getEntitlements } from './plan-entitlements';

const ACTIVE = ['queued', 'importing'];
const STALE_QUEUED_MS = 10 * 60_000;
const STALE_IMPORTING_MS = 30 * 60_000;
/** Jobs a store may start per rolling 24 hours (plan section 4). */
export const MAX_JOBS_PER_DAY = 3;
/** Products handled per durable step: bounds the subrequests (one product = at most 30 image fetches) and the step time. */
export const CHUNK_PRODUCTS = 5;
export const MAX_PRODUCTS_PER_RUN = 5000;
const MAX_CONSECUTIVE_SOURCE_FAILURES = 3;
const MAX_RATE_LIMIT_PAUSES = 5;
const IMAGE_CONCURRENCY = 3;

type Cursor = { page: number; offset: number; fails: number; pauses: number };
const START_CURSOR: Cursor = { page: 1, offset: 0, fails: 0, pauses: 0 };

const FAILURE_STATUS: Record<ShopifyFailureCode, number> = {
  INVALID_URL: 400,
  SELF_HOST: 400,
  SSRF_BLOCKED: 400,
  NOT_FOUND: 422,
  BLOCKED: 422,
  RATE_LIMITED: 429,
  PASSWORD_PROTECTED: 422,
  NOT_SHOPIFY: 422,
  BODY_TOO_LARGE: 422,
  SOURCE_ERROR: 502,
};

function sourceError(code: ShopifyFailureCode, detail: string): AppError {
  return new AppError(
    FAILURE_STATUS[code],
    `SHOPIFY_${code}`,
    `The store could not be read (${code}).`,
    { detail }
  );
}

// ---------------------------------------------------------------------------------------------
// Preview (synchronous, bounded: two requests to the source, no database write)
// ---------------------------------------------------------------------------------------------

export interface ImportPreview {
  shopId: string;
  shopName: string;
  host: string;
  currency: string | null;
  /** True when the prices must be reviewed before publishing: not EGP, or the currency could not be read. */
  currencyBlocksPublish: boolean;
  /** `published_products_count` from the shop, else the size of the first page. An estimate. */
  productCount: number | null;
  samples: Array<{ title: string; image: string | null; price: string | null }>;
  planLimit: { maxProducts: number | null; used: number | null; overCap: boolean };
}

export async function previewImport(storeId: string, rawUrl: string): Promise<ImportPreview> {
  const origin = normalizeShopifyOrigin(rawUrl);
  if (!origin.ok) throw sourceError(origin.code, origin.detail);
  const meta = await fetchShopMeta(origin.data.origin);
  if (!meta.ok) throw sourceError(meta.code, meta.detail);
  const first = await fetchProductsPage(origin.data.origin, 1);
  if (!first.ok) throw sourceError(first.code, first.detail);
  const count = meta.data.productCount ?? (first.data.rawCount > 0 ? first.data.rawCount : null);

  const [used, entitlements] = await Promise.all([
    countUsage(storeId, 'maxProducts').catch(() => null),
    getEntitlements(storeId).catch(() => null),
  ]);
  const maxProducts =
    typeof entitlements?.limits.maxProducts === 'number' ? entitlements.limits.maxProducts : null;
  return {
    shopId: meta.data.shopId,
    shopName: meta.data.name,
    host: origin.data.host,
    currency: meta.data.currency,
    currencyBlocksPublish: meta.data.currency !== 'EGP',
    productCount: count,
    samples: first.data.items.slice(0, 6).map(p => ({
      title: p.title,
      image: p.images[0]?.src ?? null,
      price: p.variants[0]?.price ?? null,
    })),
    planLimit: {
      maxProducts,
      used,
      overCap:
        maxProducts !== null && used !== null && count !== null && used + count > maxProducts,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------

export async function startImport(
  storeId: string,
  userId: string | undefined,
  input: { url: string; ownershipConfirmed: true }
) {
  const origin = normalizeShopifyOrigin(input.url);
  if (!origin.ok) throw sourceError(origin.code, origin.detail);
  await sweepStaleJobs(storeId);
  const db = await storeDb(storeId);
  const active = await db.shopifyImportJob.count({ where: { storeId, status: { in: ACTIVE } } });
  if (active > 0) {
    throw new AppError(429, 'SHOPIFY_IMPORT_BUSY', 'Finish the import in progress first.');
  }
  const recent = await db.shopifyImportJob.count({
    where: { storeId, createdAt: { gte: new Date(Date.now() - 86_400_000) } },
  });
  if (recent >= MAX_JOBS_PER_DAY) {
    throw new AppError(
      429,
      'SHOPIFY_IMPORT_DAILY_LIMIT',
      `At most ${MAX_JOBS_PER_DAY} imports per day.`
    );
  }
  // The plan must have room for at least one more product; each product re-checks it when created.
  await assertWithinLimit(storeId, 'maxProducts');

  // Re-read the source NOW: its shop id and currency are stored, never taken from the client.
  const meta = await fetchShopMeta(origin.data.origin);
  if (!meta.ok) throw sourceError(meta.code, meta.detail);

  const jobId = randomUUID();
  const now = new Date();
  await (
    await storeWriter(storeId)
  ).shopifyImportJob.create({
    data: {
      id: jobId,
      storeId,
      createdBy: userId ?? null,
      status: 'queued',
      sourceUrl: origin.data.origin,
      sourceHost: origin.data.host,
      sourceShopId: meta.data.shopId,
      sourceShopName: meta.data.name,
      sourceCurrency: meta.data.currency,
      ownershipConfirmedAt: now,
      ownershipConfirmedBy: userId ?? null,
      options: {},
      cursor: START_CURSOR,
      counts: {
        discovered: meta.data.productCount ?? 0,
        created: 0,
        skipped: 0,
        failed: 0,
        images: 0,
      },
    },
  });
  await enqueue(storeId, jobId);
  return { jobId };
}

/** Enqueue AFTER the request transaction commits; on a throw the job is marked failed (never left `queued`). */
async function enqueue(storeId: string, jobId: string) {
  await deferAfterTenantCommit(`shopify-import-enqueue:${jobId}`, async () => {
    try {
      await inngest.send({ name: 'shopify-import/started', data: { jobId, storeId } } as never);
    } catch (err) {
      logger.error({ err, jobId }, '[shopify-import] enqueue failed; failing the job');
      await failJob(storeId, jobId, 'ENQUEUE_FAILED');
    }
  });
}

export async function failJob(storeId: string, jobId: string, errorCode: string) {
  try {
    await runInStoreScope(storeId, async () => {
      await (
        await storeWriter(storeId)
      ).shopifyImportJob.updateMany({
        where: { id: jobId, storeId, status: { in: ACTIVE } },
        data: { status: 'failed', errorCode, completedAt: new Date() },
      });
    });
  } catch (err) {
    logger.error({ err, jobId }, '[shopify-import] could not mark job failed');
  }
}

/** A job nobody picked up or one that stopped moving is failed on the next read: never an orphan `queued`/`importing`. */
export async function sweepStaleJobs(storeId: string) {
  const now = Date.now();
  const w = await storeWriter(storeId);
  await w.shopifyImportJob.updateMany({
    where: { storeId, status: 'queued', updatedAt: { lt: new Date(now - STALE_QUEUED_MS) } },
    data: { status: 'failed', errorCode: 'NOT_STARTED', completedAt: new Date() },
  });
  await w.shopifyImportJob.updateMany({
    where: { storeId, status: 'importing', updatedAt: { lt: new Date(now - STALE_IMPORTING_MS) } },
    data: { status: 'failed', errorCode: 'STUCK', completedAt: new Date() },
  });
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

const JOB_SELECT = {
  id: true,
  status: true,
  sourceHost: true,
  sourceShopName: true,
  sourceCurrency: true,
  currencyAcknowledged: true,
  counts: true,
  cursor: true,
  errorCode: true,
  startedAt: true,
  completedAt: true,
  createdAt: true,
} as const;

const ITEM_SELECT = {
  id: true,
  kind: true,
  sourceId: true,
  sourceHandle: true,
  title: true,
  status: true,
  reasonCode: true,
  entityId: true,
  flags: true,
  createdAt: true,
} as const;

export async function listJobs(storeId: string) {
  await sweepStaleJobs(storeId);
  const jobs = await (
    await storeDb(storeId)
  ).shopifyImportJob.findMany({
    where: { storeId },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: JOB_SELECT,
  });
  return { jobs };
}

export async function getJob(storeId: string, jobId: string) {
  await sweepStaleJobs(storeId);
  const db = await storeDb(storeId);
  const job = await db.shopifyImportJob.findFirst({
    where: { id: jobId, storeId },
    select: JOB_SELECT,
  });
  if (!job) throw new AppError(404, 'NOT_FOUND', 'Import not found.');
  const grouped = await db.shopifyImportItem.groupBy({
    by: ['status'],
    where: { jobId, storeId, kind: 'product' },
    _count: { _all: true },
  });
  const itemCounts: Record<string, number> = {};
  for (const g of grouped) itemCounts[g.status] = g._count._all;
  // The next step the merchant must take: real stock. The feed carries no quantities, so every created draft starts at 0.
  const needsStock = await db.shopifyImportItem.count({
    where: { jobId, storeId, kind: 'product', status: 'created', flags: { has: 'STOCK_UNKNOWN' } },
  });
  return { ...job, itemCounts, needsStock };
}

async function requireJob(storeId: string, jobId: string) {
  const job = await (
    await storeDb(storeId)
  ).shopifyImportJob.findFirst({
    where: { id: jobId, storeId },
    select: { id: true, status: true },
  });
  if (!job) throw new AppError(404, 'NOT_FOUND', 'Import not found.');
  return job;
}

export async function listItems(
  storeId: string,
  jobId: string,
  opts: { status?: string; limit?: number; cursor?: string }
) {
  await requireJob(storeId, jobId);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const rows = await (
    await storeDb(storeId)
  ).shopifyImportItem.findMany({
    where: { jobId, storeId, ...(opts.status ? { status: opts.status } : {}) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    select: ITEM_SELECT,
  });
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}

export async function cancelJob(storeId: string, jobId: string) {
  const job = await requireJob(storeId, jobId);
  if (!ACTIVE.includes(job.status)) {
    throw new AppError(409, 'NOT_CANCELLABLE', 'This import has already finished.');
  }
  await (
    await storeWriter(storeId)
  ).shopifyImportJob.updateMany({
    where: { id: jobId, storeId, status: { in: ACTIVE } },
    data: { status: 'cancelled', completedAt: new Date() },
  });
}

// ---------------------------------------------------------------------------------------------
// The run: one durable step = one chunk (called by lib/inngest/functions/shopify-import-run.ts)
// ---------------------------------------------------------------------------------------------

export type ChunkResult = { done: true } | { done: false; pauseSec?: number };

async function setCursor(storeId: string, jobId: string, cursor: Cursor, counts?: object) {
  await (
    await storeWriter(storeId)
  ).shopifyImportJob.updateMany({
    where: { id: jobId, storeId, status: { in: ACTIVE } },
    data: { cursor, ...(counts ? { counts } : {}) },
  });
}

async function recount(storeId: string, jobId: string, discovered: number) {
  const db = await storeDb(storeId);
  const grouped = await db.shopifyImportItem.groupBy({
    by: ['status'],
    where: { jobId, storeId, kind: 'product' },
    _count: { _all: true },
  });
  const n = (s: string) => grouped.find(g => g.status === s)?._count._all ?? 0;
  return { discovered, created: n('created'), skipped: n('skipped'), failed: n('failed') };
}

export async function runImportChunk(storeId: string, jobId: string): Promise<ChunkResult> {
  const w = await storeWriter(storeId);
  // Only a `queued` job starts (an at-least-once event can arrive twice); `importing` continues.
  await w.shopifyImportJob.updateMany({
    where: { id: jobId, storeId, status: 'queued' },
    data: { status: 'importing', startedAt: new Date() },
  });
  const job = await (
    await storeDb(storeId)
  ).shopifyImportJob.findFirst({ where: { id: jobId, storeId } });
  if (!job || job.status !== 'importing') return { done: true };

  const cursor = { ...START_CURSOR, ...((job.cursor ?? {}) as Partial<Cursor>) };
  const counts = (job.counts ?? {}) as { discovered?: number };
  const discovered = counts.discovered ?? 0;

  if (cursor.page > MAX_PAGES) return finish(storeId, jobId, discovered, 'review');

  const page = await fetchProductsPage(job.sourceUrl, cursor.page);
  if (!page.ok) {
    if (page.code === 'RATE_LIMITED' && cursor.pauses < MAX_RATE_LIMIT_PAUSES) {
      await setCursor(storeId, jobId, { ...cursor, pauses: cursor.pauses + 1 });
      return { done: false, pauseSec: page.retryAfterSec ?? 30 };
    }
    const fails = cursor.fails + 1;
    if (fails >= MAX_CONSECUTIVE_SOURCE_FAILURES || page.code !== 'SOURCE_ERROR') {
      // The first page failing is the whole run failing; a later page failing keeps what was imported and says so.
      const code = page.code === 'RATE_LIMITED' ? 'SOURCE_BLOCKED' : `SOURCE_${page.code}`;
      if (cursor.page === 1 && cursor.offset === 0) {
        await failJob(storeId, jobId, code);
        return { done: true };
      }
      return finish(storeId, jobId, discovered, 'review', code);
    }
    await setCursor(storeId, jobId, { ...cursor, fails });
    return { done: false, pauseSec: 5 };
  }
  if (page.data.rawCount === 0) return finish(storeId, jobId, discovered, 'review');

  // Invalid entries of this page that carry an id become one skipped row each (first visit of the page only).
  if (cursor.offset === 0) {
    for (const bad of page.data.invalid) {
      if (!bad.id) continue;
      await writeItem(storeId, job, {
        sourceId: bad.id,
        status: 'skipped',
        reasonCode: 'SOURCE_INVALID',
        title: null,
        handle: null,
      });
    }
  }

  const slice = page.data.items.slice(cursor.offset, cursor.offset + CHUNK_PRODUCTS);
  let next: Cursor = { ...cursor, fails: 0, pauses: 0 };
  for (const raw of slice) {
    const current = await (
      await storeDb(storeId)
    ).shopifyImportJob.findFirst({ where: { id: jobId, storeId }, select: { status: true } });
    if (current?.status !== 'importing') return { done: true }; // cancelled between products
    await importOneProduct(storeId, job, raw);
    next = { ...next, offset: next.offset + 1 };
    await setCursor(storeId, jobId, next);
  }
  const consumed = cursor.offset + slice.length;
  if (consumed >= page.data.items.length) {
    // Page finished. A page shorter than the page size is the last one (saves a request); otherwise ask for the next.
    next = { page: cursor.page + 1, offset: 0, fails: 0, pauses: 0 };
    const total = await recount(storeId, jobId, discovered);
    if (total.created + total.skipped + total.failed >= MAX_PRODUCTS_PER_RUN) {
      return finish(storeId, jobId, discovered, 'review', 'RUN_CAP');
    }
    await setCursor(storeId, jobId, next, total);
  } else {
    await setCursor(storeId, jobId, next, await recount(storeId, jobId, discovered));
  }
  return { done: false };
}

async function finish(
  storeId: string,
  jobId: string,
  discovered: number,
  status: 'review' | 'done',
  errorCode?: string
): Promise<ChunkResult> {
  const total = await recount(storeId, jobId, discovered);
  await (
    await storeWriter(storeId)
  ).shopifyImportJob.updateMany({
    where: { id: jobId, storeId, status: { in: ACTIVE } },
    data: { status, counts: total, completedAt: new Date(), ...(errorCode ? { errorCode } : {}) },
  });
  await invalidateStoreProductCaches(storeId);
  return { done: true };
}

type JobRow = { id: string; sourceShopId: string; createdAt: Date };

async function writeItem(
  storeId: string,
  job: JobRow,
  a: {
    sourceId: string;
    status: 'created' | 'skipped' | 'failed';
    reasonCode?: string | null;
    entityId?: string | null;
    r2Keys?: string[];
    flags?: string[];
    title: string | null;
    handle: string | null;
  }
) {
  try {
    await (
      await storeWriter(storeId)
    ).shopifyImportItem.create({
      data: {
        jobId: job.id,
        storeId,
        sourceShopId: job.sourceShopId,
        kind: 'product',
        sourceId: a.sourceId,
        sourceHandle: a.handle,
        title: a.title ? a.title.slice(0, 300) : null,
        status: a.status,
        reasonCode: a.reasonCode ?? null,
        entityId: a.entityId ?? null,
        createdNew: true,
        r2Keys: a.r2Keys ?? [],
        flags: a.flags ?? [],
      },
    });
  } catch (err) {
    // The unique (store, job, kind, sourceId): a replayed step already wrote this row. Anything else is real.
    if (
      (err as { code?: string }).code === 'P2002' ||
      /UNIQUE/i.test(String((err as Error)?.message))
    ) {
      return;
    }
    throw err;
  }
}

/** The rows of earlier runs (any job of this store from the same source shop) that already made a product that still exists. */
async function alreadyImported(storeId: string, shopId: string, sourceId: string) {
  const db = await storeDb(storeId);
  const prior = await db.shopifyImportItem.findMany({
    where: { storeId, sourceShopId: shopId, kind: 'product', sourceId, status: 'created' },
    select: { entityId: true },
  });
  for (const p of prior) {
    if (!p.entityId) continue;
    const still = await db.product.findFirst({
      where: { id: p.entityId, storeId, deletedAt: null },
      select: { id: true },
    });
    if (still) return true;
  }
  return false;
}

export async function importOneProduct(
  storeId: string,
  job: JobRow,
  raw: Parameters<typeof mapProduct>[0]
): Promise<void> {
  const base = { sourceId: raw.id, title: raw.title, handle: raw.handle };
  const db = await storeDb(storeId);

  // Replay safety: this job already has a row for it (the step ran before).
  const own = await db.shopifyImportItem.findFirst({
    where: { storeId, jobId: job.id, kind: 'product', sourceId: raw.id },
    select: { id: true },
  });
  if (own) return;
  if (await alreadyImported(storeId, job.sourceShopId, raw.id)) {
    await writeItem(storeId, job, { ...base, status: 'skipped', reasonCode: 'ALREADY_IMPORTED' });
    return;
  }

  const src = await db.shopifyImportJob.findFirst({
    where: { id: job.id, storeId },
    select: { sourceCurrency: true },
  });
  const mapped = mapProduct(raw, { currency: src?.sourceCurrency ?? null });
  if (!mapped.ok) {
    await writeItem(storeId, job, { ...base, status: 'skipped', reasonCode: mapped.reason });
    return;
  }
  const p = mapped.product;
  const flags = new Set<string>(p.flags);

  // A product SKU is unique per store (live products): a clash drops the SKU (the product is kept) and says so.
  const sku = p.sku && !(await skuTaken(storeId, p.sku)) ? p.sku : null;
  if (p.sku && !sku) flags.add('SKU_CONFLICT_DROPPED');

  // Images are copied BEFORE the product exists; if anything later fails they are deleted again.
  const copied = new Map<string, { url: string; key: string }>();
  let failedImages = 0;
  const queue = [
    ...p.images.map(i => i.src),
    ...p.variants.map(v => v.imageSrc).filter((s): s is string => !!s),
  ];
  const unique = [...new Set(queue)];
  for (let i = 0; i < unique.length; i += IMAGE_CONCURRENCY) {
    await Promise.all(
      unique.slice(i, i + IMAGE_CONCURRENCY).map(async src => {
        try {
          const c = await copyImageToStore(storeId, src);
          copied.set(src, { url: c.url, key: c.key });
        } catch (err) {
          failedImages++;
          if (!(err instanceof ImageCopyError)) logger.warn({ err }, '[shopify-import] image copy');
          flags.add(err instanceof ImageCopyError ? err.code : 'IMAGE_FETCH_FAILED');
        }
      })
    );
  }
  const keys = [...copied.values()].map(c => c.key);
  const images = p.images.flatMap(i => {
    const c = copied.get(i.src);
    return c ? [{ url: c.url, alt: i.alt ?? undefined }] : [];
  });
  if (failedImages > 0) flags.add('IMAGE_FAILED');
  if (images.length === 0) flags.add('NO_IMAGES');

  const cleanupImages = () =>
    Promise.all(keys.map(k => StorageService.delete(k).catch(() => undefined)));

  let productId: string;
  try {
    const product = await ProductService.create(storeId, {
      name: p.name,
      nameAr: p.nameAr,
      description: p.description || null,
      descriptionAr: p.descriptionAr,
      price: p.price,
      compareAtPrice: p.compareAtPrice,
      sku,
      // Drafts only, always. The source's own published state is ignored.
      status: 'draft',
      // The feed carries no quantity: every draft starts at 0 and the merchant enters real stock.
      inventory: 0,
      images,
    } as never);
    productId = product.id;
  } catch (err) {
    await cleanupImages();
    const e = err as { code?: string };
    const reason =
      e.code === 'PLAN_LIMIT_REACHED' || e.code === 'PLAN_LIMIT'
        ? 'PLAN_LIMIT'
        : e.code === 'P2002'
          ? 'SKU_CONFLICT'
          : 'CREATE_FAILED';
    if (reason === 'CREATE_FAILED')
      logger.error({ err, sourceId: raw.id }, '[shopify-import] create failed');
    await writeItem(storeId, job, { ...base, status: 'failed', reasonCode: reason });
    return;
  }

  if (p.variants.length > 0) {
    const rows = variantRows(p, sku, copied);
    try {
      const money = await storeMoney(storeId);
      if (money) {
        // Durable Object store: the variants are one atomic section (replace semantics on the product just created).
        await money.importBatch({
          rows: [
            {
              rowIndex: 0,
              existingId: productId,
              existingSlug: null,
              slug: '',
              fields: { status: 'draft' },
              imported: {},
              categoryIds: null,
              tagIds: null,
              imageUrls: null,
              variants: rows,
            },
          ],
          aiFields: [],
        });
      } else {
        await withMoneyTx(prisma, tx => createVariantsForProductTx(tx, storeId, productId, rows));
      }
    } catch (err) {
      // A draft with half its variants is worse than no draft: remove it and the images it owned.
      logger.error(
        { err, sourceId: raw.id },
        '[shopify-import] variants failed; removing the draft'
      );
      await (await storeWriter(storeId)).product
        .deleteMany({ where: { id: productId, storeId, status: 'draft' } })
        .catch(() => undefined);
      await cleanupImages();
      await writeItem(storeId, job, { ...base, status: 'failed', reasonCode: 'VARIANTS_FAILED' });
      return;
    }
  }

  await writeItem(storeId, job, {
    ...base,
    status: 'created',
    entityId: productId,
    r2Keys: keys,
    flags: [...flags],
  });
}

function variantRows(
  p: MappedProduct,
  productSku: string | null,
  copied: Map<string, { url: string; key: string }>
): VariantImportRow[] {
  return p.variants.map(v => {
    const o = v.optionValues;
    const n = p.options;
    return {
      parentSku: productSku ?? '',
      sku: v.sku ?? undefined,
      price: v.price,
      compareAtPrice: v.compareAtPrice ?? undefined,
      inventory: 0,
      weight: v.weightKg ?? undefined,
      imageUrl: v.imageSrc ? copied.get(v.imageSrc)?.url : undefined,
      option1Name: n[0]?.name,
      option1Value: o[0] || undefined,
      option2Name: n[1]?.name,
      option2Value: o[1] || undefined,
      option3Name: n[2]?.name,
      option3Value: o[2] || undefined,
    };
  });
}

/** Whether a LIVE product of the store already uses this SKU (the unique index ignores soft-deleted products). */
async function skuTaken(storeId: string, sku: string): Promise<boolean> {
  const hit = await (
    await storeDb(storeId)
  ).product.findFirst({ where: { storeId, sku, deletedAt: null }, select: { id: true } });
  return hit !== null;
}
