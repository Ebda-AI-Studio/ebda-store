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
import { runInStoreScope } from '@ebda/database';
import { storeDb, storeMoney, storeWriter } from '../lib/repo-factory';
import { AppError } from '../middleware/error-handler';
import { storeActiveForJob } from '../lib/jobs/store-db';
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
import { MAX_TAGS, MAX_VARIANTS, mapProduct, type MappedProduct } from '../lib/shopify/mappers';
import { copyImageToStore, ImageCopyError } from '../lib/shopify/image-copy';
import { IMAGE_UPLOAD_MAX_BYTES } from '@ebda/shared';
import { StorageService } from './storage.service';
import { deleteR2ObjectIfOrphan } from './r2-cleanup.service';
import { assertBarcodeAvailable, parseBarcodeOrThrow } from './barcode.service';
import {
  recordHandleRedirect,
  settleExtraClaims,
  runCollectionsStep,
  runPagesStep,
} from './shopify-import-extras.service';
import { ProductService } from './product.service';
import type { VariantImportRow } from './bulk.service';
import { assertWithinLimit, countUsage } from './plan-limit.service';
import { getEntitlements } from './plan-entitlements';

const ACTIVE = ['queued', 'importing'];
const STALE_QUEUED_MS = 10 * 60_000;
const STALE_IMPORTING_MS = 30 * 60_000;
/** Jobs a store may start per rolling 24 hours (plan section 4). */
const MAX_JOBS_PER_DAY = 3;
/** Products handled per durable step: bounds the subrequests (one product = at most 30 image fetches) and the step time. */
const CHUNK_PRODUCTS = 3;
/**
 * A step stops taking new products after this long (the product in hand always finishes), so one slow source cannot run a step past
 * the platform's 15 minute limit and overlap its own retry. The cursor is saved, the next step continues.
 */
const STEP_BUDGET_MS = 8 * 60_000;
/** v1 ceiling for ONE import: a clear message (job error PRODUCT_CAP) when the source has more. */
const MAX_PRODUCTS_PER_IMPORT = 500;
/** Total bytes of images one job may copy (the plan's own storage quota is checked before every download as well). */
const JOB_BYTE_BUDGET = 1024 * 1024 * 1024;
/**
 * Subrequests (source fetches, storage calls, Durable Object calls, D1 statements) one Workflow instance may make: 10,000 on Workers
 * Paid (Cloudflare Workflows limits, read 2026-12-07). The run hands over to a fresh instance long before that.
 * MEASURED on workerd (workers-do/shopify-import.test.ts, N3): about 55 per product without images, about 20 more per image and about
 * 15 per step. The constants are those numbers with a margin; a test fails if a real run ever costs more than it reports.
 */
// pq-allow(unused-export): imported by apps/api/workers-do/shopify-import.test.ts (the guard does not count workerd tests)
export const REQS_PER_CHUNK = 20;
const REQS_PER_PRODUCT = 70;
const REQS_PER_IMAGE = 25;
/** A barcode is parsed, then read for a clash (at least 2 calls); a tag is looked up and created (2 calls); measured, with margin (N3). */
const REQS_PER_BARCODE = 4;
const REQS_PER_TAG = 4;
/** Removing one copied file asks the store and the platform tables first, then deletes; measured about 18 per file, counted with margin. */
const REQS_PER_FILE_REMOVAL = 25;
/**
 * A step stops taking new products once the products so far have used this many estimated calls (the product in hand always
 * finishes). Barcodes and tags make one product cost up to ~1,500 calls, so three per step could pass what a retried step may use.
 */
const STEP_REQS_BUDGET = 900;
/** One import may run this long in all (pauses included), then it fails with RUN_TIME: a source that keeps answering 429 cannot hold the one slot. */
const MAX_RUN_MS = 24 * 60 * 60_000;
/**
 * One instance hands over after this many steps OR this many estimated subrequests, whichever comes first. 1,900 leaves room for the
 * worst step (WORST_STEP_REQS below: the step's call budget plus one largest product) to run TWICE (a step is retried once) and still stay under 10,000; the
 * estimate itself is checked against the counted subrequests on workerd (N3).
 */
export const HANDOVER = { chunks: 20, requests: 1900 };
/** Invalid source rows written as skipped items per page: a hostile feed cannot fill the table. */
const MAX_INVALID_ROWS_WRITTEN = 50;
/** ... and in total for one job. */
const MAX_INVALID_ROWS_PER_JOB = 100;
/** Failed image copies one job tolerates before it stops fetching images from that source. */
const MAX_IMAGE_FAILURES_PER_JOB = 30;
const MAX_CONSECUTIVE_SOURCE_FAILURES = 3;
const MAX_RATE_LIMIT_PAUSES = 5;
const IMAGE_CONCURRENCY = 3;

type Phase = 'products' | 'collections' | 'pages';
type Cursor = {
  /** which part of the run this is: the products first, then collections, then pages (absent = products) */
  phase?: Phase;
  page: number;
  offset: number;
  fails: number;
  pauses: number;
  /** products handled by this job (the 500 ceiling), image bytes copied, calls made (approximate) */
  n?: number;
  bytes?: number;
  reqs?: number;
  /** invalid source entries written as skipped rows so far */
  inv?: number;
  /** failed image copies so far: past MAX_IMAGE_FAILURES_PER_JOB the source's images are left alone */
  imgFails?: number;
  /** steps this job has started, across every Workflow instance: the whole-run limit survives a hand-over */
  steps?: number;
};
const START_CURSOR: Cursor = {
  page: 1,
  offset: 0,
  fails: 0,
  pauses: 0,
  n: 0,
  bytes: 0,
  reqs: 0,
  steps: 0,
};
/** Steps one job may take in total (5,000 products at 3 per step, plus pauses and page turns), then it fails with RUN_CAP. */
const MAX_STEPS = 2200;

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
  input: {
    url: string;
    ownershipConfirmed: true;
    include?: { collections?: boolean; pages?: boolean };
  }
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
  try {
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
        options: {
          collections: input.include?.collections !== false,
          pages: input.include?.pages !== false,
        },
        cursor: { ...START_CURSOR, phase: 'products' },
        counts: {
          discovered: meta.data.productCount ?? 0,
          created: 0,
          skipped: 0,
          failed: 0,
          images: 0,
        },
      },
    });
  } catch (err) {
    // The two start limits live in the store's database (migration 0011), so parallel starts cannot both pass.
    const msg = String((err as Error)?.message);
    if (/SHOPIFY_IMPORT_DAILY_LIMIT/.test(msg))
      throw new AppError(
        429,
        'SHOPIFY_IMPORT_DAILY_LIMIT',
        `At most ${MAX_JOBS_PER_DAY} imports per day.`
      );
    if (isUnique(err))
      throw new AppError(429, 'SHOPIFY_IMPORT_BUSY', 'Finish the import in progress first.');
    throw err;
  }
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
      // No step runs for a failed job any more: nothing it half made stays behind.
      await settleJobClaims(storeId, jobId);
    });
  } catch (err) {
    logger.error({ err, jobId }, '[shopify-import] could not mark job failed');
  }
}

