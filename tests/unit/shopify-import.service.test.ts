/**
 * Shopify cloner service on a store's Durable Object (in-memory stand-in): drafts only, integer piasters, images copied (never
 * hotlinked), a re-run creates nothing twice, a replayed step creates nothing twice, tenant scope from the route, and a failing
 * variants batch is compensated. The fake source is a made-up store with the SHAPE measured on public storefronts
 * (docs/ebda/research/shopify-public-endpoints.md); no real catalogue data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeStoreDo, postgresGuard } from './helpers/fake-store-do';

const STORE_A = '09b5dbd1-1774-49b5-b781-e06d0ee7b0fe';
const STORE_B = '5c1d0c43-4a39-4c47-9d0b-7b0d4d6a3a11';

const h = vi.hoisted(() => ({
  doBox: { current: undefined as unknown as import('./helpers/fake-store-do').FakeStoreDo },
  money: { importBatch: vi.fn(async () => ({ variantsCreated: 3, products: [], renames: [] })) },
  productCreate: vi.fn(),
  copyImage: vi.fn(),
  storageDelete: vi.fn(async () => undefined),
  assertWithinLimit: vi.fn(async () => undefined),
  sent: [] as unknown[],
  sendFails: { on: false },
}));

vi.mock('@ebda/database', async () => {
  const { postgresGuard: guard } = await import('./helpers/fake-store-do');
  return (await import('./helpers/database-mock')).databaseMock({
    prisma: guard({}),
    defaultStoreIds: [],
    extra: {
      currentStoreId: () => undefined,
      hasTenantContext: () => false,
      withMoneyTx: async () => {
        throw new Error('Postgres touched: withMoneyTx');
      },
    },
  });
});
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => h.doBox.current.db,
  storeWriter: async () => h.doBox.current.writer,
  storeMoney: async () => h.money,
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: {
    send: vi.fn(async (e: unknown) => {
      if (h.sendFails.on) throw new Error('queue down');
      h.sent.push(e);
    }),
    createFunction: (options: unknown, handler: unknown) => ({ options, handler }),
  },
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/public-cache', () => ({
  invalidateStoreProductCaches: vi.fn(async () => undefined),
}));
vi.mock('@api/lib/after-tenant-commit', () => ({
  deferAfterTenantCommit: async (_k: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/services/product.service', () => ({ ProductService: { create: h.productCreate } }));
vi.mock('@api/services/bulk.service', () => ({
  createVariantsForProductTx: vi.fn(async () => {
    throw new Error('Postgres touched: createVariantsForProductTx');
  }),
}));
vi.mock('@api/services/storage.service', () => ({
  StorageService: {
    delete: h.storageDelete,
    getPublicUrl: (k: string) => `https://media.test/${k}`,
  },
}));
vi.mock('@api/lib/shopify/image-copy', () => ({
  copyImageToStore: h.copyImage,
  ImageCopyError: class ImageCopyError extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  },
}));
vi.mock('@api/services/plan-limit.service', () => ({
  assertWithinLimit: h.assertWithinLimit,
  countUsage: async () => 10,
}));
vi.mock('@api/lib/jobs/store-db', () => ({ storeActiveForJob: async () => true }));
vi.mock('@api/services/r2-cleanup.service', () => ({
  // the files of a removed draft: the settle removes each key through here (the real one checks the store's own references first)
  deleteR2ObjectIfOrphan: vi.fn(async (url: string) => h.storageDelete(url)),
}));
vi.mock('@api/services/barcode.service', () => ({
  parseBarcodeOrThrow: (b: string) => b,
  assertBarcodeAvailable: async () => undefined,
}));
vi.mock('@api/services/plan-entitlements', () => ({
  getEntitlements: async () => ({ limits: { maxProducts: 50 } }),
}));

import { setHostResolver } from '@api/lib/safe-fetch';
import {
  cancelJob,
  getJob,
  listItems,
  previewImport,
  runImportChunk,
  startImport,
  sweepStaleJobs,
} from '@api/services/shopify-import.service';

const doDb = () => h.doBox.current;

// ---- a made-up source store ---------------------------------------------------------------------------------------------
const img = (n: number, product: number) => ({
  id: product * 100 + n,
  src: `https://cdn.example.com/p${product}-${n}.png`,
  position: n,
  variant_ids: [],
});
function product(id: number, over: Record<string, unknown> = {}) {
  return {
    id,
    title: `Item ${id}`,
    handle: `item-${id}`,
    body_html: `<p>About item ${id}</p>`,
    product_type: 'Tops',
    tags: ['a'],
    options: [{ name: 'Size', position: 1, values: ['S', 'M', 'L'] }],
    variants: ['S', 'M', 'L'].map((s, i) => ({
      id: id * 10 + i,
      option1: s,
      sku: '',
      price: '500.00',
      compare_at_price: null,
      grams: 0,
      available: true,
    })),
    images: [img(1, id), img(2, id)],
    ...over,
  };
}
const flat = (id: number, over: Record<string, unknown> = {}) =>
  product(id, {
    options: [{ name: 'Title', position: 1, values: ['Default Title'] }],
    variants: [
      {
        id: id * 10,
        option1: 'Default Title',
        sku: `SKU-${id}`,
        price: '1800.00',
        compare_at_price: '2000.00',
        available: true,
      },
    ],
    ...over,
  });

let source: { meta: object; products: object[]; fail?: number };
let calls: string[];
function installSource(s: typeof source) {
  source = s;
  calls = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = String(input);
    calls.push(url);
    if (source.fail)
      return new Response('{}', {
        status: source.fail,
        headers: { 'content-type': 'application/json' },
      });
    const ok = (b: unknown) =>
      new Response(JSON.stringify(b), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    if (url.endsWith('/meta.json')) return ok(source.meta);
    const m = /products\.json\?limit=250&page=(\d+)/.exec(url);
    if (m) return ok({ products: Number(m[1]) === 1 ? source.products : [] });
    return new Response('nf', { statusCode: 404, headers: { 'content-type': 'text/html' } });
  });
}
const META = { id: 424242, name: 'Made Up Shop', currency: 'EGP', published_products_count: 7 };
const SEVEN = () => [
  flat(1),
  flat(2),
  product(3),
  product(4),
  product(5),
  product(6),
  product(7, { title: 'Hoodie & Jogger Set', handle: encodeURIComponent('منتج-جديد') }),
];

beforeEach(() => {
  vi.clearAllMocks();
  h.sent.length = 0;
  h.sendFails.on = false;
  h.doBox.current = new FakeStoreDo();
  // column defaults the real schema applies on insert
  h.doBox.current.defaults.shopifyImportJob = () => ({
    createdAt: new Date(),
    updatedAt: new Date(),
    currencyAcknowledged: false,
  });
  h.doBox.current.defaults.shopifyImportItem = () => ({ createdAt: new Date() });
  setHostResolver(async () => [{ address: '93.184.216.34' }]);
  h.productCreate.mockImplementation(
    async (
      storeId: string,
      data: { id?: string; sku?: string | null; slug?: string; name: string }
    ) => {
      const id = data.id ?? `prod-${doDb().rows('product').length + 1}`;
      doDb().seed('product', {
        id,
        storeId,
        status: 'draft',
        sku: data.sku ?? null,
        deletedAt: null,
        name: data.name,
        // what the real insert leaves on the row: no stock, and the clock the clean-up compares against
        inventory: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      return { id };
    }
  );
  h.copyImage.mockImplementation(async (storeId: string, src: string) => ({
    url: `https://r2.example.com/stores/${storeId}/products/${src.split('/').pop()}`,
    key: `stores/${storeId}/products/${src.split('/').pop()}`,
    bytes: 10,
    sha256: 'x',
  }));
  installSource({ meta: META, products: SEVEN() });
});

async function runAll(storeId: string, jobId: string, max = 50) {
  for (let i = 0; i < max; i++) {
    const r = await runImportChunk(storeId, jobId);
    if (r.done) return i + 1;
  }
  throw new Error('did not finish');
}
async function start(storeId = STORE_A, url = 'https://shop.example') {
  const { jobId } = await startImport(storeId, 'user-1', { url, ownershipConfirmed: true });
  return jobId;
}

describe('start', () => {
  it('stores the confirmation, who gave it, the source identity and currency read from the source; enqueues once', async () => {
    const jobId = await start();
    expect(doDb().rows('shopifyImportJob')[0]).toMatchObject({
      id: jobId,
      storeId: STORE_A,
      status: 'queued',
      createdBy: 'user-1',
      ownershipConfirmedBy: 'user-1',
      sourceShopId: '424242',
      sourceCurrency: 'EGP',
      sourceHost: 'shop.example',
    });
    expect(doDb().rows('shopifyImportJob')[0].ownershipConfirmedAt).toBeInstanceOf(Date);
    expect(h.sent).toEqual([{ name: 'shopify-import/started', data: { jobId, storeId: STORE_A } }]);
  });

  it('refuses Ebda hosts and non-https URLs before any request; one active job at a time; 3 per day', async () => {
    await expect(start(STORE_A, 'https://api.ebda.app')).rejects.toMatchObject({
      code: 'SHOPIFY_SELF_HOST',
    });
    await expect(start(STORE_A, 'http://shop.example')).rejects.toMatchObject({
      code: 'SHOPIFY_INVALID_URL',
    });
    expect(calls).toHaveLength(0);
    await start();
    await expect(start()).rejects.toMatchObject({ code: 'SHOPIFY_IMPORT_BUSY' });
    for (const j of doDb().rows('shopifyImportJob')) j.status = 'done';
    await start();
    for (const j of doDb().rows('shopifyImportJob')) j.status = 'done';
    await start();
    for (const j of doDb().rows('shopifyImportJob')) j.status = 'done';
    await expect(start()).rejects.toMatchObject({ code: 'SHOPIFY_IMPORT_DAILY_LIMIT' });
  });

  it('a plan with no room for one more product refuses to start', async () => {
    h.assertWithinLimit.mockRejectedValueOnce(
      Object.assign(new Error('limit'), { code: 'PLAN_LIMIT_REACHED' })
    );
    await expect(start()).rejects.toMatchObject({ code: 'PLAN_LIMIT_REACHED' });
    expect(doDb().rows('shopifyImportJob')).toHaveLength(0);
  });

  it('an enqueue failure marks the job failed: never an orphan queued row', async () => {
    h.sendFails.on = true;
    const jobId = await start();
    expect(
      doDb()
        .rows('shopifyImportJob')
        .find(j => j.id === jobId)
    ).toMatchObject({ status: 'failed', errorCode: 'ENQUEUE_FAILED' });
  });

  it('a source that is not a Shopify store is refused with a typed code', async () => {
    installSource({ meta: { nope: 1 }, products: [] });
    await expect(start()).rejects.toMatchObject({ code: 'SHOPIFY_NOT_SHOPIFY' });
  });
});

describe('preview', () => {
  it('reports the identity, currency flag, samples and the plan cap, and writes nothing', async () => {
    const p = await previewImport(STORE_A, 'shop.example');
    expect(p).toMatchObject({
      shopId: '424242',
      currency: 'EGP',
      currencyBlocksPublish: false,
      productCount: 7,
      planLimit: { maxProducts: 50, used: 10, overCap: false },
    });
    expect(p.samples).toHaveLength(6);
    expect(doDb().writes).toEqual([]);
  });
  it('a non-EGP or unknown currency blocks publishing', async () => {
    installSource({ meta: { ...META, currency: 'USD' }, products: SEVEN() });
    expect((await previewImport(STORE_A, 'shop.example')).currencyBlocksPublish).toBe(true);
    installSource({ meta: { id: 1, name: 'x' }, products: SEVEN() });
    expect((await previewImport(STORE_A, 'shop.example')).currencyBlocksPublish).toBe(true);
  });
});

describe('the run', () => {
  it('imports 7 products as DRAFTS in integer piasters, images copied, variants through the DO batch, and reports stock as the next step', async () => {
    const jobId = await start();
    await runAll(STORE_A, jobId);

    expect(h.productCreate).toHaveBeenCalledTimes(7);
    const created = h.productCreate.mock.calls.map(c => c[1] as Record<string, unknown>);
    expect(created.every(c => c.status === 'draft' && c.inventory === 0)).toBe(true);
    expect(created[0]).toMatchObject({
      name: 'Item 1',
      price: 180000,
      compareAtPrice: 200000,
      sku: 'SKU-1',
      description: 'About item 1',
    });
    expect(created[2]).toMatchObject({ price: 50000, compareAtPrice: null });
    // images are OUR urls, never the source's
    const urls = created.flatMap(c => (c.images as Array<{ url: string }>).map(i => i.url));
    expect(urls.length).toBe(14);
    expect(
      urls.every(u => {
        const parsed = new URL(u);
        return parsed.hostname === 'r2.example.com' && parsed.pathname.startsWith('/stores/');
      })
    ).toBe(true);

    // every product goes through the batch (weight, barcode, tags); the 5 sized ones carry 3 variants, the 2 flat ones none
    expect(h.money.importBatch).toHaveBeenCalledTimes(7);
    const batch = (h.money.importBatch.mock.calls[2] as unknown[])[0] as {
      rows: Array<{ existingId: string; variants: Array<Record<string, unknown>> }>;
    };
    expect(batch.rows[0].variants).toHaveLength(3);
    expect(batch.rows[0].variants[0]).toMatchObject({
      price: 50000,
      inventory: 0,
      option1Name: 'Size',
      option1Value: 'S',
    });

    const job = await getJob(STORE_A, jobId);
    expect(job).toMatchObject({
      status: 'review',
      needsStock: 7,
      itemCounts: { created: 7 },
      counts: { created: 7, skipped: 0, failed: 0 },
    });
    const items = doDb().rows('shopifyImportItem');
    expect(
      items.every(
        i => i.storeId === STORE_A && i.status === 'created' && i.flags.includes('STOCK_UNKNOWN')
      )
    ).toBe(true);
    // the Arabic handle is kept on the slug path and recorded by handle
    expect(items.find(i => i.sourceId === '7')?.sourceHandle).toBe(encodeURIComponent('منتج-جديد'));
  });

  it('a non-EGP source keeps the typed amounts and flags every product', async () => {
    installSource({ meta: { ...META, currency: 'USD' }, products: SEVEN() });
    const jobId = await start();
    await runAll(STORE_A, jobId);
    expect(h.productCreate.mock.calls[2][1]).toMatchObject({ price: 50000 });
    expect(
      doDb()
        .rows('shopifyImportItem')
        .every(i => i.flags.includes('PRICE_CURRENCY_MISMATCH'))
    ).toBe(true);
    expect(await getJob(STORE_A, jobId)).toMatchObject({
      sourceCurrency: 'USD',
      currencyAcknowledged: false,
    });
  });

  it('a re-run from the same shop creates nothing twice (by source shop id, even from another host)', async () => {
    const first = await start();
    await runAll(STORE_A, first);
    for (const j of doDb().rows('shopifyImportJob')) j.status = 'done';
    h.productCreate.mockClear();
    const second = await start(STORE_A, 'https://other-host.example');
    await runAll(STORE_A, second);
    expect(h.productCreate).not.toHaveBeenCalled();
    const rows = doDb()
      .rows('shopifyImportItem')
      .filter(i => i.jobId === second);
    expect(rows).toHaveLength(7);
    expect(rows.every(i => i.status === 'skipped' && i.reasonCode === 'ALREADY_IMPORTED')).toBe(
      true
    );
  });

  it('a product deleted since the last run is imported again', async () => {
    const first = await start();
    await runAll(STORE_A, first);
    for (const j of doDb().rows('shopifyImportJob')) j.status = 'done';
    for (const p of doDb().rows('product')) p.deletedAt = new Date();
    h.productCreate.mockClear();
    await runAll(STORE_A, await start());
    expect(h.productCreate).toHaveBeenCalledTimes(7);
  });

  it('a replayed step (cursor lost after the writes) creates nothing twice', async () => {
    const jobId = await start();
    await runImportChunk(STORE_A, jobId); // first 3 (one step = CHUNK_PRODUCTS)
    expect(h.productCreate).toHaveBeenCalledTimes(3);
    const job = doDb().rows('shopifyImportJob')[0];
    job.cursor = { page: 1, offset: 0, fails: 0, pauses: 0 }; // the step is delivered again from the start
    await runAll(STORE_A, jobId);
    expect(h.productCreate).toHaveBeenCalledTimes(7); // only products 4 to 7 were new
    expect(
      doDb()
        .rows('shopifyImportItem')
        .filter(i => i.status === 'created')
    ).toHaveLength(7);
  });

  it('skips with a reason per item and keeps going: ambiguous price, no variants, an invalid entry', async () => {
    installSource({
      meta: META,
      products: [
        flat(1, { variants: [{ id: 10, option1: 'Default Title', price: '12.500' }] }),
        flat(2),
        { id: 3, title: 'broken', handle: 'broken', variants: [] },
      ],
    });
    const jobId = await start();
    await runAll(STORE_A, jobId);
    const by = Object.fromEntries(
      doDb()
        .rows('shopifyImportItem')
        .map(i => [i.sourceId, `${i.status}:${i.reasonCode}`])
    );
    expect(by).toEqual({
      '1': 'skipped:PRICE_AMBIGUOUS_DECIMALS',
      '2': 'created:null',
      '3': 'skipped:SOURCE_INVALID',
    });
    expect(h.productCreate).toHaveBeenCalledTimes(1);
  });

  it('an image that cannot be copied is flagged and skipped; the product is still created', async () => {
    h.copyImage.mockImplementation(async (storeId: string, src: string) => {
      if (src.endsWith('-2.png')) {
        const { ImageCopyError } = await import('@api/lib/shopify/image-copy');
        throw new ImageCopyError('IMAGE_NOT_AN_IMAGE');
      }
      return {
        url: `https://r2.example.com/${src.split('/').pop()}`,
        key: `k/${src.split('/').pop()}`,
        bytes: 1,
        sha256: 'x',
      };
    });
    installSource({ meta: META, products: [product(3)] });
    await runAll(STORE_A, await start());
    expect((h.productCreate.mock.calls[0][1] as { images: unknown[] }).images).toHaveLength(1);
    const rows = doDb().rows('shopifyImportItem');
    expect(rows.find(i => i.kind === 'product')?.flags).toContain('IMAGE_FAILED');
    // one report row per failed image, with the code and no source URL
    const imageRow = rows.find(i => i.kind === 'image');
    expect(imageRow).toMatchObject({ status: 'failed', reasonCode: 'IMAGE_NOT_AN_IMAGE' });
    expect(JSON.stringify(imageRow)).not.toContain('cdn.example.com');
  });

  it('a full storage quota stops the run with STORAGE_FULL after the product (no more downloads)', async () => {
    const { ImageCopyError } = await import('@api/lib/shopify/image-copy');
    h.copyImage.mockImplementation(async () => {
      throw new ImageCopyError('IMAGE_QUOTA');
    });
    installSource({ meta: META, products: [product(3), product(4)] });
    const jobId = await start();
    await runAll(STORE_A, jobId);
    expect(h.productCreate).toHaveBeenCalledTimes(1); // the first product is kept as a draft, the run ends
    expect(
      doDb()
        .rows('shopifyImportJob')
        .find(j => j.id === jobId)
    ).toMatchObject({
      status: 'review',
      errorCode: 'STORAGE_FULL',
    });
    expect(h.copyImage).toHaveBeenCalledTimes(2); // the first product's two images; the second product is never reached
  });

  it('a plan limit hit while creating fails that product with PLAN_LIMIT and removes its copied images', async () => {
    h.productCreate.mockRejectedValueOnce(
      Object.assign(new Error('limit'), { code: 'PLAN_LIMIT_REACHED' })
    );
    installSource({ meta: META, products: [product(3)] });
    await runAll(STORE_A, await start());
    expect(doDb().rows('shopifyImportItem')[0]).toMatchObject({
      status: 'failed',
      reasonCode: 'PLAN_LIMIT',
    });
    expect(h.storageDelete).toHaveBeenCalledTimes(2);
  });

  it('a failing variants batch removes the draft and its images and fails the item (compensation)', async () => {
    h.money.importBatch.mockRejectedValueOnce(new Error('boom'));
    installSource({ meta: META, products: [product(3)] });
    await runAll(STORE_A, await start());
    expect(doDb().rows('product')).toHaveLength(0);
    expect(h.storageDelete).toHaveBeenCalledTimes(2);
    expect(doDb().rows('shopifyImportItem')[0]).toMatchObject({
      status: 'failed',
      reasonCode: 'VARIANTS_FAILED',
    });
  });

  it('a SKU already used by a live product is dropped (flagged), the product is kept', async () => {
    doDb().seed('product', {
      id: 'existing',
      storeId: STORE_A,
      sku: 'SKU-1',
      status: 'active',
      deletedAt: null,
    });
    installSource({ meta: META, products: [flat(1)] });
    await runAll(STORE_A, await start());
    expect(h.productCreate.mock.calls[0][1]).toMatchObject({ sku: null });
    expect(doDb().rows('shopifyImportItem')[0].flags).toContain('SKU_CONFLICT_DROPPED');
  });

  it('a first page the source refuses fails the job with a typed code; a rate limit pauses instead of looping', async () => {
    installSource({ meta: META, products: SEVEN() });
    const jobId = await start();
    source.fail = 403;
    expect(await runImportChunk(STORE_A, jobId)).toEqual({ done: true });
    expect(doDb().rows('shopifyImportJob')[0]).toMatchObject({
      status: 'failed',
      errorCode: 'SOURCE_BLOCKED',
    });

    for (const j of doDb().rows('shopifyImportJob')) j.status = 'done';
    source.fail = undefined;
    const second = await start();
    source.fail = 429;
    const r = await runImportChunk(STORE_A, second);
    expect(r).toMatchObject({ done: false, pauseSec: 30 });
  });

  it('a cancelled job stops before the next product', async () => {
    const jobId = await start();
    await cancelJob(STORE_A, jobId);
    expect(await runImportChunk(STORE_A, jobId)).toEqual({ done: true });
    expect(h.productCreate).not.toHaveBeenCalled();
    await expect(cancelJob(STORE_A, jobId)).rejects.toMatchObject({ code: 'NOT_CANCELLABLE' });
  });

  it('a queued job nobody picked up, and an importing one that stopped moving, fail on the next read', async () => {
    const old = new Date(Date.now() - 3_600_000);
    doDb().seed(
      'shopifyImportJob',
      { id: 'q', storeId: STORE_A, status: 'queued', updatedAt: old },
      { id: 'i', storeId: STORE_A, status: 'importing', updatedAt: old }
    );
    await sweepStaleJobs(STORE_A);
    expect(
      doDb()
        .rows('shopifyImportJob')
        .map(j => [j.id, j.status, j.errorCode])
    ).toEqual([
      ['q', 'failed', 'NOT_STARTED'],
      ['i', 'failed', 'STUCK'],
    ]);
  });
});

describe('tenant scope: the store comes from the route, never from the data', () => {
  it('store B cannot read, list, cancel or run store A job; running it writes nothing', async () => {
    const jobId = await start(STORE_A);
    await runAll(STORE_A, jobId);
    const snapshot = () => JSON.stringify([...doDb().tables.entries()]);
    const before = snapshot();
    await expect(getJob(STORE_B, jobId)).rejects.toMatchObject({ statusCode: 404 });
    await expect(listItems(STORE_B, jobId, {})).rejects.toMatchObject({ statusCode: 404 });
    await expect(cancelJob(STORE_B, jobId)).rejects.toMatchObject({ statusCode: 404 });
    expect(await runImportChunk(STORE_B, jobId)).toEqual({ done: true });
    expect(snapshot()).toBe(before); // no row of any table changed
    expect((await listItems(STORE_A, jobId, {})).items).toHaveLength(7);
  });

  it('the same source imported into two stores gives each its own rows and drafts; one store never skips because of the other', async () => {
    const a = await start(STORE_A);
    await runAll(STORE_A, a);
    const b = await start(STORE_B);
    await runAll(STORE_B, b);
    expect(h.productCreate).toHaveBeenCalledTimes(14);
    expect(
      doDb()
        .rows('shopifyImportItem')
        .filter(i => i.storeId === STORE_B && i.status === 'created')
    ).toHaveLength(7);
    expect(
      doDb()
        .rows('shopifyImportItem')
        .filter(i => i.storeId === STORE_A)
    ).toHaveLength(7);
  });
});

void postgresGuard;