/** A job nobody picked up or one that stopped moving is failed on the next read: never an orphan `queued`/`importing`. */
export async function sweepStaleJobs(storeId: string) {
  const now = Date.now();
  const w = await storeWriter(storeId);
  const db = await storeDb(storeId);
  const stale = (await db.shopifyImportJob.findMany({
    where: {
      storeId,
      OR: [
        { status: 'queued', updatedAt: { lt: new Date(now - STALE_QUEUED_MS) } },
        { status: 'importing', updatedAt: { lt: new Date(now - STALE_IMPORTING_MS) } },
      ],
    },
    select: { id: true, status: true },
  })) as Array<{ id: string; status: string }>;
  if (stale.length === 0) return;
  await w.shopifyImportJob.updateMany({
    where: { storeId, status: 'queued', updatedAt: { lt: new Date(now - STALE_QUEUED_MS) } },
    data: { status: 'failed', errorCode: 'NOT_STARTED', completedAt: new Date() },
  });
  await w.shopifyImportJob.updateMany({
    where: { storeId, status: 'importing', updatedAt: { lt: new Date(now - STALE_IMPORTING_MS) } },
    data: { status: 'failed', errorCode: 'STUCK', completedAt: new Date() },
  });
  // A dead job leaves no pending claim behind: what it half made is removed if untouched, kept if anything changed.
  for (const j of stale) await settleJobClaims(storeId, j.id);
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
  // (a `flags has` filter is not supported by the store client; the count of created drafts is the same number)
  const needsStock = itemCounts.created ?? 0;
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
  opts: { status?: string; kind?: string; limit?: number; cursor?: string }
) {
  await requireJob(storeId, jobId);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const rows = await (
    await storeDb(storeId)
  ).shopifyImportItem.findMany({
    where: {
      jobId,
      storeId,
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.kind ? { kind: opts.kind } : {}),
    },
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

/** `requests` = approximate outbound + store calls this step made (the run continues in a new Workflow instance past a budget). */
type ChunkResult = { done: true } | { done: false; pauseSec?: number; requests?: number };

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

export async function runImportChunk(
  storeId: string,
  jobId: string,
  opts: { stepBudgetMs?: number; maxSteps?: number } = {}
): Promise<ChunkResult> {
  const t0 = Date.now();
  const w = await storeWriter(storeId);
  // Only a `queued` job starts (an at-least-once event can arrive twice); `importing` continues.
  await w.shopifyImportJob.updateMany({
    where: { id: jobId, storeId, status: 'queued' },
    data: { status: 'importing', startedAt: new Date() },
  });
  const job = await (
    await storeDb(storeId)
  ).shopifyImportJob.findFirst({ where: { id: jobId, storeId } });
  if (!job || job.status !== 'importing') {
    // a cancelled or failed job: whatever its last step half made is settled now (removed if untouched, kept if changed)
    if (job && (job.status === 'cancelled' || job.status === 'failed'))
      await settleJobClaims(storeId, jobId);
    return { done: true };
  }

  const cursor = { ...START_CURSOR, ...((job.cursor ?? {}) as Partial<Cursor>) };
  const counts = (job.counts ?? {}) as { discovered?: number };
  const discovered = counts.discovered ?? 0;

  // The whole-run step limit lives on the job row, so a hand-over to a fresh Workflow instance does not reset it.
  cursor.steps = (cursor.steps ?? 0) + 1;
  if (cursor.steps > (opts.maxSteps ?? MAX_STEPS)) {
    await failJob(storeId, jobId, 'RUN_CAP');
    return { done: true };
  }

  if (job.startedAt && Date.now() - new Date(job.startedAt).getTime() > MAX_RUN_MS) {
    await failJob(storeId, jobId, 'RUN_TIME');
    return { done: true };
  }

  if (cursor.phase === 'collections' || cursor.phase === 'pages')
    return runExtraPhase(storeId, job, cursor, discovered);
  if (cursor.page > MAX_PAGES) return endOfProducts(storeId, job, cursor, discovered);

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
  if (page.data.rawCount === 0) return endOfProducts(storeId, job, cursor, discovered);

  // Invalid entries of this page that carry an id become one skipped row each (first visit of the page only), at most
  // MAX_INVALID_ROWS_WRITTEN per page: a hostile feed cannot fill the table.
  const next0: Cursor = { ...cursor };
  if (cursor.offset === 0) {
    for (const [n, bad] of page.data.invalid.slice(0, MAX_INVALID_ROWS_WRITTEN).entries()) {
      // a cap per JOB as well as per page, and the stored id is only ever a short digit id or a position, never raw feed text
      if ((next0.inv ?? 0) >= MAX_INVALID_ROWS_PER_JOB) break;
      next0.inv = (next0.inv ?? 0) + 1;
      await writeItem(storeId, job, {
        sourceId: bad.id && /^\d{1,20}$/.test(bad.id) ? bad.id : `bad-${cursor.page}-${n}`,
        status: 'skipped',
        reasonCode: 'SOURCE_INVALID',
        title: null,
        handle: null,
      });
    }
  }

  const slice = page.data.items.slice(cursor.offset, cursor.offset + CHUNK_PRODUCTS);
  let next: Cursor = { ...next0, fails: 0, pauses: 0, n: cursor.n ?? 0 };
  next.reqs = (next.reqs ?? 0) + REQS_PER_CHUNK; // the page fetch, the job reads, the recount
  for (const raw of slice) {
    // The store must still be open and the job still running between products (a closed store stops the run).
    if (!(await storeActiveForJob(storeId, 'shopify-import-run'))) {
      await failJob(storeId, jobId, 'STORE_NOT_ACTIVE');
      return { done: true };
    }
    const current = await (
      await storeDb(storeId)
    ).shopifyImportJob.findFirst({ where: { id: jobId, storeId }, select: { status: true } });
    if (current?.status !== 'importing') {
      // cancelled between products: this step is the only thing that could still own a pending claim
      await settleJobClaims(storeId, jobId);
      return { done: true };
    }
    // The cap counts NEW attempts only (`n`): products already imported are skipped without using it up, so a shop with more
    // than 500 products can be imported in several runs. The pages read per run stay bounded by MAX_PAGES.
    const r = await importOneProduct(storeId, job, raw, {
      bytesLeft: JOB_BYTE_BUDGET - (next.bytes ?? 0),
      imageFailsLeft: MAX_IMAGE_FAILURES_PER_JOB - (next.imgFails ?? 0),
      allowNew: (next.n ?? 0) < MAX_PRODUCTS_PER_IMPORT,
    });
    next = {
      ...next,
      offset: next.offset + 1,
      n: (next.n ?? 0) + (r.attempted ? 1 : 0),
      bytes: (next.bytes ?? 0) + r.bytes,
      imgFails: (next.imgFails ?? 0) + r.imageFails,
      reqs: (next.reqs ?? 0) + r.reqs,
    };
    if (r.stop) {
      await setCursor(storeId, jobId, next);
      return finish(storeId, jobId, discovered, 'review', r.stop);
    }
    await setCursor(storeId, jobId, next);
    // time is up: the product in hand is done, the rest of the slice is the next step's (at least one product per step)
    if (Date.now() - t0 >= (opts.stepBudgetMs ?? STEP_BUDGET_MS)) break;
    if ((next.reqs ?? 0) - (cursor.reqs ?? 0) >= STEP_REQS_BUDGET) break; // the step's call budget is spent
  }
  if (next.offset >= page.data.items.length) {
    // Page finished. A page shorter than the page size is the last one (saves a request); otherwise ask for the next.
    next = { ...next, page: cursor.page + 1, offset: 0, fails: 0, pauses: 0 };
    const total = await recount(storeId, jobId, discovered);
    await setCursor(storeId, jobId, next, total);
  } else {
    await setCursor(storeId, jobId, next, await recount(storeId, jobId, discovered));
  }
  return { done: false, requests: (next.reqs ?? 0) - (cursor.reqs ?? 0) };
}

/** The phases after the products, in order, that this job asked for (options default to on). */
function phasesAfterProducts(options: unknown): Phase[] {
  const o = (options ?? {}) as { collections?: boolean; pages?: boolean };
  return [
    ...(o.collections === false ? [] : ['collections' as const]),
    ...(o.pages === false ? [] : ['pages' as const]),
  ];
}

async function goToPhase(
  storeId: string,
  job: { id: string; options?: unknown },
  from: Phase,
  cursor: Cursor,
  discovered: number
): Promise<ChunkResult> {
  const order: Phase[] = ['products', ...phasesAfterProducts(job.options)];
  const next = order[order.indexOf(from) + 1];
  if (!next) return finish(storeId, job.id, discovered, 'review');
  // Only the position restarts. The run-wide budgets (steps, bytes, calls, failed images) go on across phases: a new phase must not
  // hand the job a fresh allowance.
  await setCursor(
    storeId,
    job.id,
    { ...cursor, phase: next, page: 1, offset: 0, fails: 0, pauses: 0 },
    await recount(storeId, job.id, discovered)
  );
  return { done: false };
}

const endOfProducts = (
  storeId: string,
  job: { id: string; options?: unknown },
  cursor: Cursor,
  discovered: number
) => goToPhase(storeId, job, 'products', cursor, discovered);

/** One bounded step of the collections / pages phase (a single collection or page), then the next phase when it is done. */
async function runExtraPhase(
  storeId: string,
  job: { id: string; sourceShopId: string; sourceUrl: string; options?: unknown },
  cursor: Cursor,
  discovered: number
): Promise<ChunkResult> {
  const phase = cursor.phase as 'collections' | 'pages';
  // the same guards as between products: a closed store or a cancelled job stops the run before anything is written
  if (!(await storeActiveForJob(storeId, 'shopify-import-run'))) {
    await failJob(storeId, job.id, 'STORE_NOT_ACTIVE');
    return { done: true };
  }
  const current = await (
    await storeDb(storeId)
  ).shopifyImportJob.findFirst({ where: { id: job.id, storeId }, select: { status: true } });
  if (current?.status !== 'importing') {
    await settleJobClaims(storeId, job.id);
    return { done: true };
  }
  const step = await (phase === 'collections' ? runCollectionsStep : runPagesStep)(
    storeId,
    job,
    cursor,
    {
      bytesLeft: JOB_BYTE_BUDGET - (cursor.bytes ?? 0),
      imageFailsLeft: MAX_IMAGE_FAILURES_PER_JOB - (cursor.imgFails ?? 0),
    }
  );
  const spent: Cursor = {
    ...cursor,
    bytes: (cursor.bytes ?? 0) + step.bytes,
    imgFails: (cursor.imgFails ?? 0) + step.imageFails,
    reqs: (cursor.reqs ?? 0) + REQS_PER_CHUNK + step.reqs,
  };
  const requests = REQS_PER_CHUNK + step.reqs;
  if (step.kind === 'next') {
    const r = await goToPhase(storeId, job, phase, spent, discovered);
    return r.done ? r : { ...r, requests };
  }
  await setCursor(storeId, job.id, { ...spent, ...step.cursor, phase });
  return { done: false, requests, ...(step.pauseSec ? { pauseSec: step.pauseSec } : {}) };
}

async function finish(
  storeId: string,
  jobId: string,
  discovered: number,
  status: 'review' | 'done',
  errorCode?: string
): Promise<ChunkResult> {
  // A normal end leaves no pending claim (and no orphan draft or file) behind either: settled first, so the counts below are final.
  await settleJobClaims(storeId, jobId);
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
type ItemBase = { sourceId: string; title: string | null; handle: string | null };

const isUnique = (err: unknown) =>
  (err as { code?: string }).code === 'P2002' || /UNIQUE/i.test(String((err as Error)?.message));

/** Most images one product may bring: bounds the copies per step and every `in` list below the 100-parameter limit. */
const MAX_IMAGES_PER_PRODUCT = 40;

/** The most calls ONE step can be estimated to use: the budget it stops at plus the largest single product (N3 checks it against the limit). */
// pq-allow(unused-export): imported by apps/api/workers-do/shopify-import.test.ts (the guard does not count workerd tests)
export const WORST_STEP_REQS =
  STEP_REQS_BUDGET +
  REQS_PER_CHUNK +
  REQS_PER_PRODUCT +
  REQS_PER_IMAGE * MAX_IMAGES_PER_PRODUCT +
  REQS_PER_BARCODE * (MAX_VARIANTS + 1) +
  REQS_PER_TAG * MAX_TAGS +
  // the product in hand may fail after its copies and have its files removed again
  REQS_PER_FILE_REMOVAL * MAX_IMAGES_PER_PRODUCT;

/** A finished row for an item that made no product (skipped / failed), or one image report. */
async function writeItem(
  storeId: string,
  job: JobRow,
  a: ItemBase & {
    kind?: 'product' | 'image';
    status: 'skipped' | 'failed';
    reasonCode: string;
  }
) {
  try {
    await (
      await storeWriter(storeId)
    ).shopifyImportItem.create({
      data: itemData(storeId, job, a, {
        kind: a.kind ?? 'product',
        status: a.status,
        reasonCode: a.reasonCode,
        entityId: null,
        flags: [],
        r2Keys: [],
      }),
    });
  } catch (err) {
    // The unique (store, job, kind, sourceId): a replayed step already wrote this row. Anything else is real.
    if (!isUnique(err)) throw err;
  }
}

function itemData(
  storeId: string,
  job: JobRow,
  a: ItemBase,
  v: {
    kind: string;
    status: string;
    reasonCode: string | null;
    entityId: string | null;
    flags: string[];
    r2Keys: string[];
  }
) {
  return {
    jobId: job.id,
    storeId,
    sourceShopId: job.sourceShopId,
    kind: v.kind,
    sourceId: a.sourceId.slice(0, 64),
    sourceHandle: a.handle ? a.handle.slice(0, 255) : null,
    title: a.title ? a.title.slice(0, 300) : null,
    status: v.status,
    reasonCode: v.reasonCode,
    entityId: v.entityId,
    createdNew: true,
    r2Keys: v.r2Keys,
    flags: v.flags,
  };
}

type ClaimRow = {
  id: string;
  jobId: string;
  sourceId: string;
  status: string;
  entityId: string | null;
  r2Keys: unknown;
  reasonCode: string | null;
  createdAt: Date;
};
const CLAIM_SELECT = {
  id: true,
  jobId: true,
  sourceId: true,
  status: true,
  entityId: true,
  r2Keys: true,
  reasonCode: true,
  createdAt: true,
} as const;

/** Update the claim row of one product (the row is the fact "this source product has this entity"). */
async function updateClaim(
  storeId: string,
  jobId: string,
  sourceId: string,
  data: Record<string, unknown>
) {
  await (
    await storeWriter(storeId)
  ).shopifyImportItem.updateMany({
    where: { storeId, jobId, kind: 'product', sourceId },
    data,
  });
}

/**
 * Remember what the importer last wrote, as DATABASE clock values (never this Worker's clock): the product's updatedAt, the newest
 * child timestamp (variants updatedAt, images createdAt) and the child counts. Cleanup keeps the draft when any of it differs.
 * Format `stamp:<productUpdatedAt>:<childMax>:<variants>.<images>.<tags>` (an older `stamp:<ms>` is still read).
 */
async function stampClaim(
  storeId: string,
  jobId: string,
  sourceId: string,
  productId: string
): Promise<number | null> {
  const p = (await (
    await storeDb(storeId)
  ).product.findFirst({
    where: { id: productId, storeId },
    select: {
      updatedAt: true,
      variants: { select: { updatedAt: true } },
      images: { select: { createdAt: true } },
      tags: { select: { tagId: true } },
    },
  })) as {
    updatedAt?: Date;
    variants: Array<{ updatedAt: Date }>;
    images: Array<{ createdAt: Date }>;
    tags: unknown[];
  } | null;
  if (!p?.updatedAt) return null;
  const pu = new Date(p.updatedAt).getTime();
  const childMax = Math.max(
    pu,
    ...p.variants.map(v => new Date(v.updatedAt).getTime()),
    ...p.images.map(i => new Date(i.createdAt).getTime())
  );
  await updateClaim(storeId, jobId, sourceId, {
    reasonCode: `stamp:${pu}:${childMax}:${p.variants.length}.${p.images.length}.${p.tags.length}`,
  });
  return pu;
}

type Stamp = { pu: number; since: number; counts: [number, number, number] | null };
function parseStamp(reasonCode: string | null): Stamp | null {
  const m = /^stamp:(\d+)(?::(\d+):(\d+)\.(\d+)\.(\d+))?$/.exec(reasonCode ?? '');
  if (!m) return null;
  const pu = Number(m[1]);
  return m[2]
    ? { pu, since: Number(m[2]), counts: [Number(m[3]), Number(m[4]), Number(m[5])] }
    : { pu, since: pu, counts: null };
}

/** How long after createdAt an UNSTAMPED draft may have been updated by its own create (DB clock). */
const UNSTAMPED_WINDOW_MS = 2000;

/**
 * Product relations the importer writes itself, or the system fills by itself (computed rows that go with the draft). Everything
 * else on the Product model is the merchant's work or an order's, and ANY row there keeps the draft. The two lists together must
 * name every relation of the Product model in schema.prisma (tests/unit/shopify-import-relations.test.ts fails when one is added
 * and not considered), so a new table related to products is never silently left out.
 */
// pq-allow(unused-export): imported by tests/unit/shopify-import-relations.test.ts
export const IMPORTER_OR_SYSTEM_RELATIONS = [
  'store',
  'sizeChart',
  'images',
  'tags',
  'variants',
  'inventoryHistory',
  'embedding',
  'embedFailure',
  'dailyViews',
  'aiRecsAsSource',
  'aiRecsAsTarget',
] as const;
// pq-allow(unused-export): imported by tests/unit/shopify-import-relations.test.ts
export const MERCHANT_RELATIONS = [
  'categories',
  'cartItems',
  'orderItems',
  'wishlists',
  'reviews',
  'returnItems',
  'options',
  'relationsAsSource',
  'relationsAsTarget',
  'faqs',
  'purchaseOrderItems',
  'stockAdjustmentItems',
  'reorderRules',
  'backorderLines',
  'warehouseStock',
  'countLines',
  'bundleItems',
  'model3d',
  'priceTiers',
  'catalogImportItems',
  // written by merchant-facing services too (suggestion actions, manual pairings): any row keeps the draft
  'reorderSuggestions',
  'deadstockFlags',
  'fbtAsProduct1',
  'fbtAsProduct2',
] as const;
/** The merchant relations that are one row, not a list (filtered with `is: null`, not `none`). */
// pq-allow(unused-export): imported by tests/unit/shopify-import-relations.test.ts
export const TO_ONE_RELATIONS: readonly string[] = ['model3d'];

/** The claim mark once the variants write succeeded: from then on the draft is complete and is never deleted by a clean-up. */
const VARIANTS_WRITTEN = 'VARIANTS_WRITTEN';

/**
 * The condition of the delete itself: the product is still a draft, still has the stamped updatedAt, no stock (the importer wrote 0),
 * no stock history, no variant or image written after the stamp, no variant with stock, nothing in the merchant-only child tables.
 * Evaluated by the database inside the DELETE, so an edit between a check and the delete cannot be lost.
 */
function untouchedWhere(
  storeId: string,
  id: string,
  productUpdatedAt: Date,
  since: Date,
  ourImageUrls: string[],
  stamped: boolean
) {
  return {
    id,
    storeId,
    status: 'draft' as const,
    deletedAt: null,
    // stamped: exactly the stamped updatedAt. Unstamped: within a short DATABASE-clock window of createdAt (the create itself moves
    // updatedAt a few ms after createdAt, measured 6 ms on workerd; stock and children are guarded below, not by this)
    updatedAt: stamped
      ? productUpdatedAt
      : { lte: new Date(productUpdatedAt.getTime() + UNSTAMPED_WINDOW_MS) },
    inventory: 0,
    variants: { none: { OR: [{ updatedAt: { gt: since } }, { inventory: { not: 0 } }] } },
    // an image the importer did not copy (its own urls are on the claim) or one added after the stamp is the merchant's
    images: {
      none: {
        OR: [
          // unstamped: the importer's own images were written after the product row, so only their urls tell them apart
          ...(stamped ? [{ createdAt: { gt: since } }] : []),
          { url: { notIn: ourImageUrls } },
        ],
      },
    },
    inventoryHistory: { none: { createdAt: { gt: since } } },
    // the importer writes tags only in the variants write (after which a draft is never deleted): any tag row is the merchant's
    tags: { none: {} },
    ...Object.fromEntries(
      MERCHANT_RELATIONS.map(k => [k, TO_ONE_RELATIONS.includes(k) ? { is: null } : { none: {} }])
    ),
  };
}

const keysOf = (c: { r2Keys: unknown }) => (Array.isArray(c.r2Keys) ? (c.r2Keys as string[]) : []);

/** Copied files of a claim, removed only when nothing in the store still uses them. */
async function removeKeys(storeId: string, keys: string[]) {
  for (const k of keys)
    await deleteR2ObjectIfOrphan(StorageService.getPublicUrl(k), {
      ownerStoreId: storeId,
      ownStoreOnly: true,
    });
}

/**
 * Settle a claim whose step never finished (a crash, a dead job, a cancel): remove what the importer half made, but NEVER anything
 * that may have changed since the importer wrote it. When in doubt the draft is KEPT, counted as imported and flagged. The delete
 * carries the whole "untouched" condition (untouchedWhere), so it is decided inside the database, not by an earlier read.
 */
async function settleClaim(
  storeId: string,
  c: ClaimRow,
  reason = 'ABANDONED',
  spent?: { reqs: number }
): Promise<'removed' | 'kept'> {
  const db = await storeDb(storeId);
  const w = await storeWriter(storeId);
  const p = c.entityId
    ? ((await db.product.findFirst({
        where: { id: c.entityId, storeId },
        select: {
          id: true,
          status: true,
          updatedAt: true,
          createdAt: true,
          deletedAt: true,
          _count: { select: { variants: true, images: true, tags: true } },
        },
      })) as {
        id: string;
        status: string;
        updatedAt: Date;
        createdAt: Date;
        deletedAt: Date | null;
        _count: { variants: number; images: number; tags: number };
      } | null)
    : null;
  if (p) {
    const st = parseStamp(c.reasonCode);
    const countsMoved =
      st?.counts !== null &&
      st !== null &&
      (st.counts![0] !== p._count.variants ||
        st.counts![1] !== p._count.images ||
        st.counts![2] !== p._count.tags);
    // No stamp yet: the product must still be exactly as created (updatedAt = createdAt) with no child at all.
    const stampAt = st ? new Date(st.pu) : new Date(p.createdAt);
    const since = st ? new Date(st.since) : new Date(p.createdAt);
    // Once the variants write succeeded the draft is complete: it is never deleted, only marked. Before that, deleted only when
    // untouched. A delete that fails (a row that restricts it, a lost reply) is "kept" too.
    const complete = c.reasonCode === VARIANTS_WRITTEN;
    let removed = false;
    // A coupon or promotion that names the draft keeps it (those lists are ids, not relations, so the delete condition cannot see them).
    const named =
      !complete &&
      ((await db.coupon.findFirst({
        where: { storeId, scopeProductIds: { has: p.id } },
        select: { id: true },
      })) ||
        (await db.promotion.findFirst({
          where: { storeId, scopeProductIds: { has: p.id } },
          select: { id: true },
        })));
    if (!complete && !countsMoved && !p.deletedAt && !named) {
      try {
        const r = (await w.product.deleteMany({
          where: untouchedWhere(
            storeId,
            p.id,
            stampAt,
            since,
            keysOf(c).map(k => StorageService.getPublicUrl(k)),
            st !== null
          ),
        })) as { count?: number };
        removed = (r?.count ?? 0) > 0;
      } catch (err) {
        logger.error({ err, jobId: c.jobId }, '[shopify-import] could not remove a draft; kept');
      }
    }
    if (!removed) {
      await w.shopifyImportItem.updateMany({
        where: { id: c.id, storeId },
        data: {
          status: 'created',
          reasonCode: null,
          flags: complete
            ? ['INCOMPLETE_IMPORT', 'STOCK_UNKNOWN']
            : ['KEPT_CHANGED', 'INCOMPLETE_IMPORT', 'STOCK_UNKNOWN'],
        },
      });
      return 'kept';
    }
  }
  // The claim is closed FIRST, then the files go: running out of calls while removing files leaves a closed claim and a leaked
  // file (left for the weekly storage sweep, which only reports unless R2_ORPHAN_SWEEP_APPLY is on), never a pending claim that
  // blocks the next import.
  await w.shopifyImportItem.deleteMany({
    where: { storeId, jobId: c.jobId, kind: 'image', sourceHandle: c.sourceId },
  });
  await w.shopifyImportItem.updateMany({
    where: { id: c.id, storeId },
    data: { status: 'failed', reasonCode: reason, entityId: null, r2Keys: [] },
  });
  if (spent) spent.reqs += REQS_PER_FILE_REMOVAL * keysOf(c).length;
  await removeKeys(storeId, keysOf(c));
  return 'removed';
}

/** A finished, failed or cancelled job leaves no pending claim behind. */
async function settleJobClaims(storeId: string, jobId: string) {
  try {
    const rows = (await (
      await storeDb(storeId)
    ).shopifyImportItem.findMany({
      where: { storeId, jobId, kind: 'product', status: 'pending' },
      select: CLAIM_SELECT,
      take: 100,
    })) as ClaimRow[];
    for (const c of rows) await settleClaim(storeId, c);
    // collections and pages: a half-made one is kept when it exists (it may carry the merchant's edits), forgotten when it does not
    await settleExtraClaims(storeId, jobId);
  } catch (err) {
    logger.error({ err, jobId }, '[shopify-import] could not settle claims');
  }
}

/** Earlier jobs of the same source: a created product that still exists, or a dead claim to settle (then it counts if kept). */
async function alreadyImported(
  storeId: string,
  shopId: string,
  sourceId: string,
  jobId: string,
  spent?: { reqs: number }
) {
  const db = await storeDb(storeId);
  const prior = (await db.shopifyImportItem.findMany({
    where: { storeId, sourceShopId: shopId, kind: 'product', sourceId },
    select: CLAIM_SELECT,
  })) as ClaimRow[];
  for (const p of prior) {
    if (p.jobId === jobId) continue;
    if (p.status === 'pending') {
      if ((await settleClaim(storeId, p, undefined, spent)) === 'kept') return true;
      continue;
    }
    if (p.status !== 'created' || !p.entityId) continue;
    const still = await db.product.findFirst({
      where: { id: p.entityId, storeId, deletedAt: null },
      select: { id: true },
    });
    if (still) return true;
  }
  return false;
}

interface ProductOutcome {
  /** true once this product got a claim (a new attempt: only these count towards the per-import cap) */
  attempted?: boolean;
  /** set when the whole run must end here: PLAN_LIMIT, STORAGE_FULL or BYTE_BUDGET */
  stop?: string;
  bytes: number;
  reqs: number;
  /** image copies that failed in this product (counted per job: a failing source is left alone after a few dozen) */
  imageFails: number;
}

/** One normalised barcode, or null (invalid, already used in the store, or repeated inside this product). */
async function usableBarcode(
  storeId: string,
  raw: string | null,
  seen: Set<string>
): Promise<string | null> {
  if (!raw) return null;
  try {
    const code = parseBarcodeOrThrow(raw);
    if (seen.has(code)) return null;
    await assertBarcodeAvailable(storeId, code);
    seen.add(code);
    return code;
  } catch {
    return null;
  }
}

/** Tag ids for the product's tags: found by name or created (the importer is the writer of those rows). */
async function tagIdsFor(storeId: string, names: string[]): Promise<string[]> {
  const w = await storeWriter(storeId);
  const ids: string[] = [];
  for (const name of names) {
    const hit = await (
      await storeDb(storeId)
    ).tag.findFirst({ where: { storeId, name }, select: { id: true } });
    if (hit) {
      ids.push(hit.id);
      continue;
    }
    const id = randomUUID();
    try {
      await w.tag.create({ data: { id, storeId, name } });
      ids.push(id);
    } catch (err) {
      if (!isUnique(err)) throw err;
      const again = await (
        await storeDb(storeId)
      ).tag.findFirst({ where: { storeId, name }, select: { id: true } });
      if (again) ids.push(again.id);
    }
  }
  return ids;
}

async function importOneProduct(
  storeId: string,
  job: JobRow,
  raw: Parameters<typeof mapProduct>[0],
  budget: { bytesLeft: number; imageFailsLeft: number; allowNew: boolean }
): Promise<ProductOutcome> {
  // everything a product costs besides its images (measured, with margin) is counted up front, so every exit reports it
  const out: ProductOutcome = { bytes: 0, reqs: REQS_PER_PRODUCT, imageFails: 0 };
  const base: ItemBase = { sourceId: raw.id, title: raw.title, handle: raw.handle };
  const db = await storeDb(storeId);

  const own = (await db.shopifyImportItem.findFirst({
    where: { storeId, jobId: job.id, kind: 'product', sourceId: raw.id },
    select: CLAIM_SELECT,
  })) as ClaimRow | null;
  // Replay safety: a finished row means the step ran before. A `pending` row is a step that died between its claim and its
  // end (the job runs one step at a time per store): settle it (remove what is untouched, keep what changed) and go on.
  if (own && own.status !== 'pending') return out;
  if (own) {
    if ((await settleClaim(storeId, own, undefined, out)) === 'kept')
      return { ...out, attempted: true }; // changed since: the merchant's, kept and reported
    await updateClaim(storeId, job.id, raw.id, { status: 'pending', reasonCode: null, flags: [] });
  } else if (await alreadyImported(storeId, job.sourceShopId, raw.id, job.id, out)) {
    await writeItem(storeId, job, { ...base, status: 'skipped', reasonCode: 'ALREADY_IMPORTED' });
    return out;
  }

  // The per-import cap counts every NEW source product this job looks at, whatever becomes of it (created, failed or skipped by the
  // mapper): a feed of unusable products cannot make the run write rows forever. Only products already imported (skipped above)
  // are free. Past the cap the run ends here.
  if (!budget.allowNew && !own) return { ...out, stop: 'PRODUCT_CAP' };
  out.attempted = true;

  const src = await db.shopifyImportJob.findFirst({
    where: { id: job.id, storeId },
    select: { sourceCurrency: true },
  });
  const mapped = mapProduct(raw, { currency: src?.sourceCurrency ?? null });
  if (!mapped.ok) {
    if (own)
      await updateClaim(storeId, job.id, raw.id, {
        status: 'skipped',
        reasonCode: mapped.reason,
        entityId: null,
      });
    else await writeItem(storeId, job, { ...base, status: 'skipped', reasonCode: mapped.reason });
    return out;
  }
  const p = mapped.product;
  const flags = new Set<string>(p.flags);

  // The plan, and the job's byte budget, are checked BEFORE any image is copied: the run stops at the first product that does
  // not fit, and nothing is downloaded for it.
  if (budget.bytesLeft <= 0) return { ...out, stop: 'BYTE_BUDGET' };
  try {
    await assertWithinLimit(storeId, 'maxProducts');
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'PLAN_LIMIT_REACHED' || code === 'PLAN_LIMIT') {
      if (own)
        await updateClaim(storeId, job.id, raw.id, {
          status: 'failed',
          reasonCode: 'PLAN_LIMIT',
          entityId: null,
        });
      else await writeItem(storeId, job, { ...base, status: 'failed', reasonCode: 'PLAN_LIMIT' });
      return { ...out, stop: 'PLAN_LIMIT' };
    }
    throw err;
  }

  // The claim: ONE row, written before anything else exists, naming the id the product will have.
  const productId = own?.entityId ?? randomUUID();
  if (!own) {
    try {
      await (
        await storeWriter(storeId)
      ).shopifyImportItem.create({
        data: itemData(storeId, job, base, {
          kind: 'product',
          status: 'pending',
          reasonCode: null,
          entityId: productId,
          flags: [],
          r2Keys: [],
        }),
      });
    } catch (err) {
      if (isUnique(err)) return { ...out, attempted: false }; // another delivery of this step claimed it first (it counts it)
      throw err;
    }
  } else {
    await updateClaim(storeId, job.id, raw.id, { r2Keys: [], entityId: productId });
  }

  // Images are copied BEFORE the product exists; each key is written to the claim AS IT IS COPIED, so a crash cannot orphan it.
  const copied = new Map<string, { url: string; key: string }>();
  const keys: string[] = [];
  const queue = [
    ...p.images.map(i => i.src),
    ...p.variants.map(v => v.imageSrc).filter((s): s is string => !!s),
  ];
  const unique = [...new Set(queue)];
  if (unique.length > MAX_IMAGES_PER_PRODUCT) flags.add('IMAGES_TRUNCATED');
  const toCopy = unique.slice(0, MAX_IMAGES_PER_PRODUCT);
  const failedImages: Array<{ n: number; code: string }> = [];
  let quotaFull = false;
  let bytesLeft = budget.bytesLeft;
  let failsLeft = budget.imageFailsLeft;
  for (let i = 0; i < toCopy.length; i += IMAGE_CONCURRENCY) {
    const group = toCopy.slice(i, i + IMAGE_CONCURRENCY);
    if (quotaFull || bytesLeft <= 0 || failsLeft <= 0) {
      group.forEach((_s, j) =>
        failedImages.push({
          n: i + j + 1,
          code: quotaFull
            ? 'IMAGE_QUOTA'
            : failsLeft <= 0
              ? 'IMAGE_SOURCE_FAILING'
              : 'IMAGE_BUDGET',
        })
      );
      continue;
    }
    await Promise.all(
      group.map(async (imgSrc, j) => {
        // RESERVE the per-image maximum before the fetch starts (the three of a group run at once), then return what was not
        // read: the budget is charged for every byte pulled over the network, whatever the outcome.
        const reserved = Math.min(IMAGE_UPLOAD_MAX_BYTES, bytesLeft);
        if (reserved <= 0) {
          failedImages.push({ n: i + j + 1, code: 'IMAGE_BUDGET' });
          return;
        }
        bytesLeft -= reserved;
        out.reqs += REQS_PER_IMAGE;
        let read = 0;
        try {
          const c = await copyImageToStore(storeId, imgSrc, { maxBytes: reserved });
          read = c.bytes;
          copied.set(imgSrc, { url: c.url, key: c.key });
          keys.push(c.key);
          await updateClaim(storeId, job.id, raw.id, { r2Keys: [...keys] });
        } catch (err) {
          const code = err instanceof ImageCopyError ? err.code : 'IMAGE_FETCH_FAILED';
          if (err instanceof ImageCopyError) read = err.bytesRead;
          if (code === 'IMAGE_QUOTA') quotaFull = true;
          if (!(err instanceof ImageCopyError)) logger.warn({ err }, '[shopify-import] image copy');
          failedImages.push({ n: i + j + 1, code });
          failsLeft -= 1;
          out.imageFails += 1;
        } finally {
          out.bytes += read;
          bytesLeft += reserved - read;
        }
      })
    );
  }
  const images = p.images.flatMap(i => {
    const c = copied.get(i.src);
    return c ? [{ url: c.url, alt: i.alt ?? undefined }] : [];
  });
  if (failedImages.length > 0) flags.add('IMAGE_FAILED');
  if (images.length === 0) flags.add('NO_IMAGES');
  const stop = quotaFull ? 'STORAGE_FULL' : bytesLeft <= 0 ? 'BYTE_BUDGET' : undefined;

  /**
   * This step failed: it goes through the SAME settle as a crash, so one rule decides. The draft is removed only when it is
   * untouched and short of the variants write; otherwise it is kept and marked for the merchant. Returns true when the product is
   * gone (the claim is then failed with `reason`), false when it is kept (the claim is `created`, never a second product).
   */
  const giveUp = async (reason: string): Promise<boolean> => {
    const row = (await (
      await storeDb(storeId)
    ).shopifyImportItem.findFirst({
      where: { storeId, jobId: job.id, kind: 'product', sourceId: raw.id },
      select: CLAIM_SELECT,
    })) as ClaimRow | null;
    return !row || (await settleClaim(storeId, row, reason, out)) === 'removed';
  };

  // A product's own SKU is unique per store (live products): a clash drops the SKU (the product is kept) and says so.
  const sku = p.sku && !(await skuTaken(storeId, p.sku)) ? p.sku : null;
  if (p.sku && !sku) flags.add('SKU_CONFLICT_DROPPED');
  // Each barcode checked and each tag looked up or created costs calls of its own: counted here, not left to the flat estimate.
  out.reqs +=
    REQS_PER_BARCODE * [p.barcode, ...p.variants.map(v => v.barcode)].filter(Boolean).length +
    REQS_PER_TAG * p.tags.length;
  // Barcodes: valid and unused in the store, or dropped with a flag (never a failed product).
  const seenBarcodes = new Set<string>();
  const productBarcode = await usableBarcode(storeId, p.barcode, seenBarcodes);
  if (p.barcode && !productBarcode) flags.add('BARCODE_DROPPED');
  const variantBarcodes = new Map<string, string | null>();
  for (const v of p.variants) {
    const code = await usableBarcode(storeId, v.barcode, seenBarcodes);
    variantBarcodes.set(v.sourceId, code);
    if (v.barcode && !code) flags.add('BARCODE_DROPPED');
  }

  // Tags are looked up (or created) BEFORE the draft exists: the gap between the create and the variants write stays as short as it can.
  const tagIds = p.tags.length ? await tagIdsFor(storeId, p.tags) : null;

  let made: { slug?: string; updatedAt?: Date } = {};
  try {
    made = (await ProductService.create(storeId, {
      id: productId,
      name: p.name,
      nameAr: p.nameAr,
      // the source handle is the slug (Arabic letters kept); a clash gets a numeric suffix from the create path
      slug: p.slug,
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
    } as never)) as { slug?: string; updatedAt?: Date };
  } catch (err) {
    // The insert may have committed with the reply lost: the settle rule decides about the draft (removed only if untouched).
    const e = err as { code?: string };
    const reason =
      e.code === 'PLAN_LIMIT_REACHED' || e.code === 'PLAN_LIMIT'
        ? 'PLAN_LIMIT'
        : e.code === 'P2002'
          ? 'SKU_CONFLICT'
          : 'CREATE_FAILED';
    if (reason === 'CREATE_FAILED')
      logger.error({ err, sourceId: raw.id }, '[shopify-import] create failed');
    if (!(await giveUp(reason))) return { ...out, ...(stop ? { stop } : {}) };
    return { ...out, ...(reason === 'PLAN_LIMIT' ? { stop: 'PLAN_LIMIT' } : stop ? { stop } : {}) };
  }
  const stampedAt = await stampClaim(storeId, job.id, raw.id, productId);

  // Variants, weight, barcode and tags: one atomic section on the product's own Durable Object (replace semantics on the
  // product just created; the writer the catalogue import uses). A failure goes through the same settle as a crash (removed only if untouched).
  const rows = p.variants.length ? variantRows(p, sku, copied, variantBarcodes) : null;
  try {
    const money = await storeMoney(storeId);
    if (!money) throw new Error('NO_DO_BACKEND');
    await money.importBatch({
      rows: [
        {
          rowIndex: 0,
          existingId: productId,
          existingSlug: null,
          slug: '',
          fields: {
            status: 'draft',
            ...(p.weightKg !== null ? { weight: p.weightKg } : {}),
            ...(productBarcode ? { barcode: productBarcode } : {}),
          },
          imported: {},
          categoryIds: null,
          tagIds,
          imageUrls: null,
          variants: rows,
          // the merchant can already edit the draft: refused when anything changed since the stamp (kept, marked incomplete)
          ...(stampedAt !== null ? { onlyIfUntouchedAt: stampedAt } : {}),
        },
      ],
      aiFields: [],
    });
  } catch (err) {
    logger.error({ err, sourceId: raw.id }, '[shopify-import] variants failed');
    await giveUp('VARIANTS_FAILED');
    return { ...out, ...(stop ? { stop } : {}) };
  }
  // The variants are written: the draft is complete from here on and no clean-up deletes it any more.
  await updateClaim(storeId, job.id, raw.id, { reasonCode: VARIANTS_WRITTEN });

  // Per-image report: one row per image that could not be copied (never the source URL). The product stays a draft.
  for (const f of failedImages)
    await writeItem(storeId, job, {
      sourceId: `${raw.id}:${f.n}`,
      title: raw.title,
      handle: `${raw.id}`,
      kind: 'image',
      status: 'failed',
      reasonCode: f.code,
    });

  // The product is final now (a draft removed above never gets a redirect): the old Shopify URL /products/<handle> reaches it
  // even when its slug had to change (one hop).
  if (made.slug) await recordHandleRedirect(storeId, 'PRODUCT', raw.handle, made.slug);
  await updateClaim(storeId, job.id, raw.id, {
    status: 'created',
    reasonCode: null,
    entityId: productId,
    r2Keys: keys,
    flags: [...flags],
  });
  return { ...out, ...(stop ? { stop } : {}) };
}

function variantRows(
  p: MappedProduct,
  productSku: string | null,
  copied: Map<string, { url: string; key: string }>,
  barcodes: Map<string, string | null>
): VariantImportRow[] {
  return p.variants.map(v => {
    const o = v.optionValues;
    const n = p.options;
    return {
      parentSku: productSku ?? '',
      sku: v.sku ?? undefined,
      barcode: barcodes.get(v.sourceId) ?? undefined,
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
