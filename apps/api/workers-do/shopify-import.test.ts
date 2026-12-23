import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { createPostgresRemovedClient, runInStoreScope, runWithRequestDb } from '@ebda/database';
import '../src/lib/store-scope-resolver';
import '../src/services/platform/router';
import { inngest } from '../src/lib/inngest/client';
import { encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setHostResolver } from '../src/lib/safe-fetch';
import { InventoryService } from '../src/services/inventory.service';
import { VariantService } from '../src/services/variant.service';
import { applyProductTags } from '../src/services/product-tags.service';
import { recommendationService } from '../src/services/recommendation.service';
import { StoreService } from '../src/services/store.service';
import { createReorderRule } from '../src/services/accounting/reorder-rule.service';
import { upsertModel } from '../src/services/product-model.service';
import { shopifyImportRun } from '../src/lib/inngest/functions/shopify-import-run';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import {
  HANDOVER,
  REQS_PER_CHUNK,
  WORST_STEP_REQS,
  cancelJob,
  failJob,
  getJob,
  listItems,
  runImportChunk,
  startImport,
} from '../src/services/shopify-import.service';
import {
  WORST_EXTRA_STEP_REQS,
  publishImport,
  listRemoved,
  restoreRemoved,
  undoImport,
} from '../src/services/shopify-import-extras.service';
import { ProductService } from '../src/services/product.service';
import { BulkService } from '../src/services/bulk.service';
import { applyFill, writeBulkProductFields } from '../src/services/ai-autofill.service';
import { PagesService } from '../src/services/pages.service';
import { resolveSlugRedirect } from '../src/services/slug-redirect.service';

// Shopify cloner on REAL workerd: the real StoreDO (SQLite, migrations 0001 + 0010), D1 platform directory, the real
// StorageService / S3 client, and an R2 bucket behind the S3 endpoint. The only fakes are the two outside parties: the
// "Shopify" shop (a made-up store with the SHAPE measured on public storefronts) and the network (fetch is routed by host).
// The whole path runs: startImport -> runImportChunk until done -> items, products, variants, images read back from the DO and R2.
// Crash safety is proven with a SQLite trigger inside the DO that aborts the item write, i.e. a fault in the real database at the
// exact point, not a mocked function.
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
  MEDIA_BUCKET: R2Bucket;
};
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
// the wrapper the Worker puts around every request: a Prisma call is POSTGRES_REMOVED
const inStore = <T>(id: string, fn: () => Promise<T>) =>
  runWithRequestDb(
    () => createPostgresRemovedClient(() => undefined),
    () => runInStoreScope(id, fn)
  );
const sql = <T = Record<string, unknown>>(store: string, text: string, ...p: unknown[]) =>
  runInDurableObject(
    stubFor(store),
    (_i, s) => s.storage.sql.exec(text, ...p).toArray() as unknown as T[]
  );
const one = async (store: string, text: string, ...p: unknown[]) =>
  Number((await sql<{ n: number }>(store, text, ...p))[0].n);

// ---- a made-up source store and the network ------------------------------------------------------------------------------
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  ),
  c => c.charCodeAt(0)
);
interface Shop {
  meta: Record<string, unknown> | 'password';
  /** products.json pages by page number; a missing page is the empty page */
  pages: Record<number, unknown[]>;
  /** image path -> how it answers; default is a valid PNG */
  images: Record<string, 'html' | 404 | 'svg' | 'big' | 'stall' | 'reset'>;
  /** the Nth request to products.json page P answers 429 with this Retry-After, once */
  rateLimit?: { page: number; retryAfter: number };
  /** /collections.json (first page) and the products of each collection by handle */
  collections?: unknown[];
  collectionProducts?: Record<string, unknown[]>;
  /** /pages.json; undefined = the shop does not expose it (404) */
  pagesList?: unknown[];
  /** every membership read answers 429 (with this Retry-After); the pages list ignores ?page= */
  membership429?: number;
  pagesIgnorePage?: boolean;
}
const sent: unknown[] = [];
const calls = {
  shop: [] as string[],
  image: [] as string[],
  s3: [] as string[],
  other: [] as string[],
};
let shop: Shop;
let rateLimitSpent = false;
const realFetch = globalThis.fetch;
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function installNetwork() {
  setHostResolver(async () => [{ address: '93.184.216.34' }]);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input as never, init);
    const res = await route(req);
    // a real fetch response carries the URL it came from (the importer reads it to spot the password page)
    if (!res.url) Object.defineProperty(res, 'url', { value: req.url });
    return res;
  }) as typeof fetch;
}
async function route(req: Request): Promise<Response> {
  {
    const u = new URL(req.url);
    if (u.hostname === 'fake-shop.example') {
      calls.shop.push(u.pathname + u.search);
      if (shop.meta === 'password') {
        if (u.pathname === '/password')
          return new Response('<html>password</html>', {
            headers: { 'content-type': 'text/html' },
          });
        return new Response(null, {
          status: 302,
          headers: { location: 'https://fake-shop.example/password' },
        });
      }
      if (u.pathname === '/meta.json') return json(shop.meta);
      if (u.pathname === '/products.json') {
        const page = Number(u.searchParams.get('page'));
        if (shop.rateLimit && shop.rateLimit.page === page && !rateLimitSpent) {
          rateLimitSpent = true;
          return json({}, 429, { 'retry-after': String(shop.rateLimit.retryAfter) });
        }
        return json({ products: shop.pages[page] ?? [] });
      }
      if (u.pathname === '/collections.json') {
        const page = Number(u.searchParams.get('page'));
        return json({ collections: page === 1 ? (shop.collections ?? []) : [] });
      }
      const member = /^\/collections\/([^/]+)\/products\.json$/.exec(u.pathname);
      if (member) {
        if (shop.membership429 !== undefined)
          return json({}, 429, { 'retry-after': String(shop.membership429) });
        const page = Number(u.searchParams.get('page'));
        return json({
          products:
            page === 1 ? (shop.collectionProducts?.[decodeURIComponent(member[1])] ?? []) : [],
        });
      }
      if (u.pathname === '/pages.json') {
        if (!shop.pagesList)
          return new Response('nf', { status: 404, headers: { 'content-type': 'text/html' } });
        const page = Number(u.searchParams.get('page'));
        return json({ pages: page === 1 || shop.pagesIgnorePage ? shop.pagesList : [] });
      }
      return new Response('nf', { status: 404, headers: { 'content-type': 'text/html' } });
    }
    if (u.hostname === 'cdn.fake-shop.example') {
      calls.image.push(u.pathname);
      const how = shop.images[u.pathname];
      if (how === 404) return new Response('nf', { status: 404 });
      if (how === 'html')
        return new Response('<html>not an image</html>', {
          headers: { 'content-type': 'image/png' },
        });
      if (how === 'svg')
        return new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', {
          headers: { 'content-type': 'image/svg+xml' },
        });
      // sends bytes, then never finishes (the importer's own 15 s deadline ends it) / sends bytes, then the connection resets
      if (how === 'stall' || how === 'reset')
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array(1000));
              if (how === 'reset') c.error(new Error('connection reset'));
            },
          }),
          { headers: { 'content-type': 'image/png' } }
        );
      if (how === 'big')
        return new Response(new Uint8Array(11 * 1024 * 1024), {
          headers: { 'content-type': 'image/png' },
        });
      return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    }
    if (u.hostname === 's3-stub.test') {
      // the S3 API in front of the REAL R2 bucket binding
      const key = decodeURIComponent(u.pathname.split('/').slice(2).join('/'));
      calls.s3.push(`${req.method} ${key}`);
      if (req.method === 'PUT') {
        await e.MEDIA_BUCKET.put(key, await req.arrayBuffer());
        return new Response('', { status: 200, headers: { etag: '"x"' } });
      }
      if (req.method === 'DELETE') {
        await e.MEDIA_BUCKET.delete(key);
        return new Response(null, { status: 204 });
      }
      return new Response('', { status: 200 });
    }
    calls.other.push(u.hostname);
    return new Response('unexpected host ' + u.hostname, { status: 599 });
  }
}

const img = (product: number, n: number) => ({
  id: product * 100 + n,
  src: `https://cdn.fake-shop.example/p${product}-${n}.png`,
  position: n,
  variant_ids: [],
});
function product(id: number, over: Record<string, unknown> = {}) {
  return {
    id,
    title: `Item ${id}`,
    handle: `item-${id}`,
    body_html: `<p>About item ${id}</p><script>alert(1)</script>`,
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
    images: [img(id, 1), img(id, 2)],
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
const META = { id: 424242, name: 'Made Up Shop', currency: 'EGP', published_products_count: 7 };
const newShop = (over: Partial<Shop> = {}): Shop => ({
  meta: META,
  pages: {},
  images: {},
  ...over,
});

// ---- stores ------------------------------------------------------------------------------------------------------------------
async function liveStore(id: string, plan = 'enterprise') {
  await e.PLATFORM_DB.prepare(
    "INSERT OR REPLACE INTO stores (id, name, slug, owner_id, storage_backend, plan) VALUES (?1, 'Shop', ?1, 'owner-imp', 'do', ?2)"
  )
    .bind(id, plan)
    .run();
  const stub = stubFor(id);
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store (a refusal, writes nothing)
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner-imp')`,
      id,
      id
    );
  });
}
const start = (
  store: string,
  url = 'https://fake-shop.example',
  include?: { collections?: boolean; pages?: boolean }
) =>
  inStore(
    store,
    async () =>
      (await startImport(store, 'user-1', { url, ownershipConfirmed: true, include })).jobId
  );
async function runAll(store: string, jobId: string, max = 60) {
  for (let i = 0; i < max; i++) {
    const r = await inStore(store, () => runImportChunk(store, jobId));
    if (r.done) return i + 1;
  }
  throw new Error('did not finish');
}
const finishJob = (store: string) => sql(store, "UPDATE shopify_import_jobs SET status = 'done'");

beforeAll(async () => {
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  process.env.STORE_CREATE_ON_DO = '1';
  // production shape: the platform families (billing, access, platform) live on D1
  for (const f of ['billing', 'access', 'platform'])
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"at":1}\')'
    )
      .bind(`m-${f}`, `platform_cutover.${f}`)
      .run();
  setCfBindings(e as unknown as CfBindings);
  // the queue is the one thing outside this file's scope: the event is recorded; the test drives the job's steps itself
  (inngest as { send: unknown }).send = async (ev: unknown) => {
    sent.push(ev);
  };
  installNetwork();
});
afterEach(() => {
  shop = newShop();
  rateLimitSpent = false;
  calls.shop.length = calls.image.length = calls.s3.length = calls.other.length = 0;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

describe('crash safety: a product and its item row are one fact', () => {
  it('a crash after the product exists and before its item row is written leaves exactly one product after the retry', async () => {
    const S = '5a000000-0000-4000-8000-000000000001';
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1), product(2)] } });
    const jobId = await start(S);
    // a real fault inside the store's database: the write of a finished item row aborts, once
    await sql(S, 'CREATE TABLE IF NOT EXISTS crash_flag (armed INTEGER)');
    await sql(S, 'DELETE FROM crash_flag');
    await sql(S, 'INSERT INTO crash_flag VALUES (1)');
    await sql(
      S,
      `CREATE TRIGGER IF NOT EXISTS crash_on_item_created BEFORE INSERT ON shopify_import_items
       WHEN NEW.status = 'created' AND (SELECT armed FROM crash_flag) = 1
       BEGIN SELECT RAISE(ABORT, 'injected crash'); END`
    );
    await sql(
      S,
      `CREATE TRIGGER IF NOT EXISTS crash_on_item_flip BEFORE UPDATE ON shopify_import_items
       WHEN NEW.status = 'created' AND (SELECT armed FROM crash_flag) = 1
       BEGIN SELECT RAISE(ABORT, 'injected crash'); END`
    );
    await expect(inStore(S, () => runImportChunk(S, jobId))).rejects.toThrow(/injected crash/);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBeGreaterThanOrEqual(1); // the product made it, its row did not
    await sql(S, 'UPDATE crash_flag SET armed = 0'); // the retry of the same step
    await runAll(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(2); // NOT 3
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE kind = 'product' AND status = 'created'"
      )
    ).toBe(2);
    expect(
      await one(
        S,
        'SELECT COUNT(*) n FROM products WHERE id NOT IN (SELECT entity_id FROM shopify_import_items WHERE entity_id IS NOT NULL)'
      )
    ).toBe(0);
  });
});

const S_A = '5a000000-0000-4000-8000-0000000000a1';
const S_B = '5a000000-0000-4000-8000-0000000000b1';
const S_FREE = '5a000000-0000-4000-8000-0000000000f1';
const S_BIG = '5a000000-0000-4000-8000-0000000000c1';
const S_USD = '5a000000-0000-4000-8000-0000000000d1';
const S_RL = '5a000000-0000-4000-8000-0000000000e1';

describe('a whole import on workerd (real StoreDO + D1 + R2 behind the S3 client)', () => {
  it('pages, options and variants, an Arabic handle, copied images, one failing image: drafts only, nothing hotlinked', async () => {
    await liveStore(S_A);
    shop = newShop({
      images: { '/p3-2.png': 404 },
      pages: {
        1: [flat(1), flat(2), product(3), product(4), product(5), product(6)],
        2: [product(7, { title: 'Hoodie Set', handle: encodeURIComponent('منتج-جديد') })],
      },
    });
    const jobId = await start(S_A);
    expect(sent).toContainEqual({ name: 'shopify-import/started', data: { jobId, storeId: S_A } });
    await runAll(S_A, jobId);

    const job = await inStore(S_A, () => getJob(S_A, jobId));
    expect(job).toMatchObject({ status: 'review', needsStock: 7, itemCounts: { created: 7 } });
    expect(
      await one(S_A, "SELECT COUNT(*) n FROM products WHERE status = 'draft' AND inventory = 0")
    ).toBe(7);
    expect(await one(S_A, "SELECT COUNT(*) n FROM products WHERE status <> 'draft'")).toBe(0);
    // 5 sized products x 3 variants; the flat ones have no variant rows; prices are integer piasters
    expect(await one(S_A, 'SELECT COUNT(*) n FROM product_variants')).toBe(15);
    expect(await one(S_A, 'SELECT COUNT(*) n FROM product_variants WHERE price = 50000')).toBe(15);
    expect(
      (
        await sql<{ price: number; compare_at_price: number }>(
          S_A,
          "SELECT price, compare_at_price FROM products WHERE sku = 'SKU-1'"
        )
      )[0]
    ).toEqual({ price: 180000, compare_at_price: 200000 });
    // the Arabic handle is the slug
    expect(await one(S_A, "SELECT COUNT(*) n FROM products WHERE slug = 'منتج-جديد'")).toBe(1);
    // the description was sanitised before storage
    expect(
      await one(S_A, "SELECT COUNT(*) n FROM products WHERE description LIKE '%<script%'")
    ).toBe(0);
    // images: 14 sent, 1 refused -> 13 copied into R2 under this store, none left pointing at the source
    expect(await one(S_A, 'SELECT COUNT(*) n FROM product_images')).toBe(13);
    expect(
      await one(S_A, "SELECT COUNT(*) n FROM product_images WHERE url LIKE '%fake-shop%'")
    ).toBe(0);
    expect(
      await one(S_A, "SELECT COUNT(*) n FROM products WHERE description LIKE '%fake-shop%'")
    ).toBe(0);
    const stored = await e.MEDIA_BUCKET.list({ prefix: `stores/${S_A}/products/` });
    expect(stored.objects.length).toBe(13);
    expect(stored.objects.every(o => o.size > 0)).toBe(true);
    // per-image report: the failing image is one row, with a code and no source URL
    const imgRows = await sql<{ reason_code: string; source_id: string; title: string }>(
      S_A,
      "SELECT reason_code, source_id, title FROM shopify_import_items WHERE kind = 'image'"
    );
    expect(imgRows).toHaveLength(1);
    expect(imgRows[0].reason_code).toBe('IMAGE_FETCH_FAILED');
    expect(JSON.stringify(imgRows)).not.toContain('fake-shop');
    expect(
      await one(
        S_A,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE kind = 'product' AND status = 'created' AND flags LIKE '%IMAGE_FAILED%'"
      )
    ).toBe(1);
    // the product with the failed image is still a draft
    expect(
      await one(S_A, "SELECT COUNT(*) n FROM products WHERE name = 'Item 3' AND status = 'draft'")
    ).toBe(1);
    // a second run from the same shop creates nothing
    await finishJob(S_A);
    const again = await start(S_A);
    await runAll(S_A, again);
    expect(await one(S_A, 'SELECT COUNT(*) n FROM products')).toBe(7);
    // duplicate delivery of the finished job's step creates nothing either
    expect(await inStore(S_A, () => runImportChunk(S_A, again))).toEqual({ done: true });
    expect(await one(S_A, 'SELECT COUNT(*) n FROM products')).toBe(7);
    // paging: pages 1, 2 and the empty 3 were asked for
    expect(
      calls.shop.filter(c => c.startsWith('/products.json')).some(c => c.includes('page=3'))
    ).toBe(true);
  });

  it('two stores importing the same shop: separate rows, drafts and images; one cannot see or cancel the other job', async () => {
    await liveStore(S_B);
    shop = newShop({ pages: { 1: [flat(1), product(2)] } });
    await finishJob(S_A);
    const a = await start(S_A);
    await runAll(S_A, a);
    const aProducts = await one(S_A, 'SELECT COUNT(*) n FROM products');
    const b = await start(S_B);
    await runAll(S_B, b);
    expect(await one(S_B, 'SELECT COUNT(*) n FROM products')).toBe(2);
    expect(await one(S_A, 'SELECT COUNT(*) n FROM products')).toBe(aProducts);
    await expect(inStore(S_B, () => getJob(S_B, a))).rejects.toMatchObject({ statusCode: 404 });
    await expect(inStore(S_B, () => listItems(S_B, a, {}))).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(inStore(S_B, () => cancelJob(S_B, a))).rejects.toMatchObject({ statusCode: 404 });
    const before = await one(S_A, 'SELECT COUNT(*) n FROM shopify_import_items');
    expect(await inStore(S_B, () => runImportChunk(S_B, a))).toEqual({ done: true });
    expect(await one(S_A, 'SELECT COUNT(*) n FROM shopify_import_items')).toBe(before);
  });

  it('a 429 with Retry-After pauses the job (no loop) and the next step carries on', async () => {
    await liveStore(S_RL);
    shop = newShop({ pages: { 1: [flat(1)] }, rateLimit: { page: 1, retryAfter: 7 } });
    const jobId = await start(S_RL);
    expect(await inStore(S_RL, () => runImportChunk(S_RL, jobId))).toEqual({
      done: false,
      pauseSec: 7,
    });
    expect(await one(S_RL, 'SELECT COUNT(*) n FROM products')).toBe(0);
    await runAll(S_RL, jobId);
    expect(await one(S_RL, 'SELECT COUNT(*) n FROM products')).toBe(1);
  });

  it('a password-protected shop is refused before any job exists', async () => {
    const S_PW = '5a000000-0000-4000-8000-0000000000a9';
    await liveStore(S_PW);
    shop = newShop({ meta: 'password' });
    await expect(start(S_PW)).rejects.toMatchObject({ code: 'SHOPIFY_PASSWORD_PROTECTED' });
  });

  it('a non-EGP shop keeps the typed amounts and flags every product', async () => {
    await liveStore(S_USD);
    shop = newShop({ meta: { ...META, currency: 'USD' }, pages: { 1: [flat(1), product(2)] } });
    const jobId = await start(S_USD);
    await runAll(S_USD, jobId);
    expect(
      await one(
        S_USD,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE kind = 'product' AND flags LIKE '%PRICE_CURRENCY_MISMATCH%'"
      )
    ).toBe(2);
    expect(await one(S_USD, "SELECT COUNT(*) n FROM products WHERE status = 'draft'")).toBe(2);
    expect(await inStore(S_USD, () => getJob(S_USD, jobId))).toMatchObject({
      sourceCurrency: 'USD',
      currencyAcknowledged: false,
    });
  });

  it('the plan limit stops the run at the first product that does not fit, before any image is copied for it', async () => {
    await liveStore(S_FREE, 'free');
    await runInDurableObject(stubFor(S_FREE), (_i, s) => {
      for (let i = 0; i < 49; i++)
        s.storage.sql.exec(
          `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, 'P', ?, 1000, 1, 'active')`,
          `fill-${i}`,
          S_FREE,
          `fill-${i}`
        );
    });
    shop = newShop({ pages: { 1: [flat(1), flat(2), flat(3)] } });
    const jobId = await start(S_FREE);
    await runAll(S_FREE, jobId);
    expect(await one(S_FREE, 'SELECT COUNT(*) n FROM products')).toBe(50);
    expect(await inStore(S_FREE, () => getJob(S_FREE, jobId))).toMatchObject({
      status: 'review',
      errorCode: 'PLAN_LIMIT',
    });
    expect(
      await one(
        S_FREE,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE reason_code = 'PLAN_LIMIT'"
      )
    ).toBe(1);
    // the product that did not fit never had an image fetched; product 3 was never reached
    expect(calls.image.some(c => c.startsWith('/p2-'))).toBe(false);
    expect(calls.image.some(c => c.startsWith('/p3-'))).toBe(false);
  });

  it('a product at the platform maxima (100 variants, 3 options, 30 images) is written whole', async () => {
    await liveStore(S_BIG);
    const variants = [] as unknown[];
    for (let a = 0; a < 5; a++)
      for (let b = 0; b < 5; b++)
        for (let c = 0; c < 4; c++)
          variants.push({
            id: 9000 + variants.length,
            option1: `A${a}`,
            option2: `B${b}`,
            option3: `C${c}`,
            sku: `V-${a}-${b}-${c}`,
            price: '10.00',
            available: true,
          });
    shop = newShop({
      pages: {
        1: [
          product(9, {
            options: [
              { name: 'Color', position: 1, values: ['A0', 'A1', 'A2', 'A3', 'A4'] },
              { name: 'Size', position: 2, values: ['B0', 'B1', 'B2', 'B3', 'B4'] },
              { name: 'Fit', position: 3, values: ['C0', 'C1', 'C2', 'C3'] },
            ],
            variants,
            images: Array.from({ length: 30 }, (_, n) => img(9, n + 1)),
          }),
        ],
      },
    });
    // products only: this test pins the products' own bounded work (collections and pages have their own tests)
    const jobId = await start(S_BIG, undefined, { collections: false, pages: false });
    const before = calls.shop.length + calls.image.length + calls.s3.length;
    await runAll(S_BIG, jobId);
    expect(await one(S_BIG, 'SELECT COUNT(*) n FROM product_variants')).toBe(100);
    expect(await one(S_BIG, 'SELECT COUNT(*) n FROM product_images')).toBe(30);
    // bounded work: one page + 30 image fetches + 30 puts (+ the empty last page)
    expect(calls.shop.length + calls.image.length + calls.s3.length - before).toBeLessThanOrEqual(
      1 + 30 + 30 + 2
    );
  });
});

// ---- PR 3: collections, pages, publish, currency gate, redirect rows --------------------------------------------------------------------
const S_C1 = '5a000000-0000-4000-8000-0000000000c2';
const S_C2 = '5a000000-0000-4000-8000-0000000000c3';
const S_C3 = '5a000000-0000-4000-8000-0000000000c4';
const S_C4 = '5a000000-0000-4000-8000-0000000000c5';
const S_C5 = '5a000000-0000-4000-8000-0000000000c6';
const S_C6 = '5a000000-0000-4000-8000-0000000000c7';
const S_C7 = '5a000000-0000-4000-8000-0000000000c8';
const S_C8 = '5a000000-0000-4000-8000-0000000000c9';
const S_C9 = '5a000000-0000-4000-8000-0000000000ca';
const S_C10 = '5a000000-0000-4000-8000-0000000000cb';
/** A database fault at the exact point where a collection's claim would be marked made: the category exists, its claim says pending. */
const armCollectionCrash = async (S: string) => {
  await sql(S, 'CREATE TABLE IF NOT EXISTS crash_flag (armed INTEGER)');
  await sql(S, 'DELETE FROM crash_flag');
  await sql(S, 'INSERT INTO crash_flag VALUES (1)');
  await sql(
    S,
    `CREATE TRIGGER IF NOT EXISTS crash_coll BEFORE UPDATE ON shopify_import_items
     WHEN NEW.kind = 'collection' AND NEW.status = 'created' AND (SELECT armed FROM crash_flag) = 1
     BEGIN SELECT RAISE(ABORT, 'injected crash'); END`
  );
};
const ARABIC_COLLECTION = 'مجموعة-الشتاء';
const ARABIC_PAGE = 'من-نحن';

const coll = (id: number, handle: string, over: Record<string, unknown> = {}) => ({
  id,
  title: `Collection ${handle}`,
  handle,
  description: 'A shelf',
  image: { src: `https://cdn.fake-shop.example/c${id}.png` },
  products_count: 2,
  ...over,
});
const fullShop = (over: Partial<Shop> = {}) =>
  newShop({
    pages: { 1: [flat(1), flat(2), product(3), product(4)] },
    collections: [
      coll(1, 'frontpage'),
      coll(2, 'all'),
      coll(3, 'tops'),
      coll(4, encodeURIComponent(ARABIC_COLLECTION)),
      coll(5, 'empty', { products_count: 0 }),
    ],
    collectionProducts: {
      tops: [flat(1), flat(2), product(3)],
      [ARABIC_COLLECTION]: [product(3), product(4)],
    },
    pagesList: [
      {
        id: 11,
        title: 'About us',
        handle: 'about-us',
        body_html: '<p>We sell things.</p><ul><li>One</li><li>Two</li></ul><script>x()</script>',
      },
      { id: 12, title: 'من نحن', handle: encodeURIComponent(ARABIC_PAGE), body_html: '<p>نص</p>' },
      { id: 13, title: 'Blank', handle: 'blank', body_html: '' },
    ],
    ...over,
  });
const redirects = async (store: string, type: string) =>
  (
    await e.PLATFORM_DB.prepare(
      'SELECT "fromSlug" f, "toSlug" t FROM "SlugRedirect" WHERE "storeId" = ?1 AND "entityType" = ?2'
    )
      .bind(store, type)
      .all<{ f: string; t: string }>()
  ).results;

describe('collections, pages, publish and the currency gate on workerd', () => {
  it('collections become categories with membership (system and empty ones skipped), pages become hidden StorePages, old handles get redirect rows', async () => {
    await liveStore(S_C1);
    shop = fullShop();
    const jobId = await start(S_C1);
    await runAll(S_C1, jobId);
    expect(await inStore(S_C1, () => getJob(S_C1, jobId))).toMatchObject({ status: 'review' });
    const cats = await sql<{ slug: string; is_active: number; image: string | null; name: string }>(
      S_C1,
      'SELECT slug, is_active, image, name FROM categories ORDER BY slug'
    );
    expect(cats.map(c => c.slug).sort()).toEqual(['tops', ARABIC_COLLECTION].sort());
    expect(cats.every(c => c.is_active === 0)).toBe(true);
    expect(cats.every(c => c.image && !c.image.includes('fake-shop'))).toBe(true);
    // membership: tops has 3 of our products, the Arabic one 2; a product can sit in two
    expect(
      await one(
        S_C1,
        "SELECT COUNT(*) n FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE c.slug = 'tops'"
      )
    ).toBe(3);
    expect(
      await one(
        S_C1,
        `SELECT COUNT(*) n FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE c.slug = '${ARABIC_COLLECTION}'`
      )
    ).toBe(2);
    const reasons = await sql<{ source_handle: string; reason_code: string }>(
      S_C1,
      "SELECT source_handle, reason_code FROM shopify_import_items WHERE kind = 'collection' AND status = 'skipped' ORDER BY source_id"
    );
    expect(reasons.map(r => r.reason_code)).toEqual([
      'SYSTEM_COLLECTION',
      'SYSTEM_COLLECTION',
      'COLLECTION_EMPTY',
    ]);
    // pages: hidden, ASCII slug, the Arabic handle falls back to page-<id> with a redirect row; an empty page is skipped
    const pages = await sql<{ slug: string; is_published: number; content_blocks: string }>(
      S_C1,
      'SELECT slug, is_published, content_blocks FROM store_pages ORDER BY slug'
    );
    expect(pages.map(p => p.slug)).toEqual(['about-us', 'page-12']);
    expect(pages.every(p => p.is_published === 0)).toBe(true);
    expect(pages[0].content_blocks).not.toContain('script');
    expect(JSON.parse(pages[0].content_blocks)).toEqual([
      { type: 'paragraph', text: 'We sell things.' },
      { type: 'bullets', items: ['One', 'Two'] },
    ]);
    expect(await redirects(S_C1, 'PAGE')).toEqual([{ f: ARABIC_PAGE, t: 'page-12' }]);
    expect(
      await one(
        S_C1,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE kind = 'page' AND reason_code = 'PAGE_EMPTY'"
      )
    ).toBe(1);
  });

  it('a crash after the category claim leaves one category after the retry', async () => {
    await liveStore(S_C4);
    shop = fullShop();
    const jobId = await start(S_C4);
    await sql(S_C4, 'CREATE TABLE crash_flag (armed INTEGER)');
    await sql(S_C4, 'INSERT INTO crash_flag VALUES (1)');
    await sql(
      S_C4,
      `CREATE TRIGGER crash_on_collection_done BEFORE UPDATE ON shopify_import_items
       WHEN NEW.kind = 'collection' AND NEW.status = 'created' AND (SELECT armed FROM crash_flag) = 1
       BEGIN SELECT RAISE(ABORT, 'injected crash'); END`
    );
    let crashed = false;
    for (let i = 0; i < 40 && !crashed; i++) {
      try {
        const r = await inStore(S_C4, () => runImportChunk(S_C4, jobId));
        if (r.done) break;
      } catch (err) {
        crashed = /injected crash/.test(String(err));
        if (!crashed) throw err;
      }
    }
    expect(crashed).toBe(true);
    expect(await one(S_C4, 'SELECT COUNT(*) n FROM categories')).toBe(1); // the category exists, its row does not say so
    await sql(S_C4, 'UPDATE crash_flag SET armed = 0');
    await runAll(S_C4, jobId);
    expect(await one(S_C4, 'SELECT COUNT(*) n FROM categories')).toBe(2); // tops + the Arabic one, NOT 3
    expect(
      await one(
        S_C4,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE kind = 'collection' AND status = 'pending'"
      )
    ).toBe(0);
  });

  it('publish: a non-EGP import needs the currency confirmation; no stock needs its own; zero prices stay drafts; stock stays tracked (sold out until entered)', async () => {
    await liveStore(S_C2);
    shop = fullShop({
      meta: { ...META, currency: 'USD' },
      pages: {
        1: [
          flat(1),
          product(3),
          flat(9, {
            variants: [
              { id: 90, option1: 'Default Title', sku: 'FREE', price: '0.00', available: true },
            ],
          }),
        ],
      },
    });
    const jobId = await start(S_C2);
    await runAll(S_C2, jobId);
    const publish = (o: object) => inStore(S_C2, () => publishImport(S_C2, jobId, o));
    await expect(publish({})).rejects.toMatchObject({ code: 'CURRENCY_NOT_ACKNOWLEDGED' });
    await expect(publish({ acknowledgeCurrency: true })).rejects.toMatchObject({
      code: 'STOCK_NOT_ENTERED',
      details: { count: 3 },
    });
    expect(await one(S_C2, "SELECT COUNT(*) n FROM products WHERE status = 'active'")).toBe(0);
    // what a shopper sees for an import whose stock was never entered: tracked and zero = sold out, never unlimited
    expect(
      await one(
        S_C2,
        'SELECT COUNT(*) n FROM products WHERE track_inventory = 1 AND inventory = 0 AND allow_backorder = 0'
      )
    ).toBe(3);
    const r = await publish({ acknowledgeCurrency: true, acknowledgeStock: true });
    expect(r).toMatchObject({ published: 2, remaining: 0, noStock: 3 });
    expect(r.refused.join(' ')).toMatch(/Item 9/);
    expect(await one(S_C2, "SELECT COUNT(*) n FROM products WHERE status = 'draft'")).toBe(1); // the zero-price one
    expect(await one(S_C2, 'SELECT COUNT(*) n FROM categories WHERE is_active = 1')).toBe(2);
    expect(await one(S_C2, 'SELECT COUNT(*) n FROM store_pages WHERE is_published = 1')).toBe(2);
    expect(await inStore(S_C2, () => getJob(S_C2, jobId))).toMatchObject({
      currencyAcknowledged: true,
    });
  });

  it('a USD import cannot go live by ANY path before the merchant confirms the prices; an EGP import is not held back', async () => {
    await liveStore(S_C3);
    shop = fullShop({ meta: { ...META, currency: 'USD' } });
    const jobId = await start(S_C3);
    await runAll(S_C3, jobId);
    const [p] = await sql<{ id: string }>(S_C3, "SELECT id FROM products WHERE name = 'Item 1'");
    // raw write and the normal product update: the database refuses them; the bulk change refuses the product itself
    await expect(
      sql(S_C3, "UPDATE products SET status = 'active' WHERE id = ?", p.id)
    ).rejects.toThrow(/IMPORT_CURRENCY_NOT_ACKNOWLEDGED/);
    await expect(
      inStore(S_C3, () => ProductService.update(S_C3, p.id, { status: 'active' } as never))
    ).rejects.toThrow(/IMPORT_CURRENCY_NOT_ACKNOWLEDGED/);
    // the bulk change refuses that product by name and writes nothing (it does not abort a whole selection: see M3)
    expect(
      await inStore(S_C3, () => BulkService.bulkUpdateStatus(S_C3, [p.id], 'active'))
    ).toMatchObject({ updated: 0, failed: 1 });
    expect(await one(S_C3, "SELECT COUNT(*) n FROM products WHERE status = 'active'")).toBe(0);
    // a product the merchant made themselves is never held back by an import it has nothing to do with
    await sql(
      S_C3,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('mine', ?, 'Mine', 'mine', 1000, 1, 'draft')`,
      S_C3
    );
    await sql(S_C3, "UPDATE products SET status = 'active' WHERE id = 'mine'");
    // after the confirmation (publish sets it) the same write works
    await inStore(S_C3, () =>
      publishImport(S_C3, jobId, { acknowledgeCurrency: true, acknowledgeStock: true })
    );
    expect(await one(S_C3, "SELECT COUNT(*) n FROM products WHERE status = 'active'")).toBe(5);

    // EGP: not held back, and a draft is only ever published by the merchant's own action
    await liveStore(S_C5);
    shop = fullShop();
    const egp = await start(S_C5);
    await runAll(S_C5, egp);
    expect(await one(S_C5, "SELECT COUNT(*) n FROM products WHERE status = 'active'")).toBe(0);
    await sql(S_C5, "UPDATE products SET status = 'active' WHERE name = 'Item 1'");
    expect(await one(S_C5, "SELECT COUNT(*) n FROM products WHERE status = 'active'")).toBe(1);
  });

  it('a stopped or cancelled USD import can still be confirmed and published (its drafts are not stuck)', async () => {
    await liveStore(S_C6);
    shop = fullShop({ meta: { ...META, currency: 'USD' } });
    const jobId = await start(S_C6);
    await inStore(S_C6, () => cancelJob(S_C6, jobId));
    await sql(
      S_C6,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('d1', ?, 'Half', 'half', 1000, 5, 'draft')`,
      S_C6
    );
    await sql(
      S_C6,
      `INSERT INTO shopify_import_items (id, job_id, store_id, source_shop_id, kind, source_id, status, entity_id, r2_keys, flags) VALUES ('i1', ?, ?, '424242', 'product', '1', 'created', 'd1', '[]', '[]')`,
      jobId,
      S_C6
    );
    // a draft the importer KEPT after a dead step may be incomplete: it is never published by the import's publish
    await sql(
      S_C6,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('d2', ?, 'Kept', 'kept', 1000, 5, 'draft')`,
      S_C6
    );
    await sql(
      S_C6,
      `INSERT INTO shopify_import_items (id, job_id, store_id, source_shop_id, kind, source_id, status, entity_id, r2_keys, flags) VALUES ('i2', ?, ?, '424242', 'product', '2', 'created', 'd2', '[]', '["KEPT_CHANGED"]')`,
      jobId,
      S_C6
    );
    await expect(
      inStore(S_C6, () => publishImport(S_C6, jobId, { acknowledgeStock: true }))
    ).rejects.toMatchObject({ code: 'CURRENCY_NOT_ACKNOWLEDGED' });
    const r = await inStore(S_C6, () =>
      publishImport(S_C6, jobId, { acknowledgeCurrency: true, acknowledgeStock: true })
    );
    expect(r).toMatchObject({ published: 1, incomplete: 1 });
    expect(
      await one(S_C6, "SELECT COUNT(*) n FROM products WHERE id = 'd2' AND status = 'draft'")
    ).toBe(1);
  });

  it("publish with a pick: only the picked products of THIS job go live, the stock gate counts only them, collections and pages wait for 'publish all'", async () => {
    await liveStore(S_C10);
    shop = fullShop();
    const jobId = await start(S_C10);
    await runAll(S_C10, jobId);
    const items = await sql<{ id: string; kind: string }>(
      S_C10,
      "SELECT id, kind FROM shopify_import_items WHERE status = 'created' ORDER BY created_at, id"
    );
    const prod = items.filter(i => i.kind === 'product').map(i => i.id);
    const collItem = items.find(i => i.kind === 'collection')!.id;
    expect(prod.length).toBe(4);
    const publish = (o: object) => inStore(S_C10, () => publishImport(S_C10, jobId, o));
    const active = () => one(S_C10, "SELECT COUNT(*) n FROM products WHERE status = 'active'");

    // the gate still applies, and counts the picked product only (not all four)
    await expect(publish({ itemIds: [prod[0]] })).rejects.toMatchObject({
      code: 'STOCK_NOT_ENTERED',
      details: { count: 1 },
    });
    expect(await active()).toBe(0);

    // ids that are not this job's created products (a collection's item, a made-up id) name nothing
    const r = await publish({
      itemIds: [prod[0], collItem, '00000000-0000-4000-8000-000000000000'],
      acknowledgeStock: true,
    });
    expect(r).toMatchObject({ published: 1, remaining: 0 });
    expect(await active()).toBe(1);
    expect(await one(S_C10, 'SELECT COUNT(*) n FROM categories WHERE is_active = 1')).toBe(0);
    expect(await one(S_C10, 'SELECT COUNT(*) n FROM store_pages WHERE is_published = 1')).toBe(0);
    expect(await inStore(S_C10, () => getJob(S_C10, jobId))).toMatchObject({ status: 'review' });

    // publish all (no pick) is unchanged: the rest go live with the collections and pages, and the job closes
    const all = await publish({ acknowledgeStock: true });
    expect(all).toMatchObject({ published: 3, remaining: 0 });
    expect(await active()).toBe(4);
    expect(await one(S_C10, 'SELECT COUNT(*) n FROM categories WHERE is_active = 1')).toBe(2);
    expect(await inStore(S_C10, () => getJob(S_C10, jobId))).toMatchObject({ status: 'done' });
  });

  it('a retry adopts a category the merchant already edited: never deleted, never rewritten; a cancelled job keeps it too', async () => {
    await liveStore(S_C7);
    shop = fullShop();
    const jobId = await start(S_C7);
    await armCollectionCrash(S_C7);
    let crashed = false;
    for (let i = 0; i < 40 && !crashed; i++) {
      try {
        const r = await inStore(S_C7, () => runImportChunk(S_C7, jobId));
        if (r.done) break;
      } catch (err) {
        crashed = /injected crash/.test(String(err));
        if (!crashed) throw err;
      }
    }
    expect(crashed).toBe(true);
    // the category exists but its claim still says pending; the merchant renames it and switches it on
    await sql(
      S_C7,
      "UPDATE categories SET name = 'My own name', description = 'mine', is_active = 1 WHERE slug IN ('tops', ?)",
      ARABIC_COLLECTION
    );
    await disarm(S_C7);
    await runAll(S_C7, jobId);
    expect(await one(S_C7, 'SELECT COUNT(*) n FROM categories')).toBe(2);
    expect(
      await one(
        S_C7,
        "SELECT COUNT(*) n FROM categories WHERE name = 'My own name' AND description = 'mine' AND is_active = 1"
      )
    ).toBe(1);
    expect(
      await one(S_C7, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);

    // a cancel after a crash settles the claim the same way: the category exists, it is kept and counted
    await liveStore(S_C8);
    shop = fullShop();
    const j2 = await start(S_C8);
    await armCollectionCrash(S_C8);
    let c2 = false;
    for (let i = 0; i < 40 && !c2; i++) {
      try {
        const r = await inStore(S_C8, () => runImportChunk(S_C8, j2));
        if (r.done) break;
      } catch (err) {
        c2 = /injected crash/.test(String(err));
        if (!c2) throw err;
      }
    }
    expect(c2).toBe(true);
    await sql(S_C8, "UPDATE categories SET name = 'Kept by me'");
    await disarm(S_C8);
    await inStore(S_C8, () => cancelJob(S_C8, j2));
    await inStore(S_C8, () => runImportChunk(S_C8, j2)); // the cancelled job settles what its last step half made
    expect(
      await one(S_C8, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
    expect(await one(S_C8, "SELECT COUNT(*) n FROM categories WHERE name = 'Kept by me'")).toBe(1);
    expect(
      await one(
        S_C8,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE kind = 'collection' AND status = 'created'"
      )
    ).toBe(1);
  });

  it('the run-wide budgets go on across phases: steps, calls and bytes (collection pictures included) are not reset', async () => {
    await liveStore(S_C9);
    shop = fullShop();
    const jobId = await start(S_C9);
    let reqsInExtras = 0;
    let calls = 0;
    for (let i = 0; i < 60; i++) {
      const [row] = await sql<{ cursor: string }>(S_C9, 'SELECT cursor FROM shopify_import_jobs');
      const phase = JSON.parse(row.cursor).phase;
      const r = await inStore(S_C9, () => runImportChunk(S_C9, jobId));
      calls++;
      if (phase !== 'products' && !r.done)
        reqsInExtras += (r as { requests?: number }).requests ?? 0;
      if (r.done) break;
    }
    const [row] = await sql<{ cursor: string }>(S_C9, 'SELECT cursor FROM shopify_import_jobs');
    const cur = JSON.parse(row.cursor);
    const images = (await one(S_C9, 'SELECT COUNT(*) n FROM product_images')) + 2; // + the two collection pictures
    expect(cur.steps).toBe(calls - 1); // the step that finishes the job does not write the cursor again
    expect(cur.bytes).toBe(PNG.length * images);
    // the collections and pages steps report what they cost (the hand-over to a fresh instance reads it)
    expect(reqsInExtras).toBeGreaterThan(0);
    expect(cur.reqs).toBeGreaterThan(reqsInExtras);
  });

  it('a store that closes while collections are being imported stops the run before the next write', async () => {
    const S = U(70);
    await liveStore(S);
    shop = fullShop();
    const jobId = await start(S);
    for (let i = 0; i < 60; i++) {
      const [row] = await sql<{ cursor: string }>(S, 'SELECT cursor FROM shopify_import_jobs');
      if (JSON.parse(row.cursor).phase === 'collections') break;
      await inStore(S, () => runImportChunk(S, jobId));
    }
    await e.PLATFORM_DB.prepare("UPDATE stores SET status = 'suspended' WHERE id = ?1")
      .bind(S)
      .run();
    await runAll(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM categories')).toBe(0);
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({
      status: 'failed',
      errorCode: 'STORE_NOT_ACTIVE',
    });
  });

  it('old-URL rows: a redirect the merchant already has is never overwritten; a draft removed for a failed variant step leaves no redirect', async () => {
    const S = U(71);
    await liveStore(S);
    await e.PLATFORM_DB.prepare(
      `INSERT INTO "SlugRedirect" (id, "storeId", "entityType", "fromSlug", "toSlug") VALUES ('sr-mine', ?1, 'PRODUCT', 'old-1', 'renamed-by-merchant')`
    )
      .bind(S)
      .run();
    // the merchant already has products on the handles of imported items 1, 3 and 5: each import gets another slug
    for (const h of ['old-1', 'item-3', 'item-5'])
      await sql(
        S,
        `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, 1000, 1, 'draft')`,
        `m-${h}`,
        S,
        `Mine ${h}`,
        h
      );
    // Item 3 loses its variants step (a database fault at exactly that write): its draft is removed again
    await sql(
      S,
      `CREATE TRIGGER fail_item3_variants BEFORE INSERT ON product_variants
       WHEN (SELECT name FROM products WHERE id = NEW.product_id) = 'Item 3'
       BEGIN SELECT RAISE(ABORT, 'injected variants fault'); END`
    );
    shop = newShop({
      pages: { 1: [flat(1, { handle: 'old-1' }), product(3), flat(5, { handle: 'item-5' })] },
    });
    const jobId = await start(S, undefined, { collections: false, pages: false });
    await runAll(S, jobId);
    expect(await one(S, "SELECT COUNT(*) n FROM products WHERE name = 'Item 3'")).toBe(0);
    expect(await one(S, "SELECT COUNT(*) n FROM products WHERE name = 'Item 1'")).toBe(1);
    const rows = await redirects(S, 'PRODUCT');
    // the merchant's own redirect is untouched
    expect(rows.find(r => r.f === 'old-1')).toEqual({ f: 'old-1', t: 'renamed-by-merchant' });
    // a removed draft has no redirect
    expect(rows.find(r => r.f === 'item-3')).toBeUndefined();
    // and the importer does write one when nothing is in the way
    expect(rows.find(r => r.f === 'item-5')?.t).toMatch(/^item-5-/);
  });

  it('publish and the job of ANOTHER store that lives in the same object: not found, nothing touched', async () => {
    const A = U(72);
    const Bid = U(73);
    await liveStore(A);
    await runInDurableObject(stubFor(A), (_i, st) => {
      st.storage.sql.exec(
        `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Other', ?, 'owner-b')`,
        Bid,
        Bid
      );
      st.storage.sql.exec(
        `INSERT INTO shopify_import_jobs (id, store_id, status, source_url, source_host, source_shop_id, source_currency, ownership_confirmed_at) VALUES ('b-job', ?, 'review', 'https://x.test', 'x.test', '9', 'USD', 1)`,
        Bid
      );
      st.storage.sql.exec(
        `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('b-prod', ?, 'B', 'b', 1000, 0, 'draft')`,
        Bid
      );
      st.storage.sql.exec(
        `INSERT INTO shopify_import_items (id, job_id, store_id, source_shop_id, kind, source_id, status, entity_id, r2_keys, flags) VALUES ('b-item', 'b-job', ?, '9', 'product', '1', 'created', 'b-prod', '[]', '[]')`,
        Bid
      );
    });
    await expect(
      inStore(A, () =>
        publishImport(A, 'b-job', { acknowledgeCurrency: true, acknowledgeStock: true })
      )
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(
      await one(
        A,
        "SELECT COUNT(*) n FROM shopify_import_jobs WHERE id = 'b-job' AND currency_acknowledged = 0"
      )
    ).toBe(1);
    expect(
      await one(A, "SELECT COUNT(*) n FROM products WHERE id = 'b-prod' AND status = 'draft'")
    ).toBe(1);
  });
});

// ---- review fixes: dead claims, edited drafts, limits, parallel starts, mapped fields -------------------------------------------
const U = (n: number) => `5a000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const armFlip = async (S: string) => {
  await sql(S, 'CREATE TABLE IF NOT EXISTS crash_flag (armed INTEGER)');
  await sql(S, 'DELETE FROM crash_flag');
  await sql(S, 'INSERT INTO crash_flag VALUES (1)');
  await sql(
    S,
    `CREATE TRIGGER IF NOT EXISTS crash_flip BEFORE UPDATE ON shopify_import_items
     WHEN NEW.status = 'created' AND (SELECT armed FROM crash_flag) = 1
     BEGIN SELECT RAISE(ABORT, 'injected crash'); END`
  );
};
const disarm = (S: string) => sql(S, 'UPDATE crash_flag SET armed = 0');

describe('review fixes on workerd', () => {
  it('a job that dies twice and is cancelled leaves nothing the next import duplicates', async () => {
    const S = U(1);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1), flat(2), product(3)] } });
    const jobId = await start(S);
    await armFlip(S);
    for (let i = 0; i < 2; i++)
      await expect(inStore(S, () => runImportChunk(S, jobId))).rejects.toThrow(/injected crash/);
    await inStore(S, () => cancelJob(S, jobId));
    await disarm(S);
    const second = await start(S);
    await runAll(S, second);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(3); // NOT 4
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
    expect(
      await one(
        S,
        'SELECT COUNT(*) n FROM products WHERE id NOT IN (SELECT entity_id FROM shopify_import_items WHERE entity_id IS NOT NULL)'
      )
    ).toBe(0);
    // the files of the dead attempts left with their drafts: only the copies of the live products remain
    const files = (await e.MEDIA_BUCKET.list({ prefix: `stores/${S}/products/` })).objects.length;
    expect(files).toBe(await one(S, 'SELECT COUNT(*) n FROM product_images'));
  });

  it('a draft the merchant changed after the importer wrote it is never deleted: kept, counted, reported', async () => {
    const S = U(2);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] } });
    const jobId = await start(S);
    await armFlip(S);
    await expect(inStore(S, () => runImportChunk(S, jobId))).rejects.toThrow(/injected crash/);
    // the merchant opens the half-finished draft and renames it
    await sql(S, "UPDATE products SET name = 'My own title', updated_at = updated_at + 5000");
    await disarm(S);
    await runAll(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1);
    expect((await sql<{ name: string }>(S, 'SELECT name FROM products'))[0].name).toBe(
      'My own title'
    );
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'created' AND flags LIKE '%INCOMPLETE_IMPORT%'"
      )
    ).toBe(1);
    expect(await one(S, 'SELECT COUNT(*) n FROM product_images')).toBeGreaterThan(0); // its images stay with it
  });

  it('a create that fails after its insert committed leaves no draft that no item owns', async () => {
    const S = U(3);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] } });
    const jobId = await start(S);
    // The REAL fault: the store's database executes the product insert and the reply is lost on the way back (the Durable Object
    // stub's mutate runs, then throws once). Nothing is mocked in the service: the retry-free path must clean up by itself.
    let hits = 0;
    const lossy = new Proxy(e as unknown as CfBindings, {
      get(t, k) {
        if (k !== 'STORE_DO') return (t as never as Record<string | symbol, unknown>)[k];
        return {
          idFromName: (n: string) => e.STORE_DO.idFromName(n),
          get: (id: DurableObjectId) =>
            new Proxy(e.STORE_DO.get(id), {
              get(stub, kk) {
                if (kk !== 'mutate') return (stub as never as Record<string | symbol, unknown>)[kk];
                return async (...a: unknown[]) => {
                  const r = await (
                    stub as never as { mutate: (...x: unknown[]) => Promise<unknown> }
                  ).mutate(...a);
                  const text = JSON.stringify(a[1]);
                  if (
                    hits === 0 &&
                    text.includes('"model":"Product"') &&
                    text.includes('"op":"create"')
                  ) {
                    hits++;
                    throw new Error('reply lost');
                  }
                  return r;
                };
              },
            }),
        };
      },
    });
    setCfBindings(lossy);
    try {
      await runAll(S, jobId);
    } finally {
      setCfBindings(e as unknown as CfBindings);
    }
    // PROOF THE FAULT FIRED: the create failed, so the insert had committed and its reply never came back
    expect(hits).toBe(1);
    expect(
      await sql(S, "SELECT status, reason_code FROM shopify_import_items WHERE kind = 'product'")
    ).toEqual([{ status: 'failed', reason_code: 'CREATE_FAILED' }]);
    // ... and the draft that insert left behind was removed by its id: no product exists at all
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(0);
  });

  // The cap counts every NEW source product the job looks at (see importOneProduct), including ones the mapper skips. So the real
  // boundary is reached with cheap rows: `FILLER` products whose price the mapper cannot read (one item row each, no product, no
  // image) and then a few real ones on either side of the 500th. This used to write 500 full products and timed out at 120 s on a
  // loaded runner (queue run 50009107844); the real write path is covered by the N3/N4 tests above and below (N4 writes 300 new products on top of 300 imported ones); no test writes 500 real products in one run.
  const FILLER = (n: number, from: number) =>
    Array.from({ length: n }, (_, i) =>
      flat(from + i, {
        images: [],
        variants: [{ id: from + i, option1: 'Default Title', price: 'abc', available: true }],
      })
    );
  const inPages = (all: ReturnType<typeof flat>[]) => ({
    1: all.slice(0, 250),
    2: all.slice(250, 500),
    3: all.slice(500),
  });

  it('the 500th product of an import is accepted: no cap message', async () => {
    const S = U(4);
    await liveStore(S);
    const real = [flat(9001, { images: [] }), flat(9002, { images: [] })];
    shop = newShop({ pages: inPages([...FILLER(498, 1000), ...real]) }); // looked at: 498 + 2 = 500
    const jobId = await start(S);
    await runAll(S, jobId, 400);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(2); // both real ones: #499 and #500
    const job = await inStore(S, () => getJob(S, jobId));
    expect(job.errorCode ?? null).not.toBe('PRODUCT_CAP');
  }, 120_000);

  it('the 501st product is refused: at most 500 per import, with a clear job message', async () => {
    const S = U(99);
    await liveStore(S);
    const real = [flat(9001, { images: [] }), flat(9002, { images: [] })];
    shop = newShop({ pages: inPages([...FILLER(499, 1000), ...real]) }); // #500 is real 9001, #501 is real 9002
    const jobId = await start(S);
    await runAll(S, jobId, 400);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1); // 9001 was the 500th: accepted; 9002 was the 501st: not
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({
      status: 'review',
      errorCode: 'PRODUCT_CAP',
    });
  }, 120_000);

  it('parallel starts: exactly one import starts (the one-active rule lives in the store database)', async () => {
    const S = U(5);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] } });
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => start(S)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      results
        .filter(r => r.status === 'rejected')
        .every(r => (r as PromiseRejectedResult).reason.code === 'SHOPIFY_IMPORT_BUSY')
    ).toBe(true);
    expect(await one(S, 'SELECT COUNT(*) n FROM shopify_import_jobs')).toBe(1);
  });

  it('the daily limit is a trigger: a fourth job inside 24 hours cannot be inserted by any path', async () => {
    const S = U(6);
    await liveStore(S);
    const ins = (id: string) =>
      sql(
        S,
        `INSERT INTO shopify_import_jobs (id, store_id, status, source_url, source_host, source_shop_id, ownership_confirmed_at) VALUES ('${id}', '${S}', 'done', 'https://x.test', 'x.test', '1', 1)`
      );
    await ins('j1');
    await ins('j2');
    await ins('j3');
    await expect(ins('j4')).rejects.toThrow(/SHOPIFY_IMPORT_DAILY_LIMIT/);
    expect(await one(S, 'SELECT COUNT(*) n FROM shopify_import_jobs')).toBe(3);
  });

  it('a store that is no longer active stops the run', async () => {
    const S = U(7);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1), flat(2)] } });
    const jobId = await start(S);
    await e.PLATFORM_DB.prepare("UPDATE stores SET status = 'suspended' WHERE id = ?1")
      .bind(S)
      .run();
    await runAll(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(0);
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({
      status: 'failed',
      errorCode: 'STORE_NOT_ACTIVE',
    });
  });

  it('barcode, tags and weight are written (a clashing or invalid barcode is dropped and flagged); image keys are on the claim', async () => {
    const S = U(8);
    await liveStore(S);
    const withBits = (id: number, barcode: string) =>
      flat(id, {
        tags: ['sale', 'new'],
        variants: [
          {
            id: id * 10,
            option1: 'Default Title',
            sku: `S-${id}`,
            price: '10.00',
            barcode,
            grams: 500,
            available: true,
          },
        ],
      });
    shop = newShop({
      pages: {
        1: [
          withBits(1, '5901234123457'),
          withBits(2, '5901234123457'),
          withBits(3, '5901234123457'),
        ],
      },
    });
    const jobId = await start(S);
    await runAll(S, jobId);
    expect(await one(S, "SELECT COUNT(*) n FROM products WHERE barcode = '5901234123457'")).toBe(1);
    expect(await one(S, 'SELECT COUNT(*) n FROM products WHERE weight = 0.5')).toBe(3);
    expect(await one(S, 'SELECT COUNT(*) n FROM product_tags')).toBe(6);
    expect(await one(S, 'SELECT COUNT(*) n FROM tags')).toBe(2);
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE kind = 'product' AND flags LIKE '%BARCODE_DROPPED%'"
      )
    ).toBe(2);
    const keysOnClaims = await sql<{ r2_keys: string }>(
      S,
      "SELECT r2_keys FROM shopify_import_items WHERE kind = 'product' AND status = 'created'"
    );
    expect(keysOnClaims.every(r => (JSON.parse(r.r2_keys) as string[]).length === 2)).toBe(true);
  });

  it('the byte budget is charged for every byte READ, on success and on every failure (not an image, non-2xx, svg)', async () => {
    const S = U(9);
    await liveStore(S);
    shop = newShop({
      images: { '/p1-1.png': 'html', '/p1-2.png': 404, '/p1-3.png': 'svg' },
      pages: { 1: [flat(1, { images: [img(1, 1), img(1, 2), img(1, 3), img(1, 4)] })] },
    });
    const jobId = await start(S);
    await runAll(S, jobId);
    const html = new TextEncoder().encode('<html>not an image</html>').length;
    const nf = new TextEncoder().encode('nf').length;
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>').length;
    const png = 70; // the 1x1 PNG of this file
    const cursor = JSON.parse(
      (await sql<{ cursor: string }>(S, 'SELECT cursor FROM shopify_import_jobs'))[0].cursor
    ) as { bytes: number };
    expect(cursor.bytes).toBe(html + nf + svg + png);
  });

  it('invalid source entries are stored with a short digit id or a position, never raw feed text, bounded per job', async () => {
    const S = U(10);
    await liveStore(S);
    const bad = (page: number, n: number) => ({ id: `evil-${'x'.repeat(200)}-${page}-${n}` });
    const pageOf = (page: number) => Array.from({ length: 60 }, (_, n) => bad(page, n));
    shop = newShop({ pages: { 1: [flat(1), ...pageOf(1)], 2: pageOf(2), 3: pageOf(3) } });
    const jobId = await start(S);
    await runAll(S, jobId);
    const rows = await sql<{ source_id: string; source_handle: string | null }>(
      S,
      "SELECT source_id, source_handle FROM shopify_import_items WHERE reason_code = 'SOURCE_INVALID'"
    );
    expect(rows.length).toBe(100); // 50 + 50 per page, the job cap stops the third
    expect(rows.every(r => /^(\d{1,20}|bad-\d+-\d+)$/.test(r.source_id))).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('evil');
  });

  it('an image server that sends bytes and then stalls, or resets the connection, is charged the full per-image cap (fail closed)', async () => {
    const S = U(11);
    await liveStore(S);
    shop = newShop({
      images: { '/p1-1.png': 'stall', '/p1-2.png': 'reset' },
      pages: { 1: [flat(1, { images: [img(1, 1), img(1, 2)] })] },
    });
    const jobId = await start(S);
    await runAll(S, jobId);
    const cursor = JSON.parse(
      (await sql<{ cursor: string }>(S, 'SELECT cursor FROM shopify_import_jobs'))[0].cursor
    ) as { bytes: number };
    // both failed, and neither is free: 2 x the 10 MB per-image maximum
    expect(cursor.bytes).toBe(2 * 10 * 1024 * 1024);
    expect(await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE kind = 'image'")).toBe(
      2
    );
  }, 60_000);

  it('after 30 failed image copies a job stops fetching from that source', async () => {
    const S = U(12);
    await liveStore(S);
    const gone = (id: number) =>
      flat(id, { images: Array.from({ length: 25 }, (_, n) => img(id, n + 1)) });
    const images: Record<string, 404> = {};
    for (const id of [1, 2, 3]) for (let n = 1; n <= 25; n++) images[`/p${id}-${n}.png`] = 404;
    shop = newShop({ images, pages: { 1: [gone(1), gone(2), gone(3)] } });
    const jobId = await start(S);
    await runAll(S, jobId);
    expect(calls.image.length).toBeLessThanOrEqual(33); // 30 failures, plus at most the group already in flight
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE reason_code = 'IMAGE_SOURCE_FAILING'"
      )
    ).toBeGreaterThan(0);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(3); // the products themselves still import
  });
});

// ---- review round 2 (N1..N6) ---------------------------------------------------------------------------------------------------
describe('N1: backup and restore with many old import jobs', () => {
  const stubOf = (n: string) => e.STORE_DO.get(e.STORE_DO.idFromName(n));
  it('a store with five old jobs and one running job restores, rows replayed in primary-key order (oldest job last)', async () => {
    const SRC = U(20);
    const DST = U(21);
    await liveStore(SRC);
    const T = Date.UTC(2026, 0, 1);
    const H = 3_600_000;
    // ids sort OPPOSITE to age: the restore replays by primary key, so the OLDEST job is inserted LAST.
    const jobs = [
      ['j-e-oldest', T, 'done'],
      ['j-d', T + 30 * H, 'done'],
      ['j-c', T + 60 * H, 'review'],
      ['j-b', T + 90 * H, 'cancelled'],
      ['j-a', T + 120 * H, 'failed'],
      ['j-0-running', T + 150 * H, 'importing'],
    ] as const;
    // inserted oldest first: the live trigger (at most 3 per rolling day) lets every one of them in
    for (const [id, at, status] of jobs)
      await sql(
        SRC,
        `INSERT INTO shopify_import_jobs (id, store_id, status, source_url, source_host, source_shop_id, ownership_confirmed_at, created_at, updated_at) VALUES ('${id}', '${SRC}', '${status}', 'https://x.test', 'x.test', '1', 1, ${at}, ${at})`
      );
    const m = (await runInDurableObject(stubOf(SRC), (d: StoreDO) =>
      d.backupNow(SRC, { snapshotRows: 10, partRows: 25 })
    )) as { takenAt: string; tables: Record<string, { rows: number }> };
    expect(m.tables.shopify_import_jobs.rows).toBe(6);
    const res = await stubOf(DST).restoreFrom(SRC, m.takenAt.slice(0, 10));
    expect(JSON.stringify(res).slice(0, 400)).toContain('"ok":true');
    if (res.ok) expect(Object.entries(res.data).filter(([, t]) => !t.ok)).toEqual([]);
    expect(await one(DST, 'SELECT COUNT(*) n FROM shopify_import_jobs')).toBe(6);
    expect(
      await one(DST, "SELECT COUNT(*) n FROM shopify_import_jobs WHERE status = 'importing'")
    ).toBe(1);
  });

  it('the daily limit still holds on the live path: a fourth job inside 24 hours is refused, a job a day later is not', async () => {
    const S = U(22);
    await liveStore(S);
    const T = Date.UTC(2026, 0, 1);
    const H = 3_600_000;
    const ins = (id: string, at: number) =>
      sql(
        S,
        `INSERT INTO shopify_import_jobs (id, store_id, status, source_url, source_host, source_shop_id, ownership_confirmed_at, created_at, updated_at) VALUES ('${id}', '${S}', 'done', 'https://x.test', 'x.test', '1', 1, ${at}, ${at})`
      );
    await ins('k1', T);
    await ins('k2', T + H);
    await ins('k3', T + 2 * H);
    await expect(ins('k4', T + 3 * H)).rejects.toThrow(/SHOPIFY_IMPORT_DAILY_LIMIT/);
    await ins('k5', T + 26 * H); // k1..k3 are all older than 24 h by now
    expect(await one(S, 'SELECT COUNT(*) n FROM shopify_import_jobs')).toBe(4);
  });
});

describe('N2: merchant work on a half-made draft is never deleted (real stock and variant services)', () => {
  /** A job that dies at the very end of its first product (its claim is pending, stamped), with the draft written whole. */
  async function crashedJob(S: string, products: unknown[]) {
    await liveStore(S);
    shop = newShop({ pages: { 1: products } });
    const jobId = await start(S);
    await armFlip(S);
    await expect(inStore(S, () => runImportChunk(S, jobId))).rejects.toThrow(/injected crash/);
    const pid = (await sql<{ id: string }>(S, 'SELECT id FROM products LIMIT 1'))[0].id;
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(1);
    return { jobId, pid };
  }
  const keptAndPlain = async (S: string, jobId: string) => {
    await disarm(S);
    await runAll(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1); // NOT deleted, NOT duplicated
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'created' AND flags LIKE '%INCOMPLETE_IMPORT%'"
      )
    ).toBe(1);
  };

  it('stock entered on the product (InventoryService.setInventory, which never touches products.updated_at) keeps the draft', async () => {
    const S = U(30);
    const { jobId, pid } = await crashedJob(S, [flat(1)]);
    await inStore(S, () => InventoryService.setInventory(S, pid, 7, 'first count', 'user-1'));
    // the premise of the finding: the product row's updated_at did not move
    await keptAndPlain(S, jobId);
    expect(await one(S, `SELECT inventory n FROM products WHERE id = '${pid}'`)).toBe(7);
  });

  it('stock entered on one size (VariantService.updateVariant inventory) keeps the draft and its variants', async () => {
    const S = U(31);
    const { jobId, pid } = await crashedJob(S, [product(2)]);
    const v = (
      await sql<{ id: string }>(S, 'SELECT id FROM product_variants ORDER BY id LIMIT 1')
    )[0];
    await inStore(S, () => VariantService.updateVariant(S, pid, v.id, { inventory: 4 }));
    await keptAndPlain(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM product_variants')).toBe(3);
    expect(await one(S, `SELECT inventory n FROM product_variants WHERE id = '${v.id}'`)).toBe(4);
  });

  it('a variant edit (price) keeps the draft', async () => {
    const S = U(32);
    const { jobId, pid } = await crashedJob(S, [product(3)]);
    const v = (
      await sql<{ id: string }>(S, 'SELECT id FROM product_variants ORDER BY id LIMIT 1')
    )[0];
    await inStore(S, () => VariantService.updateVariant(S, pid, v.id, { price: 61000 }));
    await keptAndPlain(S, jobId);
    expect(await one(S, `SELECT price n FROM product_variants WHERE id = '${v.id}'`)).toBe(61000);
  });

  it('a category, an added image or a removed variant keeps the draft (child rows changed after the stamp)', async () => {
    for (const [i, change] of [
      async (S: string, pid: string) => {
        await sql(
          S,
          `INSERT INTO categories (id, store_id, name, slug) VALUES ('cat-x', '${S}', 'Mine', 'mine')`
        );
        await sql(
          S,
          `INSERT INTO product_categories (product_id, category_id, position) VALUES ('${pid}', 'cat-x', 0)`
        );
      },
      async (S: string, pid: string) => {
        await sql(
          S,
          `INSERT INTO product_images (id, product_id, url, position, created_at) VALUES ('img-x', '${pid}', 'https://media.example/mine.png', 9, ${Date.now() + 5000})`
        );
      },
      async (S: string, _pid: string) => {
        await sql(
          S,
          'DELETE FROM product_variants WHERE id = (SELECT id FROM product_variants LIMIT 1)'
        );
      },
    ].entries()) {
      const S = U(33 + i);
      const { jobId, pid } = await crashedJob(S, [product(4)]);
      await change(S, pid);
      await keptAndPlain(S, jobId);
    }
  });

  it('an untouched draft whose variants are written is kept once, marked incomplete (never deleted)', async () => {
    const S = U(36);
    const { jobId } = await crashedJob(S, [flat(1)]);
    await disarm(S);
    await inStore(S, () => cancelJob(S, jobId));
    expect(await inStore(S, () => runImportChunk(S, jobId))).toEqual({ done: true });
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1);
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
  });

  it('after a cancel the claim is settled with the same rule: stock entered keeps the draft', async () => {
    const S = U(37);
    const { jobId, pid } = await crashedJob(S, [flat(1)]);
    await inStore(S, () => InventoryService.setInventory(S, pid, 3, 'count', 'user-1'));
    await disarm(S);
    await inStore(S, () => cancelJob(S, jobId));
    await inStore(S, () => runImportChunk(S, jobId));
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1);
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
  });

  it('the stale sweep settles the dead job claims and keeps a draft with stock', async () => {
    const S = U(38);
    const { jobId, pid } = await crashedJob(S, [flat(1)]);
    await inStore(S, () => InventoryService.setInventory(S, pid, 5, 'count', 'user-1'));
    await disarm(S);
    await sql(S, `UPDATE shopify_import_jobs SET updated_at = ${Date.now() - 31 * 60_000}`);
    await inStore(S, () => getJob(S, jobId)); // the read-side sweep fails the stuck job
    expect((await inStore(S, () => getJob(S, jobId))).status).toBe('failed');
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1);
    expect(await one(S, `SELECT inventory n FROM products WHERE id = '${pid}'`)).toBe(5);
  });
});

describe('N2: a crash BEFORE the first stamp (no stamp on the claim)', () => {
  async function unstamped(S: string) {
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] } });
    const jobId = await start(S);
    await sql(S, 'CREATE TABLE IF NOT EXISTS crash_flag (armed INTEGER)');
    await sql(S, 'DELETE FROM crash_flag');
    await sql(S, 'INSERT INTO crash_flag VALUES (1)');
    await sql(
      S,
      `CREATE TRIGGER IF NOT EXISTS crash_on_stamp BEFORE UPDATE ON shopify_import_items
       WHEN NEW.reason_code LIKE 'stamp:%' AND (SELECT armed FROM crash_flag) = 1
       BEGIN SELECT RAISE(ABORT, 'injected crash'); END`
    );
    await expect(inStore(S, () => runImportChunk(S, jobId))).rejects.toThrow(/injected crash/);
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE reason_code LIKE 'stamp:%'")
    ).toBe(0);
    await disarm(S);
    return jobId;
  }
  it('an untouched draft is removed', async () => {
    const S = U(40);
    const jobId = await unstamped(S);
    await inStore(S, () => cancelJob(S, jobId));
    await inStore(S, () => runImportChunk(S, jobId));
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(0);
  });
  it('a draft with stock entered is kept', async () => {
    const S = U(41);
    const jobId = await unstamped(S);
    const pid = (await sql<{ id: string }>(S, 'SELECT id FROM products LIMIT 1'))[0].id;
    await inStore(S, () => InventoryService.setInventory(S, pid, 2, 'count', 'user-1'));
    await inStore(S, () => cancelJob(S, jobId));
    await inStore(S, () => runImportChunk(S, jobId));
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1);
    expect(await one(S, `SELECT inventory n FROM products WHERE id = '${pid}'`)).toBe(2);
  });
});

describe('N5: when the draft cannot be removed, it is kept and the claim keeps its product id', () => {
  /** The store database runs the Product create and the reply is lost, once (same fault as the CREATE_FAILED test above). */
  const lossyProductCreate = () => {
    let hits = 0;
    const proxy = new Proxy(e as unknown as CfBindings, {
      get(t, k) {
        if (k !== 'STORE_DO') return (t as never as Record<string | symbol, unknown>)[k];
        return {
          idFromName: (n: string) => e.STORE_DO.idFromName(n),
          get: (id: DurableObjectId) =>
            new Proxy(e.STORE_DO.get(id), {
              get(stub, kk) {
                if (kk !== 'mutate') return (stub as never as Record<string | symbol, unknown>)[kk];
                return async (...a: unknown[]) => {
                  const r = await (
                    stub as never as { mutate: (...x: unknown[]) => Promise<unknown> }
                  ).mutate(...a);
                  const text = JSON.stringify(a[1]);
                  if (
                    hits === 0 &&
                    text.includes('"model":"Product"') &&
                    text.includes('"op":"create"')
                  ) {
                    hits++;
                    throw new Error('reply lost');
                  }
                  return r;
                };
              },
            }),
        };
      },
    });
    return { proxy, hits: () => hits };
  };

  it('create reply lost AND the draft delete fails: the draft is kept, the claim keeps its id (created), and the next import does not duplicate', async () => {
    const S = U(50);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] } });
    const jobId = await start(S);
    await sql(S, 'CREATE TABLE IF NOT EXISTS del_flag (armed INTEGER)');
    await sql(S, 'DELETE FROM del_flag');
    await sql(S, 'INSERT INTO del_flag VALUES (1)');
    await sql(
      S,
      `CREATE TRIGGER IF NOT EXISTS no_product_delete BEFORE DELETE ON products
       WHEN (SELECT armed FROM del_flag) = 1
       BEGIN SELECT RAISE(ABORT, 'injected delete failure'); END`
    );
    const lossy = lossyProductCreate();
    setCfBindings(lossy.proxy);
    try {
      await inStore(S, () => runImportChunk(S, jobId));
    } finally {
      setCfBindings(e as unknown as CfBindings);
    }
    expect(lossy.hits()).toBe(1); // the fault fired: the insert committed, the reply never came back
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1); // the orphan draft is still there
    const claim = (
      await sql<{ status: string; entity_id: string | null }>(
        S,
        "SELECT status, entity_id FROM shopify_import_items WHERE kind = 'product'"
      )
    )[0];
    expect(claim.status).toBe('created'); // a delete that fails means kept: not pending, never blocking
    expect(claim.entity_id).toBeTruthy(); // the id is NOT lost
    await sql(S, 'UPDATE del_flag SET armed = 0');
    await inStore(S, () => cancelJob(S, jobId));
    await inStore(S, () => runImportChunk(S, jobId));
    await finishJob(S);
    const second = await start(S);
    await runAll(S, second);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1); // NOT 2
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
  });
});

describe('N4: products already imported do not count towards the 500 cap', () => {
  it('a shop of 600 with 300 already imported imports the other 300, no PRODUCT_CAP', async () => {
    const S = U(60);
    await liveStore(S);
    const OLD = 'old-job';
    await runInDurableObject(stubFor(S), (_i, st) => {
      st.storage.sql.exec(
        `INSERT INTO shopify_import_jobs (id, store_id, status, source_url, source_host, source_shop_id, ownership_confirmed_at, created_at, updated_at) VALUES (?, ?, 'done', 'https://x.test', 'x.test', '424242', 1, 1000, 1000)`,
        OLD,
        S
      );
      for (let i = 0; i < 300; i++) {
        const pid = `old-p-${i}`;
        st.storage.sql.exec(
          `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, 'Old', ?, 1000, 0, 'draft')`,
          pid,
          S,
          `old-${i}`
        );
        st.storage.sql.exec(
          `INSERT INTO shopify_import_items (id, job_id, store_id, source_shop_id, kind, source_id, status, entity_id, r2_keys, flags) VALUES (?, ?, ?, '424242', 'product', ?, 'created', ?, '[]', '[]')`,
          `old-i-${i}`,
          OLD,
          S,
          String(1000 + i),
          pid
        );
      }
    });
    const all = Array.from({ length: 600 }, (_, i) => flat(1000 + i, { images: [] }));
    shop = newShop({
      pages: { 1: all.slice(0, 250), 2: all.slice(250, 500), 3: all.slice(500) },
    });
    const jobId = await start(S);
    await runAll(S, jobId, 600);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(600); // 300 old + 300 new
    const job = await inStore(S, () => getJob(S, jobId));
    expect(job.errorCode ?? null).toBe(null);
    expect(job.itemCounts).toMatchObject({ created: 300, skipped: 300 });
  }, 240_000);
});

// ---- N3: the subrequests a chunk really makes (measured on workerd), against the Workflow limit of 10,000 per instance -----------
/** Counts what the platform counts as a subrequest: every fetch, every Durable Object stub call, every D1 statement execution. */
const subreq = { binding: 0 };
const D1_TERMINAL = new Set(['run', 'first', 'all', 'raw']);
const countedStatement = (st: object): object =>
  new Proxy(st, {
    get(t, k) {
      const v = (t as Record<string | symbol, unknown>)[k];
      if (typeof v !== 'function') return v;
      return (...a: unknown[]) => {
        const r = (v as (...x: unknown[]) => unknown).apply(t, a);
        if (k === 'bind') return countedStatement(r as object);
        if (D1_TERMINAL.has(String(k))) subreq.binding++;
        return r;
      };
    },
  });
const countedBindings = () =>
  new Proxy(e as unknown as CfBindings, {
    get(t, k) {
      const v = (t as never as Record<string | symbol, unknown>)[k];
      if (k === 'STORE_DO')
        return {
          idFromName: (n: string) => e.STORE_DO.idFromName(n),
          get: (id: DurableObjectId) =>
            new Proxy(e.STORE_DO.get(id), {
              get(stub, kk) {
                const f = (stub as never as Record<string | symbol, unknown>)[kk];
                if (typeof f !== 'function' || kk === 'then') return f;
                return (...a: unknown[]) => {
                  subreq.binding++;
                  return (stub as never as Record<string, (...x: unknown[]) => unknown>)[
                    String(kk)
                  ](...a);
                };
              },
            }),
        };
      if (k === 'PLATFORM_DB')
        return new Proxy(e.PLATFORM_DB, {
          get(d, kk) {
            const f = (d as never as Record<string | symbol, unknown>)[kk];
            if (typeof f !== 'function') return f;
            return (...a: unknown[]) => {
              const r = (f as (...x: unknown[]) => unknown).apply(d, a);
              if (kk === 'prepare') return countedStatement(r as object);
              if (kk === 'batch' || kk === 'exec') subreq.binding++;
              return r;
            };
          },
        });
      return v;
    },
  });
/** Subrequests of a whole run of `S` over the current `shop`: fetches (source + images + storage) plus binding calls. */
async function measuredRun(S: string) {
  const jobId = await start(S);
  subreq.binding = 0;
  calls.shop.length = calls.image.length = calls.s3.length = calls.other.length = 0;
  setCfBindings(countedBindings());
  let chunks = 0;
  const perChunk: number[] = [];
  let reported = 0;
  try {
    for (;;) {
      const before =
        subreq.binding +
        calls.shop.length +
        calls.image.length +
        calls.s3.length +
        calls.other.length;
      const r = await inStore(S, () => runImportChunk(S, jobId));
      chunks++;
      perChunk.push(
        subreq.binding +
          calls.shop.length +
          calls.image.length +
          calls.s3.length +
          calls.other.length -
          before
      );
      reported += r.done ? REQS_PER_CHUNK : (r.requests ?? 0);
      if (r.done) break;
    }
  } finally {
    setCfBindings(e as unknown as CfBindings);
  }
  return {
    chunks,
    total:
      subreq.binding +
      calls.shop.length +
      calls.image.length +
      calls.s3.length +
      calls.other.length,
    net: calls.shop.length + calls.image.length + calls.s3.length + calls.other.length,
    binding: subreq.binding,
    max: Math.max(...perChunk),
    reported,
  };
}

/** A valid EAN-13 for n (the check digit computed). */
const ean13 = (n: number) => {
  const b = String(622000000000 + n);
  const sum = [...b].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0);
  return b + ((10 - (sum % 10)) % 10);
};
describe('N3: what a run costs in subrequests, and the hand-over to a fresh instance', () => {
  it('measured on workerd: a real run never costs more than it reports (per product and per image, margins included)', async () => {
    const scenarios: Array<[string, unknown[]]> = [
      ['five flat, 0 images', Array.from({ length: 5 }, (_, i) => flat(1 + i, { images: [] }))],
      [
        'five flat, 10 images',
        Array.from({ length: 5 }, (_, i) =>
          flat(21 + i, { images: Array.from({ length: 10 }, (_, n) => img(21 + i, n + 1)) })
        ),
      ],
      ['five sized (3 variants), 2 images', Array.from({ length: 5 }, (_, i) => product(31 + i))],
      [
        // every size carries its own picture: five images to copy per product, two of them from the variants
        'five sized, a picture on each size',
        Array.from({ length: 5 }, (_, i) =>
          product(41 + i, {
            variants: ['S', 'M', 'L'].map((s, n) => ({
              id: (41 + i) * 10 + n,
              option1: s,
              sku: '',
              price: '500.00',
              compare_at_price: null,
              grams: 0,
              available: true,
              featured_image: {
                id: 90000 + i * 10 + n,
                src: `https://cdn.fake-shop.example/v${41 + i}-${n}.png`,
                position: n + 1,
              },
            })),
          })
        ),
      ],
      [
        'one at the platform maxima: 100 variants, 30 images',
        [
          product(9, {
            options: [
              { name: 'Color', position: 1, values: ['A0', 'A1', 'A2', 'A3', 'A4'] },
              { name: 'Size', position: 2, values: ['B0', 'B1', 'B2', 'B3', 'B4'] },
              { name: 'Fit', position: 3, values: ['C0', 'C1', 'C2', 'C3'] },
            ],
            variants: Array.from({ length: 100 }, (_, n) => ({
              id: 9000 + n,
              option1: `A${n % 5}`,
              option2: `B${Math.floor(n / 5) % 5}`,
              option3: `C${Math.floor(n / 25)}`,
              sku: `V-${n}`,
              price: '10.00',
              available: true,
            })),
            images: Array.from({ length: 30 }, (_, n) => img(9, n + 1)),
          }),
        ],
      ],
      [
        // every variant carries a free barcode (valid EAN-13) and the product 30 new tags: each costs calls of its own
        'one with 100 barcoded variants and 30 tags',
        [
          product(8, {
            images: [],
            tags: Array.from({ length: 30 }, (_, n) => `tag${n}`),
            options: [
              {
                name: 'Color',
                position: 1,
                values: Array.from({ length: 100 }, (_, n) => `C${n}`),
              },
            ],
            variants: Array.from({ length: 100 }, (_, n) => ({
              id: 8000 + n,
              option1: `C${n}`,
              sku: '',
              barcode: ean13(n),
              price: '10.00',
              available: true,
            })),
          }),
        ],
      ],
    ];
    const seen: Record<string, unknown> = {};
    for (const [i, [label, products]] of scenarios.entries()) {
      const S = U(70 + i);
      await liveStore(S);
      shop = newShop({ pages: { 1: products } });
      const m = await measuredRun(S);
      seen[label] = m;
      // the estimate the handover works from is never below what the platform counted
      expect(m.reported, `${label}: ${JSON.stringify(m)}`).toBeGreaterThanOrEqual(m.total);
    }
    // the worst step (its call budget, then one product with 40 images, 101 barcodes and 30 tags) plus the budget at which an
    // instance hands over stays far inside 10,000
    const worstStep = WORST_STEP_REQS;
    // ... even when that worst step is retried once by the Workflow (a retry makes its calls again; the counter never saw them)
    expect(HANDOVER.requests + 2 * worstStep).toBeLessThan(10_000 * 0.9);
  }, 180_000);

  // ---- the hand-over --------------------------------------------------------------------------------------------------------
  const startedFor = (jobId: string) =>
    (sent as Array<{ name: string; data: { jobId: string } }>).filter(
      ev => ev.name === 'shopify-import/started' && ev.data.jobId === jobId
    );
  /** A stand-in for the Workflow step: runs the function, JSON round-trips the result, retries once; optionally dies right after `continue` sent its event. */
  const fakeStep = (opts: { crashAfterContinueOnce?: boolean } = {}) => {
    let crashed = false;
    const ran: string[] = [];
    return {
      ran,
      step: {
        run: async (id: string, fn: () => unknown) => {
          ran.push(id);
          for (let attempt = 0; ; attempt++) {
            try {
              const r = await fn();
              if (id === 'continue' && opts.crashAfterContinueOnce && !crashed) {
                crashed = true;
                throw new Error('crash right after the hand-over event was sent');
              }
              return JSON.parse(JSON.stringify(r ?? null));
            } catch (err) {
              if (attempt >= 1) throw err;
            }
          }
        },
        sleep: async () => undefined,
        sleepUntil: async () => undefined,
        sendEvent: async () => ({}),
      },
    };
  };
  const instance = (S: string, jobId: string, step: ReturnType<typeof fakeStep>['step']) =>
    shopifyImportRun.handler({
      event: { name: 'shopify-import/started', data: { jobId, storeId: S } },
      step: step as never,
      runId: 'run',
      attempt: 0,
    } as never) as Promise<{ chunks: number; continued?: boolean }>;
  /** Run every hand-over event that was sent for the job, one instance after the other (the concurrency key of 1). */
  const cursorOf = async (S: string) =>
    JSON.parse(
      (await sql<{ cursor: string }>(S, 'SELECT cursor FROM shopify_import_jobs'))[0].cursor
    ) as { n: number; bytes: number; reqs: number };
  const eightProducts = () =>
    Array.from({ length: 8 }, (_, i) =>
      flat(100 + i, { images: [img(100 + i, 1), img(100 + i, 2)] })
    );

  it('an instance hands over after the fixed number of steps; counters, claims and the byte budget survive and the import completes once', async () => {
    const S = U(80);
    await liveStore(S);
    shop = newShop({ pages: { 1: eightProducts() } });
    // products only: this test pins the products' own hand-over (collections and pages have their own tests)
    const jobId = await start(S, undefined, { collections: false, pages: false });
    const before = HANDOVER.chunks;
    HANDOVER.chunks = 2;
    try {
      const first = await instance(S, jobId, fakeStep().step);
      expect(first).toEqual({ chunks: 2, continued: true });
      const mid = await cursorOf(S);
      expect(mid.n).toBe(6); // 2 steps x 3 products, written to the job row
      expect(mid.bytes).toBe(6 * 2 * 70);
      expect(mid.reqs).toBeGreaterThan(0);
      expect(
        await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
      ).toBe(0);
      expect(startedFor(jobId).length).toBe(2); // the start event + the hand-over event
      await instance(S, jobId, fakeStep().step); // the fresh instance picks up the cursor
    } finally {
      HANDOVER.chunks = before;
    }
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(8);
    const end = await cursorOf(S);
    expect(end.n).toBe(8);
    expect(end.bytes).toBe(8 * 2 * 70); // cumulative across the hand-over, never reset
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({ status: 'review' });
  });

  it('a cancel that arrives at the hand-over stops the run in the fresh instance', async () => {
    const S = U(81);
    await liveStore(S);
    shop = newShop({ pages: { 1: eightProducts() } });
    const jobId = await start(S);
    const before = HANDOVER.chunks;
    HANDOVER.chunks = 1;
    try {
      expect(await instance(S, jobId, fakeStep().step)).toEqual({ chunks: 1, continued: true });
      await inStore(S, () => cancelJob(S, jobId));
      expect(await instance(S, jobId, fakeStep().step)).toEqual({ chunks: 1 });
    } finally {
      HANDOVER.chunks = before;
    }
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(3); // only the first step's products
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({ status: 'cancelled' });
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
  });

  it('a crash exactly at the hand-over neither stops nor doubles the import (the event is sent twice, both run)', async () => {
    const S = U(82);
    await liveStore(S);
    shop = newShop({ pages: { 1: eightProducts() } });
    const jobId = await start(S);
    const before = HANDOVER.chunks;
    HANDOVER.chunks = 2;
    try {
      // the step that sends the hand-over event dies AFTER the send, the Workflow retries it: a second identical event
      const fs = fakeStep({ crashAfterContinueOnce: true });
      expect(await instance(S, jobId, fs.step)).toMatchObject({ continued: true });
      expect(startedFor(jobId).length).toBe(3); // start + the event sent twice
      // both queued events run, one after the other
      for (let i = 0; i < 2; i++) await instance(S, jobId, fakeStep().step);
    } finally {
      HANDOVER.chunks = before;
    }
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(8); // NOT 16, NOT 6
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE kind='product' AND status = 'created'"
      )
    ).toBe(8);
    expect((await cursorOf(S)).bytes).toBe(8 * 2 * 70);
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({ status: 'review' });
  });

  it('a step stops taking new products once its time budget is spent (one product at least), the next step goes on', async () => {
    const S = U(83);
    await liveStore(S);
    shop = newShop({ pages: { 1: eightProducts().slice(0, 3) } });
    const jobId = await start(S);
    expect(await inStore(S, () => runImportChunk(S, jobId, { stepBudgetMs: 0 }))).toMatchObject({
      done: false,
    });
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1); // not 3
    await inStore(S, () => runImportChunk(S, jobId, { stepBudgetMs: 0 }));
    await inStore(S, () => runImportChunk(S, jobId, { stepBudgetMs: 0 }));
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(3);
    await runAll(S, jobId);
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({ status: 'review' });
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(3);
  });
});

describe('two stores in ONE Durable Object: only the storeId in the query keeps them apart', () => {
  // Every other test gives each store its own Durable Object, where a missing `storeId` filter cannot show. Here the rows of store B
  // are written INTO store A's object, so the filter is the only thing between them. Removing it from requireJob (reads), from
  // failJob's update (writes without a read in front) or from the stale sweep turns a case below red.
  it('store A cannot read, list, cancel, fail, run or sweep the jobs and items of store B that live in the same object', async () => {
    const A = U(90);
    const Bid = U(91);
    await liveStore(A);
    await runInDurableObject(stubFor(A), (_i, st) => {
      st.storage.sql.exec(
        `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Other', ?, 'owner-b')`,
        Bid,
        Bid
      );
      const stale = Date.now() - 40 * 60_000;
      st.storage.sql.exec(
        `INSERT INTO shopify_import_jobs (id, store_id, status, source_url, source_host, source_shop_id, ownership_confirmed_at, created_at, updated_at) VALUES ('b-job', ?, 'importing', 'https://x.test', 'x.test', '9', 1, ?, ?)`,
        Bid,
        stale,
        stale
      );
      st.storage.sql.exec(
        `INSERT INTO shopify_import_items (id, job_id, store_id, source_shop_id, kind, source_id, status, r2_keys, flags) VALUES ('b-item', 'b-job', ?, '9', 'product', '1', 'created', '[]', '[]')`,
        Bid
      );
    });
    shop = newShop({ pages: { 1: [flat(1)] } });
    const aJob = await start(A); // A has a running job of its own
    const bState = () =>
      sql<{ status: string; error_code: string | null }>(
        A,
        "SELECT status, error_code FROM shopify_import_jobs WHERE id = 'b-job'"
      );
    const bItems = () =>
      one(
        A,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE id = 'b-item' AND status = 'created'"
      );

    await expect(inStore(A, () => getJob(A, 'b-job'))).rejects.toMatchObject({ statusCode: 404 });
    await expect(inStore(A, () => listItems(A, 'b-job', {}))).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(inStore(A, () => cancelJob(A, 'b-job'))).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(await inStore(A, () => runImportChunk(A, 'b-job'))).toEqual({ done: true });
    await inStore(A, () => failJob(A, 'b-job', 'X')); // a write with no read in front of it
    // the read-side sweep of A (getJob of A's own job) must not fail B's stale job
    await sql(
      A,
      `UPDATE shopify_import_jobs SET updated_at = ${Date.now() - 31 * 60_000} WHERE id = '${aJob}'`
    );
    await inStore(A, () => getJob(A, aJob));
    expect((await inStore(A, () => getJob(A, aJob))).status).toBe('failed'); // A's own stale job WAS swept
    expect(await bState()).toEqual([{ status: 'importing', error_code: null }]); // B's job is exactly as it was
    expect(await bItems()).toBe(1);
  });
});

describe('review round: the caps hold for skipped products and across hand-overs, a finish settles its claims', () => {
  it('a feed where EVERY product is skipped by the mapper still ends at the per-import cap (and does not read the rest of the feed)', async () => {
    const S = U(92);
    await liveStore(S);
    // a price the mapper cannot read: it skips every one of them (the feed itself is valid)
    const bad = Array.from({ length: 800 }, (_, i) =>
      flat(7000 + i, {
        images: [],
        variants: [{ id: 7000 + i, option1: 'Default Title', price: 'abc', available: true }],
      })
    );
    shop = newShop({
      pages: {
        1: bad.slice(0, 250),
        2: bad.slice(250, 500),
        3: bad.slice(500, 750),
        4: bad.slice(750),
      },
    });
    const jobId = await start(S);
    await runAll(S, jobId, 400);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(0);
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE kind = 'product' AND status = 'skipped'"
      )
    ).toBe(500);
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({
      status: 'review',
      errorCode: 'PRODUCT_CAP',
    });
    expect(calls.shop.some(c => c.includes('page=4'))).toBe(false);
  }, 180_000);

  it('the step count is kept in the job row: a hand-over does not reset the whole-run limit', async () => {
    const S = U(93);
    await liveStore(S);
    shop = newShop({
      pages: { 1: Array.from({ length: 8 }, (_, i) => flat(200 + i, { images: [] })) },
    });
    const jobId = await start(S);
    const before = HANDOVER.chunks;
    HANDOVER.chunks = 1;
    try {
      // instance 1 runs ONE step and hands over; the step it took is on the job row
      const step = {
        run: async (_id: string, fn: () => unknown) =>
          JSON.parse(JSON.stringify((await fn()) ?? null)),
        sleep: async () => undefined,
        sleepUntil: async () => undefined,
        sendEvent: async () => ({}),
      };
      const first = await shopifyImportRun.handler({
        event: { name: 'shopify-import/started', data: { jobId, storeId: S } },
        step: step as never,
        runId: 'run',
        attempt: 0,
      } as never);
      expect(first).toEqual({ chunks: 1, continued: true });
    } finally {
      HANDOVER.chunks = before;
    }
    expect(
      JSON.parse(
        (await sql<{ cursor: string }>(S, 'SELECT cursor FROM shopify_import_jobs'))[0].cursor
      ).steps
    ).toBe(1);
    // the fresh instance counts on from 1: with a limit of 2 steps its first step (2nd overall) runs, its second (3rd) hits RUN_CAP
    expect(await inStore(S, () => runImportChunk(S, jobId, { maxSteps: 2 }))).toMatchObject({
      done: false,
    });
    expect(await inStore(S, () => runImportChunk(S, jobId, { maxSteps: 2 }))).toEqual({
      done: true,
    });
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({
      status: 'failed',
      errorCode: 'RUN_CAP',
    });
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(6); // two steps of three: what was imported stays
  });

  it('a normal finish settles a claim nobody came back to: no pending row, no orphan draft', async () => {
    const S = U(94);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] } });
    const jobId = await start(S);
    await armBeforeVariants(S); // stopped before the variants write: the draft is the importer's alone
    await expect(inStore(S, () => runImportChunk(S, jobId))).rejects.toThrow(/injected crash/);
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(1);
    // the product left the source before the retry: the run never comes back to it and finishes on the rest
    shop = newShop({ pages: { 1: [flat(2)] } });
    await disarm(S);
    await runAll(S, jobId);
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({ status: 'review' });
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1); // only product 2; the half-made draft of 1 is gone
  });
});

describe('what the importer writes on a store that has a warehouse (the untouched check depends on it)', () => {
  it('an import writes no stock history and no warehouse stock, so an untouched draft with NO images is removed', async () => {
    const S = U(95);
    await liveStore(S);
    await sql(
      S,
      `INSERT INTO warehouses (id, store_id, name, code, is_default) VALUES ('wh-1', '${S}', 'Main', 'MAIN', 1)`
    );
    shop = newShop({ pages: { 1: [flat(1, { images: [] }), product(2, { images: [] })] } });
    const jobId = await start(S);
    await runAll(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(2);
    expect(await one(S, 'SELECT COUNT(*) n FROM inventory_history')).toBe(0);
    expect(await one(S, 'SELECT COUNT(*) n FROM warehouse_stock')).toBe(0);
    // the same shape, stopped before its variants write and cancelled: zero images on the claim (`url notIn []`), still removed
    const T = U(96);
    await liveStore(T);
    await sql(
      T,
      `INSERT INTO warehouses (id, store_id, name, code, is_default) VALUES ('wh-2', '${T}', 'Main', 'MAIN', 1)`
    );
    shop = newShop({ pages: { 1: [flat(3, { images: [] })] } });
    const j2 = await start(T);
    await armBeforeVariants(T);
    await expect(inStore(T, () => runImportChunk(T, j2))).rejects.toThrow(/injected crash/);
    await disarm(T);
    await inStore(T, () => cancelJob(T, j2));
    await inStore(T, () => runImportChunk(T, j2));
    expect(await one(T, 'SELECT COUNT(*) n FROM products')).toBe(0);
    expect(
      await one(T, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
  });
});

describe('N1 again: the other replay order, and one active job after a restore', () => {
  it('ids that sort like the age (oldest first) restore too, and a second active job is refused on the restored store', async () => {
    const SRC = U(97);
    const DST = U(98);
    await liveStore(SRC);
    const T = Date.UTC(2026, 0, 1);
    const H = 3_600_000;
    const jobs = [
      ['j-1', T, 'done'],
      ['j-2', T + 30 * H, 'done'],
      ['j-3', T + 60 * H, 'review'],
      ['j-4', T + 90 * H, 'cancelled'],
      ['j-5', T + 120 * H, 'failed'],
      ['j-6', T + 150 * H, 'importing'],
    ] as const;
    for (const [id, at, status] of jobs)
      await sql(
        SRC,
        `INSERT INTO shopify_import_jobs (id, store_id, status, source_url, source_host, source_shop_id, ownership_confirmed_at, created_at, updated_at) VALUES ('${id}', '${SRC}', '${status}', 'https://x.test', 'x.test', '1', 1, ${at}, ${at})`
      );
    const src = e.STORE_DO.get(e.STORE_DO.idFromName(SRC));
    const m = (await runInDurableObject(src, (d: StoreDO) =>
      d.backupNow(SRC, { snapshotRows: 10, partRows: 25 })
    )) as { takenAt: string };
    const res = await e.STORE_DO.get(e.STORE_DO.idFromName(DST)).restoreFrom(
      SRC,
      m.takenAt.slice(0, 10)
    );
    if (res.ok) expect(Object.entries(res.data).filter(([, t]) => !t.ok)).toEqual([]);
    expect(await one(DST, 'SELECT COUNT(*) n FROM shopify_import_jobs')).toBe(6);
    // the one-active rule is a database rule: it survives the restore
    await expect(
      sql(
        DST,
        `INSERT INTO shopify_import_jobs (id, store_id, status, source_url, source_host, source_shop_id, ownership_confirmed_at, created_at, updated_at) VALUES ('j-7', '${SRC}', 'queued', 'https://x.test', 'x.test', '1', 1, ${T + 160 * H}, ${T + 160 * H})`
      )
    ).rejects.toThrow(/UNIQUE|SHOPIFY_IMPORT/i);
  });
});

// ---- review round 3: ONE clean-up rule -----------------------------------------------------------------------------------------
// A draft the importer alone made and that has not reached the variants write may be deleted, and only when untouched. From the
// variants write on it is kept, marked INCOMPLETE_IMPORT. A delete that fails means kept. A later import skips what was kept.
const V = (n: number) => `5b000000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`;
/**
 * A crash AFTER the first stamp and BEFORE the variants write (the tags are looked up before the create now, so no step of the
 * importer runs between them any more). Three faults in the real database: the variants insert aborts, the draft delete of the
 * clean-up aborts (so it is kept, not removed), and the clean-up's own claim update aborts: the error escapes the step, the claim
 * stays pending and stamped, the draft stays whole with no variant. Exactly the state of a worker that died there.
 */
const armBeforeVariants = async (S: string) => {
  await sql(S, 'CREATE TABLE IF NOT EXISTS crash_flag (armed INTEGER)');
  await sql(S, 'DELETE FROM crash_flag');
  await sql(S, 'INSERT INTO crash_flag VALUES (1)');
  await sql(
    S,
    // the variants write starts with an UPDATE of the product row (a flat product has no variant rows to insert)
    `CREATE TRIGGER IF NOT EXISTS crash_no_variants BEFORE UPDATE ON products
     WHEN (SELECT armed FROM crash_flag) = 1
     BEGIN SELECT RAISE(ABORT, 'variants refused'); END`
  );
  await sql(
    S,
    `CREATE TRIGGER IF NOT EXISTS crash_no_delete BEFORE DELETE ON products
     WHEN (SELECT armed FROM crash_flag) = 1
     BEGIN SELECT RAISE(ABORT, 'delete refused'); END`
  );
  await sql(
    S,
    `CREATE TRIGGER IF NOT EXISTS crash_before_variants BEFORE UPDATE ON shopify_import_items
     WHEN (SELECT armed FROM crash_flag) = 1 AND NEW.status IN ('created', 'failed')
     BEGIN SELECT RAISE(ABORT, 'injected crash'); END`
  );
};
const claimRows = (S: string) =>
  sql<{ status: string; reason_code: string | null; flags: string; entity_id: string | null }>(
    S,
    "SELECT status, reason_code, flags, entity_id FROM shopify_import_items WHERE kind = 'product'"
  );
const settleDead = async (S: string, jobId: string) => {
  await inStore(S, () => cancelJob(S, jobId));
  await inStore(S, () => runImportChunk(S, jobId));
};
async function stoppedBeforeVariants(S: string, p: unknown) {
  await liveStore(S);
  shop = newShop({ pages: { 1: [p] } });
  const jobId = await start(S);
  await armBeforeVariants(S);
  await expect(inStore(S, () => runImportChunk(S, jobId))).rejects.toThrow(/injected crash/);
  const pid = (await sql<{ id: string }>(S, 'SELECT id FROM products LIMIT 1'))[0].id;
  expect(await one(S, 'SELECT COUNT(*) n FROM product_variants')).toBe(0); // the variants write never ran
  await disarm(S);
  return { jobId, pid };
}
async function variantsWrittenNotClosed(S: string, p: unknown) {
  await liveStore(S);
  shop = newShop({ pages: { 1: [p] } });
  const jobId = await start(S);
  await armFlip(S);
  await expect(inStore(S, () => runImportChunk(S, jobId))).rejects.toThrow(/injected crash/);
  const pid = (await sql<{ id: string }>(S, 'SELECT id FROM products LIMIT 1'))[0].id;
  // the variants write is done and marked; only the closing of the claim was lost
  expect((await claimRows(S))[0]).toMatchObject({
    status: 'pending',
    reason_code: 'VARIANTS_WRITTEN',
  });
  await disarm(S);
  return { jobId, pid };
}
/** A later import of the same shop: the kept draft is skipped, never created a second time. */
async function importAgain(S: string) {
  await sql(S, "UPDATE shopify_import_jobs SET status = 'done' WHERE status NOT IN ('done')");
  const second = await start(S);
  await runAll(S, second);
  return sql<{ reason_code: string }>(
    S,
    `SELECT reason_code FROM shopify_import_items WHERE job_id = '${second}' AND kind = 'product'`
  );
}
const mineProduct = (S: string) =>
  sql(
    S,
    `INSERT INTO products (id, store_id, name, slug, price, status) VALUES ('mine-1', '${S}', 'Mine', 'mine-1', 100, 'active')`
  );

let relationCase = 0;
describe('review round 3 F1: one rule, the relations come from the schema', () => {
  it('a draft that stopped before the variants write and is untouched is removed (the rule does not keep everything)', async () => {
    const S = V(1);
    const { jobId, pid } = await stoppedBeforeVariants(S, product(1));
    await settleDead(S, jobId);
    expect(await one(S, `SELECT COUNT(*) n FROM products WHERE id = '${pid}'`)).toBe(0);
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
  });

  it.each([
    [
      'a related product (recommendation service)',
      async (S: string, pid: string) => {
        await mineProduct(S);
        await inStore(S, () =>
          recommendationService.addRelation(S, pid, { targetProductId: 'mine-1', type: 'related' })
        );
        expect(await one(S, 'SELECT COUNT(*) n FROM product_relations')).toBe(1);
      },
    ],
    [
      'a reorder rule',
      async (S: string, pid: string) => {
        await inStore(S, () =>
          createReorderRule(S, { productId: pid, minQty: 2, reorderQty: 5 } as never)
        );
        expect(await one(S, 'SELECT COUNT(*) n FROM reorder_rules')).toBe(1);
      },
    ],
    [
      'a 3D model',
      async (S: string, pid: string) => {
        await inStore(S, () =>
          upsertModel(S, pid, {
            modelUrl: 'https://media.test/m.glb',
            modelBytes: 1,
            materials: [],
            gltfVariants: [],
            stats: {} as never,
          })
        );
        expect(await one(S, 'SELECT COUNT(*) n FROM product_models')).toBe(1);
      },
    ],
  ])(
    '%s on a draft that stopped before the variants write keeps it (updated_at never moved)',
    async (_n, edit) => {
      const S = V(30 + relationCase++);
      const { jobId, pid } = await stoppedBeforeVariants(S, product(1));
      await edit(S, pid);
      await settleDead(S, jobId);
      expect(await one(S, `SELECT COUNT(*) n FROM products WHERE id = '${pid}'`)).toBe(1);
      expect(await claimRows(S)).toEqual([
        expect.objectContaining({ status: 'created', entity_id: pid }),
      ]);
      expect((await importAgain(S)).map(r => r.reason_code)).toEqual(['ALREADY_IMPORTED']);
      expect(await one(S, "SELECT COUNT(*) n FROM products WHERE id != 'mine-1'")).toBe(1);
    }
  );

  it('a draft whose variants are written is KEPT once, marked incomplete, even untouched; a later import skips it', async () => {
    const S = V(2);
    const { jobId, pid } = await variantsWrittenNotClosed(S, product(1));
    await settleDead(S, jobId);
    expect(await one(S, `SELECT COUNT(*) n FROM products WHERE id = '${pid}'`)).toBe(1);
    const [c] = await claimRows(S);
    expect(c.status).toBe('created');
    expect(c.flags).toContain('INCOMPLETE_IMPORT');
    expect((await importAgain(S)).map(r => r.reason_code)).toEqual(['ALREADY_IMPORTED']);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1);
  });

  it('an Arabic option name typed on a complete draft (an option row has no updated_at) is not lost', async () => {
    const S = V(3);
    const { jobId, pid } = await variantsWrittenNotClosed(S, product(1));
    const o = (await sql<{ id: string }>(S, 'SELECT id FROM product_options LIMIT 1'))[0];
    await inStore(S, () => VariantService.updateOption(S, pid, o.id, { nameAr: 'المقاس' }));
    await settleDead(S, jobId);
    expect(await one(S, `SELECT COUNT(*) n FROM products WHERE id = '${pid}'`)).toBe(1);
    expect(
      (
        await sql<{ name_ar: string }>(
          S,
          `SELECT name_ar FROM product_options WHERE id = '${o.id}'`
        )
      )[0].name_ar
    ).toBe('المقاس');
  });

  it('a tag swapped for another (same count) on a complete draft is not lost', async () => {
    const S = V(4);
    // a single-variant product: no variant row carries a timestamp that could give the edit away
    const { jobId, pid } = await variantsWrittenNotClosed(S, flat(1));
    await sql(S, `INSERT INTO tags (id, store_id, name) VALUES ('t-mine', '${S}', 'mine')`);
    await sql(S, `DELETE FROM product_tags WHERE product_id = '${pid}'`);
    await sql(S, `INSERT INTO product_tags (product_id, tag_id) VALUES ('${pid}', 't-mine')`);
    await settleDead(S, jobId);
    expect(await one(S, `SELECT COUNT(*) n FROM product_tags WHERE tag_id = 't-mine'`)).toBe(1);
    expect(await one(S, `SELECT COUNT(*) n FROM products WHERE id = '${pid}'`)).toBe(1);
  });

  it('a retried step settles a complete draft once: no second product, the claim says incomplete', async () => {
    const S = V(5);
    const { jobId } = await variantsWrittenNotClosed(S, product(1));
    await runAll(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1);
    expect((await claimRows(S))[0].flags).toContain('INCOMPLETE_IMPORT');
  });
});

describe('review round 3 F2: a draft that cannot be deleted never blocks the next import', () => {
  it('a stock-count line (RESTRICT) on a draft: kept, the claim is closed, the next import runs and skips it', async () => {
    const S = V(6);
    const { jobId, pid } = await stoppedBeforeVariants(S, product(1));
    await sql(S, `INSERT INTO count_sessions (id, store_id, status) VALUES ('cs', '${S}', 'open')`);
    await sql(
      S,
      `INSERT INTO count_lines (id, session_id, product_id, counted_qty, system_qty, variance) VALUES ('cl', 'cs', '${pid}', 0, 0, 0)`
    );
    await settleDead(S, jobId);
    expect(await one(S, `SELECT COUNT(*) n FROM products WHERE id = '${pid}'`)).toBe(1);
    expect(
      await one(S, "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'pending'")
    ).toBe(0);
    expect((await importAgain(S)).map(r => r.reason_code)).toEqual(['ALREADY_IMPORTED']);
  });

  it('a delete that FAILS in the database means kept: no throw, no pending claim, no duplicate', async () => {
    const S = V(7);
    const { jobId, pid } = await stoppedBeforeVariants(S, product(1));
    await sql(S, 'CREATE TABLE IF NOT EXISTS del_flag (armed INTEGER)');
    await sql(S, 'DELETE FROM del_flag');
    await sql(S, 'INSERT INTO del_flag VALUES (1)');
    await sql(
      S,
      `CREATE TRIGGER IF NOT EXISTS no_product_delete BEFORE DELETE ON products
       WHEN (SELECT armed FROM del_flag) = 1
       BEGIN SELECT RAISE(ABORT, 'injected delete failure'); END`
    );
    await settleDead(S, jobId); // must not throw
    expect(await one(S, `SELECT COUNT(*) n FROM products WHERE id = '${pid}'`)).toBe(1);
    expect(await claimRows(S)).toEqual([
      expect.objectContaining({ status: 'created', entity_id: pid }),
    ]);
    expect((await importAgain(S)).map(r => r.reason_code)).toEqual(['ALREADY_IMPORTED']);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1);
  });
});

describe('review round 3 F4: the failure path follows the same rule', () => {
  const noVariants = (S: string) =>
    sql(
      S,
      "CREATE TRIGGER IF NOT EXISTS no_variants BEFORE INSERT ON product_variants BEGIN SELECT RAISE(ABORT, 'injected'); END"
    );
  it('a variants write that fails on an untouched draft removes it and says VARIANTS_FAILED', async () => {
    const S = V(8);
    await liveStore(S);
    shop = newShop({ pages: { 1: [product(1)] } });
    const jobId = await start(S);
    await noVariants(S);
    await runAll(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(0);
    expect(await claimRows(S)).toEqual([
      expect.objectContaining({
        status: 'failed',
        reason_code: 'VARIANTS_FAILED',
        entity_id: null,
      }),
    ]);
    expect((await e.MEDIA_BUCKET.list({ prefix: `stores/${S}/products/` })).objects.length).toBe(0);
  });

  it('a draft the merchant renamed between the create and a failing variants write is kept', async () => {
    const S = V(9);
    await liveStore(S);
    shop = newShop({ pages: { 1: [product(1)] } });
    const jobId = await start(S);
    await sql(
      S,
      `CREATE TRIGGER merchant_edit AFTER UPDATE ON shopify_import_items WHEN NEW.reason_code LIKE 'stamp:%'
       BEGIN UPDATE products SET name = 'My own title', updated_at = updated_at + 5000; END`
    );
    await noVariants(S);
    await runAll(S, jobId);
    expect(await sql(S, 'SELECT name FROM products')).toEqual([{ name: 'My own title' }]);
    expect((await claimRows(S))[0].status).toBe('created');
  });
});

describe('review round 3 F3: settling a claim asks the merchant store only', () => {
  it('the calls to settle one claim do not grow with the number of stores on the platform', async () => {
    const cost: number[] = [];
    for (const [i, extra] of [0, 6].entries()) {
      for (let n = 0; n < extra; n++) await liveStore(V(60 + n));
      const S = V(20 + i);
      const { jobId } = await stoppedBeforeVariants(S, product(1)); // 2 images on the claim
      await inStore(S, () => cancelJob(S, jobId));
      subreq.binding = 0;
      setCfBindings(countedBindings());
      try {
        await inStore(S, () => runImportChunk(S, jobId));
      } finally {
        setCfBindings(e as unknown as CfBindings);
      }
      expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(0); // it really removed the draft and its files
      cost.push(subreq.binding);
    }
    expect(cost[1]).toBe(cost[0]);
  });

  it('the claim is closed before the files are removed', async () => {
    const S = V(24);
    const { jobId } = await stoppedBeforeVariants(S, product(1));
    await inStore(S, () => cancelJob(S, jobId));
    // the first storage delete finds the claim already closed (failed, no keys left to retry)
    let seenAtFirstDelete: unknown = null;
    const realF = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input as never, init);
      if (req.method === 'DELETE' && seenAtFirstDelete === null)
        seenAtFirstDelete = await claimRows(S);
      return realF(input as never, init);
    }) as typeof fetch;
    try {
      await inStore(S, () => runImportChunk(S, jobId));
    } finally {
      globalThis.fetch = realF;
    }
    expect(seenAtFirstDelete).toEqual([expect.objectContaining({ status: 'failed' })]);
  });
});

describe('review round 3 F6: a job has a wall-clock limit', () => {
  it('a job started more than 24 hours ago fails with RUN_TIME at its next step', async () => {
    const S = V(25);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] } });
    const jobId = await start(S);
    await inStore(S, () => runImportChunk(S, jobId)); // started
    await sql(S, `UPDATE shopify_import_jobs SET started_at = ${Date.now() - 25 * 3_600_000}`);
    await sql(
      S,
      "UPDATE shopify_import_jobs SET cursor = json_set(cursor, '$.offset', 0, '$.page', 1)"
    );
    expect(await inStore(S, () => runImportChunk(S, jobId))).toEqual({ done: true });
    const job = await inStore(S, () => getJob(S, jobId));
    expect(job.status).toBe('failed');
    expect(job.errorCode).toBe('RUN_TIME');
  });
});

describe('review round 3: storeId is in the product delete that goes to the store database', () => {
  it('every Product delete the importer sends names the store (real StoreDO, the RPC is read on the way)', async () => {
    const S = V(26);
    const { jobId } = await stoppedBeforeVariants(S, product(1));
    await inStore(S, () => cancelJob(S, jobId));
    const deletes: string[] = [];
    const spy = new Proxy(e as unknown as CfBindings, {
      get(t, k) {
        if (k !== 'STORE_DO') return (t as never as Record<string | symbol, unknown>)[k];
        return {
          idFromName: (n: string) => e.STORE_DO.idFromName(n),
          get: (id: DurableObjectId) =>
            new Proxy(e.STORE_DO.get(id), {
              get(stub, kk) {
                if (kk !== 'mutate') return (stub as never as Record<string | symbol, unknown>)[kk];
                return (...a: unknown[]) => {
                  const text = JSON.stringify(a[1]);
                  if (text.includes('"model":"Product"') && /"op":"delete/.test(text))
                    deletes.push(text);
                  return (
                    stub as never as { mutate: (...x: unknown[]) => Promise<unknown> }
                  ).mutate(...a);
                };
              },
            }),
        };
      },
    });
    setCfBindings(spy);
    try {
      await inStore(S, () => runImportChunk(S, jobId));
    } finally {
      setCfBindings(e as unknown as CfBindings);
    }
    expect(deletes.length).toBeGreaterThan(0);
    for (const d of deletes) expect(d).toContain(`"storeId":"${S}"`);
  });
});

describe('review round 3: the delete conditions on a draft that stopped before the variants write', () => {
  let n = 0;
  it.each([
    [
      'stock entered on the product (updated_at never moves)',
      async (S: string, pid: string) => {
        await inStore(S, () => InventoryService.setInventory(S, pid, 7, 'first count', 'user-1'));
      },
    ],
    [
      'a category',
      async (S: string, pid: string) => {
        await sql(
          S,
          `INSERT INTO categories (id, store_id, name, slug) VALUES ('cat-x', '${S}', 'Mine', 'mine')`
        );
        await sql(
          S,
          `INSERT INTO product_categories (product_id, category_id, position) VALUES ('${pid}', 'cat-x', 0)`
        );
      },
    ],
    [
      'an image the merchant added',
      async (S: string, pid: string) => {
        await sql(
          S,
          `INSERT INTO product_images (id, product_id, url, position, created_at) VALUES ('img-x', '${pid}', 'https://media.example/mine.png', 9, ${Date.now() + 5000})`
        );
      },
    ],
    [
      'a tag the merchant added',
      async (S: string, pid: string) => {
        await sql(S, `INSERT INTO tags (id, store_id, name) VALUES ('t-mine', '${S}', 'mine')`);
        await sql(S, `INSERT INTO product_tags (product_id, tag_id) VALUES ('${pid}', 't-mine')`);
      },
    ],
    [
      'a rename',
      async (S: string) => {
        await sql(S, "UPDATE products SET name = 'My own title', updated_at = updated_at + 5000");
      },
    ],
  ])('%s keeps the draft, marked incomplete', async (_name, edit) => {
    const S = V(41 + n++);
    const { jobId, pid } = await stoppedBeforeVariants(S, product(1));
    await edit(S, pid);
    await settleDead(S, jobId);
    expect(await one(S, `SELECT COUNT(*) n FROM products WHERE id = '${pid}'`)).toBe(1);
    const [c] = await claimRows(S);
    expect(c.status).toBe('created');
    expect(c.flags).toContain('INCOMPLETE_IMPORT');
  });
});

describe('review round 3 F5: a step has a call budget', () => {
  it('a step ends once its estimated calls are spent: two heavy products, then the next step takes the third', async () => {
    const S = V(50);
    await liveStore(S);
    const heavy = (id: number) =>
      product(id, { images: Array.from({ length: 30 }, (_, k) => img(id, k + 1)) });
    shop = newShop({ pages: { 1: [heavy(1), heavy(2), heavy(3)] } });
    const jobId = await start(S);
    const r = await inStore(S, () => runImportChunk(S, jobId));
    expect(r.done).toBe(false);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(2);
    await runAll(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(3);
  }, 120_000);
});

// ---- PR 3 on top of the new rules: every kept thing is marked, a publish leaves it alone, the limits hold in every phase -----------------
const W = (n: number) => `5c000000-0000-4000-8000-0000000003${String(n).padStart(2, '0')}`;
const insertItem = (
  S: string,
  jobId: string,
  id: string,
  kind: string,
  entity: string,
  flags: string,
  status = 'created'
) =>
  sql(
    S,
    `INSERT INTO shopify_import_items (id, job_id, store_id, source_shop_id, kind, source_id, status, entity_id, r2_keys, flags) VALUES (?, ?, ?, '424242', ?, ?, ?, ?, '[]', ?)`,
    id,
    jobId,
    S,
    kind,
    id,
    status,
    entity,
    flags
  );

describe('PR 3: a publish never publishes what the importer kept', () => {
  it('a draft marked INCOMPLETE_IMPORT (with or without KEPT_CHANGED) stays a draft and is reported; a clean one goes live', async () => {
    const S = W(1);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] } });
    const jobId = await start(S, undefined, { collections: false, pages: false });
    await runAll(S, jobId);
    for (const [id, flags] of [
      ['k1', '["INCOMPLETE_IMPORT","STOCK_UNKNOWN"]'],
      ['k2', '["KEPT_CHANGED","INCOMPLETE_IMPORT","STOCK_UNKNOWN"]'],
    ] as const) {
      await sql(
        S,
        `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, 1000, 5, 'draft')`,
        id,
        S,
        id,
        id
      );
      await insertItem(S, jobId, `i-${id}`, 'product', id, flags);
    }
    const r = await inStore(S, () =>
      publishImport(S, jobId, { acknowledgeCurrency: true, acknowledgeStock: true })
    );
    expect(r).toMatchObject({ published: 1, incomplete: 2 });
    expect(
      await one(S, "SELECT COUNT(*) n FROM products WHERE id IN ('k1','k2') AND status = 'draft'")
    ).toBe(2);
    expect(await one(S, "SELECT COUNT(*) n FROM products WHERE status = 'active'")).toBe(1);
  });

  it('a pick, an unfinished draft and an already published one together: only the clean picked draft goes live, the rest stay as they are', async () => {
    const S = W(30);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] } });
    const jobId = await start(S, undefined, { collections: false, pages: false });
    await runAll(S, jobId);
    for (const [id, flags] of [
      ['kept', '["INCOMPLETE_IMPORT","STOCK_UNKNOWN"]'],
      ['was-live', '["PUBLISHED"]'],
      ['clean', '[]'],
    ] as const) {
      await sql(
        S,
        `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, 1000, 5, 'draft')`,
        id,
        S,
        id,
        id
      );
      await insertItem(S, jobId, `i-${id}`, 'product', id, flags);
    }
    const publish = (o: object) =>
      inStore(S, () => publishImport(S, jobId, { acknowledgeCurrency: true, ...o }));
    const status = (id: string) =>
      sql<{ status: string }>(S, 'SELECT status FROM products WHERE id = ?', id).then(
        r => r[0].status
      );

    const r = await publish({
      itemIds: ['i-kept', 'i-was-live', 'i-clean'],
      acknowledgeStock: true,
    });
    expect(r).toMatchObject({ published: 1, incomplete: 1, remaining: 0 });
    expect(await status('clean')).toBe('active');
    expect(await status('kept')).toBe('draft');
    // hidden by the merchant after an earlier publish: a later publish never shows it again
    expect(await status('was-live')).toBe('draft');
    // the importer's own product was not picked
    expect(await one(S, "SELECT COUNT(*) n FROM products WHERE status = 'active'")).toBe(1);
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({ status: 'review' });
    // the picked one is now marked: picking it again publishes nothing
    expect(await publish({ itemIds: ['i-clean'], acknowledgeStock: true })).toMatchObject({
      published: 0,
    });
  });

  it('a collection or page the importer kept (a dead step left it) is marked INCOMPLETE_IMPORT, stays hidden and is reported', async () => {
    const S = W(2);
    await liveStore(S);
    shop = fullShop();
    const jobId = await start(S);
    await armCollectionCrash(S);
    let crashed = false;
    for (let i = 0; i < 40 && !crashed; i++) {
      try {
        if ((await inStore(S, () => runImportChunk(S, jobId))).done) break;
      } catch (err) {
        crashed = /injected crash/.test(String(err));
        if (!crashed) throw err;
      }
    }
    expect(crashed).toBe(true);
    await disarm(S);
    await runAll(S, jobId);
    // the category the dead step left was adopted by the retry: marked; the other one was made whole
    const flagged = await sql<{ flags: string }>(
      S,
      "SELECT flags FROM shopify_import_items WHERE kind = 'collection' AND status = 'created' ORDER BY flags"
    );
    expect(flagged.filter(f => f.flags.includes('INCOMPLETE_IMPORT'))).toHaveLength(1);
    // a page whose claim was left pending (cancel settles it): kept, marked
    await sql(
      S,
      `INSERT INTO store_pages (id, store_id, slug, title, content_blocks, is_published) VALUES ('pg-k', ?, 'kept-page', 'Kept', '[]', 0)`,
      S
    );
    await insertItem(S, jobId, 'i-pg', 'page', 'pg-k', '[]', 'pending');
    await sql(S, "UPDATE shopify_import_jobs SET status = 'cancelled'");
    await inStore(S, () => runImportChunk(S, jobId));
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE id = 'i-pg' AND status = 'created' AND flags LIKE '%INCOMPLETE_IMPORT%'"
      )
    ).toBe(1);
    const r = await inStore(S, () =>
      publishImport(S, jobId, { acknowledgeCurrency: true, acknowledgeStock: true })
    );
    expect(r).toMatchObject({ incompleteCollections: 1, incompletePages: 1 });
    expect(await one(S, 'SELECT COUNT(*) n FROM categories WHERE is_active = 1')).toBe(1);
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM store_pages WHERE slug = 'kept-page' AND is_published = 1"
      )
    ).toBe(0);
  }, 120_000);
});

describe('PR 3: the run limits hold in the collections and pages phases too', () => {
  it.each(['collections', 'pages'] as const)(
    'a job started more than 24 hours ago fails with RUN_TIME in the %s phase and writes nothing',
    async phase => {
      const S = W(phase === 'collections' ? 10 : 11);
      await liveStore(S);
      shop = fullShop();
      const jobId = await start(S);
      // run until the job has reached the phase
      for (let i = 0; i < 40; i++) {
        const cur = JSON.parse(
          (await sql<{ cursor: string }>(S, 'SELECT cursor FROM shopify_import_jobs'))[0].cursor
        ) as { phase?: string };
        if (cur.phase === phase) break;
        await inStore(S, () => runImportChunk(S, jobId));
      }
      const cats = await one(S, 'SELECT COUNT(*) n FROM categories');
      const pages = await one(S, 'SELECT COUNT(*) n FROM store_pages');
      await sql(S, `UPDATE shopify_import_jobs SET started_at = ${Date.now() - 25 * 3_600_000}`);
      expect(await inStore(S, () => runImportChunk(S, jobId))).toEqual({ done: true });
      const job = await inStore(S, () => getJob(S, jobId));
      expect(job).toMatchObject({ status: 'failed', errorCode: 'RUN_TIME' });
      expect(await one(S, 'SELECT COUNT(*) n FROM categories')).toBe(cats);
      expect(await one(S, 'SELECT COUNT(*) n FROM store_pages')).toBe(pages);
    },
    120_000
  );

  it('a collection or page step is one entity: its worst estimate is under the 900-call step limit, and every step reports at least the calls the platform counted', async () => {
    expect(WORST_EXTRA_STEP_REQS).toBeLessThan(900);
    const S = W(12);
    await liveStore(S);
    // a crowded slug: 40 categories already take "tops", "tops-2" ... so the slug search costs calls the flat estimate must cover
    await sql(
      S,
      `INSERT INTO categories (id, store_id, name, slug) VALUES ${Array.from({ length: 40 }, (_, n) => `('cc${n}', '${S}', 'c${n}', '${n === 0 ? 'tops' : `tops-${n + 1}`}')`).join(',')}`
    );
    shop = fullShop();
    const jobId = await start(S);
    setCfBindings(countedBindings());
    const worst = { counted: 0, reported: 0, over: [] as string[] };
    try {
      for (let i = 0; i < 60; i++) {
        const before =
          subreq.binding +
          calls.shop.length +
          calls.image.length +
          calls.s3.length +
          calls.other.length;
        const phase = (
          JSON.parse(
            (await sql<{ cursor: string }>(S, 'SELECT cursor FROM shopify_import_jobs'))[0].cursor
          ) as { phase?: string }
        ).phase;
        const r = await inStore(S, () => runImportChunk(S, jobId));
        const counted =
          subreq.binding +
          calls.shop.length +
          calls.image.length +
          calls.s3.length +
          calls.other.length -
          before;
        const reported = r.done ? REQS_PER_CHUNK : (r.requests ?? 0);
        if (phase === 'collections' || phase === 'pages') {
          worst.counted = Math.max(worst.counted, counted);
          worst.reported = Math.max(worst.reported, reported);
          if (reported < counted)
            worst.over.push(`${phase}: counted ${counted} > reported ${reported}`);
          expect(reported).toBeLessThan(900);
        }
        if (r.done) break;
      }
    } finally {
      setCfBindings(e as unknown as CfBindings);
    }
    expect(worst.over).toEqual([]);
    expect(worst.counted).toBeGreaterThan(0);
  }, 180_000);
});

describe('PR 3: the currency gate never blocks a backup restore', () => {
  const stubOf = (n: string) => e.STORE_DO.get(e.STORE_DO.idFromName(n));
  it('a store with an unconfirmed USD import (active and draft products behind it) restores whole; the gate still holds on the restored store', async () => {
    const SRC = W(20);
    const DST = W(21);
    await liveStore(SRC);
    shop = newShop({ meta: { ...META, currency: 'USD' }, pages: { 1: [flat(1)] } });
    const jobId = await start(SRC, undefined, { collections: false, pages: false });
    await runAll(SRC, jobId);
    // an ACTIVE product that belongs to the unconfirmed import (written by insert: the gate guards the change to active)
    await sql(
      SRC,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('live1', ?, 'Live', 'live1', 1000, 5, 'active')`,
      SRC
    );
    await insertItem(SRC, jobId, 'i-live', 'product', 'live1', '[]');
    const m = (await runInDurableObject(stubOf(SRC), (d: StoreDO) =>
      d.backupNow(SRC, { snapshotRows: 10, partRows: 25 })
    )) as { takenAt: string };
    const res = await stubOf(DST).restoreFrom(SRC, m.takenAt.slice(0, 10));
    expect(JSON.stringify(res).slice(0, 300)).toContain('"ok":true');
    if (res.ok) expect(Object.entries(res.data).filter(([, t]) => !t.ok)).toEqual([]);
    expect(
      await one(DST, "SELECT COUNT(*) n FROM products WHERE id = 'live1' AND status = 'active'")
    ).toBe(1);
    expect(await one(DST, "SELECT COUNT(*) n FROM products WHERE status = 'draft'")).toBe(1);
    // the gate is intact on the restored store: the draft cannot go live before the prices are confirmed
    await expect(
      sql(DST, "UPDATE products SET status = 'active' WHERE status = 'draft'")
    ).rejects.toThrow(/IMPORT_CURRENCY_NOT_ACKNOWLEDGED/);
  }, 120_000);
});

describe('review round 4 G1: an edit made after the create is never overwritten by the variants write', () => {
  const editAtStamp = (S: string, body: string) =>
    sql(
      S,
      `CREATE TRIGGER merchant_edit AFTER UPDATE ON shopify_import_items WHEN NEW.reason_code LIKE 'stamp:%'
       BEGIN ${body} END`
    );
  const mineTag = (S: string) =>
    `INSERT OR IGNORE INTO tags (id, store_id, name) VALUES ('t-mine', '${S}', 'mine');
     INSERT INTO product_tags (product_id, tag_id) SELECT id, 't-mine' FROM products WHERE name = 'Item 1';`;

  it('published, renamed, a tag and a variant with stock added in the gap: all stay, the draft is kept incomplete, the job goes on', async () => {
    const S = V(70);
    await liveStore(S);
    shop = newShop({ pages: { 1: [product(1), product(2)] } });
    const jobId = await start(S);
    await editAtStamp(
      S,
      `${mineTag(S)}
       INSERT INTO product_variants (id, product_id, title, inventory) SELECT 'v-mine', id, 'Mine', 7 FROM products WHERE name = 'Item 1';
       UPDATE products SET status = 'active', name = 'My own title', updated_at = updated_at + 5000 WHERE name = 'Item 1';`
    );
    await runAll(S, jobId);
    expect(await sql(S, "SELECT status, name FROM products WHERE name = 'My own title'")).toEqual([
      { status: 'active', name: 'My own title' },
    ]);
    expect(await sql(S, "SELECT tag_id FROM product_tags WHERE tag_id = 't-mine'")).toHaveLength(1);
    expect(await sql(S, "SELECT id, inventory FROM product_variants WHERE id = 'v-mine'")).toEqual([
      { id: 'v-mine', inventory: 7 },
    ]);
    expect(await one(S, "SELECT COUNT(*) n FROM product_variants WHERE id != 'v-mine'")).toBe(3); // Item 2 whole
    const rows = await claimRows(S);
    expect(rows.map(r => r.status)).toEqual(['created', 'created']);
    expect(rows.filter(r => r.flags.includes('INCOMPLETE_IMPORT'))).toHaveLength(1); // the kept one only; Item 2 is whole
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({ status: 'review' });
  });

  it('a tag alone (updated_at does not move, still a draft) is not replaced either', async () => {
    const S = V(71);
    await liveStore(S);
    shop = newShop({ pages: { 1: [product(1)] } });
    const jobId = await start(S);
    await editAtStamp(S, mineTag(S));
    await runAll(S, jobId);
    expect(await sql(S, 'SELECT tag_id FROM product_tags')).toEqual([{ tag_id: 't-mine' }]);
    expect(await one(S, 'SELECT COUNT(*) n FROM product_variants')).toBe(0);
    expect((await claimRows(S))[0]).toMatchObject({ status: 'created' });
  });

  it('an untouched import still writes its variants and tags (the condition does not fire by itself)', async () => {
    const S = V(72);
    await liveStore(S);
    shop = newShop({ pages: { 1: [product(1)] } });
    const jobId = await start(S);
    await runAll(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM product_variants')).toBe(3);
    expect(await one(S, 'SELECT COUNT(*) n FROM product_tags')).toBe(1);
  });
});

describe('review round 4 G2: a tag on a draft that has no stamp keeps it', () => {
  it('the step dies before the first stamp, a tag is added (updated_at does not move), the job is settled: the draft stays', async () => {
    const S = V(73);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] } });
    const jobId = await start(S);
    await sql(S, 'CREATE TABLE IF NOT EXISTS crash_flag (armed INTEGER)');
    await sql(S, 'DELETE FROM crash_flag');
    await sql(S, 'INSERT INTO crash_flag VALUES (1)');
    await sql(
      S,
      `CREATE TRIGGER crash_on_stamp BEFORE UPDATE ON shopify_import_items
       WHEN NEW.reason_code LIKE 'stamp:%' AND (SELECT armed FROM crash_flag) = 1
       BEGIN SELECT RAISE(ABORT, 'injected crash'); END`
    );
    await expect(inStore(S, () => runImportChunk(S, jobId))).rejects.toThrow(/injected crash/);
    await disarm(S);
    await sql(S, `INSERT INTO tags (id, store_id, name) VALUES ('t-mine', '${S}', 'mine')`);
    await sql(S, "INSERT INTO product_tags (product_id, tag_id) SELECT id, 't-mine' FROM products");
    await settleDead(S, jobId);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(1);
    expect(await one(S, 'SELECT COUNT(*) n FROM product_tags')).toBe(1);
  });
});

describe('review round 4 G3: removing files is in the call estimate', () => {
  const tenImages = () => flat(1, { images: Array.from({ length: 10 }, (_, n) => img(1, n + 1)) });
  const reqsOf = async (S: string) =>
    (
      JSON.parse(
        (await sql<{ cursor: string }>(S, 'SELECT cursor FROM shopify_import_jobs'))[0].cursor
      ) as { reqs: number }
    ).reqs;
  it('a draft removed after a failed variants write adds 25 per file to the job count, and the worst step allows for it', async () => {
    const ok = V(74);
    await liveStore(ok);
    shop = newShop({ pages: { 1: [tenImages()] } });
    await runAll(ok, await start(ok));
    const bad = V(75);
    await liveStore(bad);
    shop = newShop({ pages: { 1: [tenImages()] } });
    const jobId = await start(bad);
    await sql(
      bad,
      "CREATE TRIGGER no_variants BEFORE UPDATE ON products BEGIN SELECT RAISE(ABORT, 'injected'); END"
    );
    await runAll(bad, jobId);
    expect(await one(bad, 'SELECT COUNT(*) n FROM products')).toBe(0);
    expect((await reqsOf(bad)) - (await reqsOf(ok))).toBeGreaterThanOrEqual(25 * 10);
    expect(WORST_STEP_REQS).toBeGreaterThanOrEqual(2000 + 25 * 40);
  });
});

describe('review round 4 G5: a coupon or promotion that names the draft keeps it', () => {
  it.each([
    [
      'coupon',
      (pid: string, S: string) =>
        `INSERT INTO coupons (id, store_id, code, name, value, scope_product_ids, scope_category_ids) VALUES ('c1', '${S}', 'X', 'X', 10, '["${pid}"]', '[]')`,
    ],
    [
      'promotion',
      (pid: string, S: string) =>
        `INSERT INTO promotions (id, store_id, name, value, scope_product_ids, scope_category_ids) VALUES ('pr1', '${S}', 'X', 10, '["${pid}"]', '[]')`,
    ],
  ])('a %s naming a half-made draft: kept, marked incomplete', async (_n, ins) => {
    const S = V(76 + (_n === 'coupon' ? 0 : 1));
    const { jobId, pid } = await stoppedBeforeVariants(S, product(1));
    await sql(S, ins(pid, S));
    await settleDead(S, jobId);
    expect(await one(S, `SELECT COUNT(*) n FROM products WHERE id = '${pid}'`)).toBe(1);
    const [c] = await claimRows(S);
    expect(c.status).toBe('created');
    expect(c.flags).toContain('INCOMPLETE_IMPORT');
  });
});

// ---- review of PR 3 (H1-H4, M1-M4 and the missing guards) -------------------------------------------------------------------------------
const R = (n: number) => `5d000000-0000-4000-8000-0000000004${String(n).padStart(2, '0')}`;
const publishAll = (S: string, jobId: string, o: object = {}) =>
  inStore(S, () =>
    publishImport(S, jobId, { acknowledgeCurrency: true, acknowledgeStock: true, ...o })
  );
const pg = (id: number, handle: string, body = '<p>text</p>') => ({
  id,
  title: `Page ${handle}`,
  handle,
  body_html: body,
});

describe('review of PR 3: what shoppers see and what the merchant owns', () => {
  it('H1: an imported page never takes a built-in page name: the store keeps showing its own page text', async () => {
    const S = R(1);
    await liveStore(S);
    const names = ['about', 'privacy', 'terms', 'shipping', 'returns', 'faq', 'contact'];
    shop = newShop({
      pages: { 1: [flat(1)] },
      pagesList: names.map((n, i) => pg(100 + i, n)),
    });
    const jobId = await start(S, undefined, { collections: false });
    await runAll(S, jobId);
    for (const n of names)
      expect(await inStore(S, () => PagesService.getPublic(S, n))).toEqual({ status: 'not_found' });
    const pages = await sql<{ slug: string; is_published: number }>(
      S,
      'SELECT slug, is_published FROM store_pages'
    );
    expect(pages).toHaveLength(names.length);
    expect(pages.every(p => p.is_published === 0 && !names.includes(p.slug))).toBe(true);
  });

  it('H2: the importer never re-points a redirect the merchant already has (product and collection)', async () => {
    const S = R(2);
    await liveStore(S);
    await sql(
      S,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('mine5', ?, 'Mine', 'item-5', 1000, 1, 'active')`,
      S
    );
    await sql(
      S,
      `INSERT INTO categories (id, store_id, name, slug, is_active) VALUES ('mine-c', ?, 'Mine', 'tops', 1)`,
      S
    );
    for (const [id, type, from, to] of [
      ['sr-p', 'PRODUCT', 'my-old-name', 'item-5'],
      ['sr-c', 'CATEGORY', 'old-tops', 'tops'],
    ])
      await e.PLATFORM_DB.prepare(
        `INSERT INTO "SlugRedirect" (id, "storeId", "entityType", "fromSlug", "toSlug") VALUES (?1, ?2, ?3, ?4, ?5)`
      )
        .bind(id, S, type, from, to)
        .run();
    shop = fullShop({
      pages: { 1: [flat(5, { handle: 'item-5' })] },
      collectionProducts: { tops: [flat(5)] },
    });
    const jobId = await start(S, undefined, { pages: false });
    await runAll(S, jobId);
    expect(await redirects(S, 'PRODUCT')).toContainEqual({ f: 'my-old-name', t: 'item-5' });
    expect(await redirects(S, 'CATEGORY')).toContainEqual({ f: 'old-tops', t: 'tops' });
    // and WHERE the old links lead (the reader follows chains): still the merchant's own product and category
    expect(await resolveSlugRedirect(S, 'PRODUCT' as never, 'my-old-name')).toBe('item-5');
    expect(await resolveSlugRedirect(S, 'CATEGORY' as never, 'old-tops')).toBe('tops');
  });

  it('H3: a second publish never makes visible again what the merchant hid after the first', async () => {
    const S = R(3);
    await liveStore(S);
    shop = fullShop();
    const jobId = await start(S);
    await runAll(S, jobId);
    await publishAll(S, jobId);
    expect(await one(S, "SELECT COUNT(*) n FROM products WHERE status = 'active'")).toBe(4);
    await sql(S, "UPDATE products SET status = 'draft' WHERE name = 'Item 1'");
    await sql(S, "UPDATE categories SET is_active = 0 WHERE slug = 'tops'");
    await sql(S, "UPDATE store_pages SET is_published = 0 WHERE slug = 'about-us'");
    await publishAll(S, jobId);
    expect(
      await one(S, "SELECT COUNT(*) n FROM products WHERE name = 'Item 1' AND status = 'draft'")
    ).toBe(1);
    expect(
      await one(S, "SELECT COUNT(*) n FROM categories WHERE slug = 'tops' AND is_active = 0")
    ).toBe(1);
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM store_pages WHERE slug = 'about-us' AND is_published = 0"
      )
    ).toBe(1);
  });

  it('H4: a second import of the same shop finds the collections and pages of the first: nothing doubled, new products join the old category', async () => {
    const S = R(4);
    await liveStore(S);
    shop = fullShop();
    const first = await start(S);
    await runAll(S, first);
    shop = fullShop({
      pages: { 1: [flat(1), flat(2), product(3), product(4), flat(5)] },
      collectionProducts: {
        tops: [flat(1), flat(2), product(3), flat(5)],
        [ARABIC_COLLECTION]: [product(3), product(4)],
      },
    });
    const second = await start(S);
    await runAll(S, second);
    expect(await one(S, 'SELECT COUNT(*) n FROM categories')).toBe(2);
    expect(await one(S, 'SELECT COUNT(*) n FROM store_pages')).toBe(2);
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE c.slug = 'tops'"
      )
    ).toBe(4);
    await publishAll(S, second); // nothing of the first import's collections or pages is touched by the second
    expect(await one(S, 'SELECT COUNT(*) n FROM categories WHERE is_active = 1')).toBe(0);
  }, 120_000);

  it('M1: a collection whose 80-character slug is taken gets another slug; one failing collection never ends the run', async () => {
    const S = R(5);
    await liveStore(S);
    const long = 'x'.repeat(80);
    await sql(
      S,
      `INSERT INTO categories (id, store_id, name, slug) VALUES ('m1', ?, 'Mine', ?)`,
      S,
      long
    );
    shop = fullShop({ collections: [coll(3, long)], collectionProducts: { [long]: [flat(1)] } });
    const jobId = await start(S);
    await runAll(S, jobId);
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({ status: 'review' });
    expect(await one(S, 'SELECT COUNT(*) n FROM categories')).toBe(2);
    expect(await one(S, 'SELECT COUNT(*) n FROM store_pages')).toBe(2); // the pages after it were still imported
  });

  it('M2: a collection list that keeps answering "slow down" is waited for five times, then the collection is kept incomplete and the run goes on', async () => {
    const S = R(6);
    await liveStore(S);
    shop = fullShop({ membership429: 7 });
    const jobId = await start(S);
    let steps = 0;
    for (; steps < 80; steps++) if ((await inStore(S, () => runImportChunk(S, jobId))).done) break;
    expect(steps).toBeLessThan(40);
    expect(await inStore(S, () => getJob(S, jobId))).toMatchObject({ status: 'review' });
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE kind = 'collection' AND status = 'created' AND flags LIKE '%INCOMPLETE_IMPORT%'"
      )
    ).toBe(2);
    expect(await one(S, 'SELECT COUNT(*) n FROM store_pages')).toBe(2);
  }, 120_000);

  it('M2: a pages list that ignores ?page= is read a bounded number of times', async () => {
    const S = R(7);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1)] }, pagesList: [pg(1, 'one')], pagesIgnorePage: true });
    const jobId = await start(S, undefined, { collections: false });
    await runAll(S, jobId);
    expect(calls.shop.filter(c => c.startsWith('/pages.json')).length).toBeLessThanOrEqual(6);
  });

  it('M3: one held product in a bulk publish is refused by name; the rest of the selection goes live', async () => {
    const S = R(8);
    await liveStore(S);
    shop = fullShop({ meta: { ...META, currency: 'USD' } });
    const jobId = await start(S, undefined, { collections: false, pages: false });
    await runAll(S, jobId);
    await sql(
      S,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('mine', ?, 'Mine', 'mine', 1000, 1, 'draft')`,
      S
    );
    const [held] = await sql<{ id: string }>(S, "SELECT id FROM products WHERE name = 'Item 1'");
    const r = await inStore(S, () => BulkService.bulkUpdateStatus(S, [held.id, 'mine'], 'active'));
    expect(r.updated).toBe(1);
    expect(r.errors.join(' ')).toMatch(/Item 1/);
    expect(
      await one(S, "SELECT COUNT(*) n FROM products WHERE id = 'mine' AND status = 'active'")
    ).toBe(1);
    expect(
      await one(S, "SELECT COUNT(*) n FROM products WHERE id = ? AND status = 'draft'", held.id)
    ).toBe(1);
  });

  it('M4: a hidden collection is not suggested to shoppers, a normal active one is', async () => {
    const S = R(9);
    await liveStore(S);
    await sql(
      S,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('pa', ?, 'Alpha', 'alpha', 1000, 1, 'active')`,
      S
    );
    for (const [id, name, active] of [
      ['ch', 'Zebrastripes hidden', 0],
      ['ca', 'Zebrastripes shown', 1],
    ] as const) {
      await sql(
        S,
        `INSERT INTO categories (id, store_id, name, slug, is_active) VALUES (?, ?, ?, ?, ?)`,
        id,
        S,
        name,
        id,
        active
      );
      await sql(
        S,
        `INSERT INTO product_categories (product_id, category_id, position) VALUES ('pa', ?, 0)`,
        id
      );
    }
    const r = (await inStore(S, () => ProductService.getSearchSuggestions(S, 'Zebrastripes'))) as {
      suggestions: { categories?: Array<{ slug: string }> };
    };
    expect((r.suggestions.categories ?? []).map(c => c.slug)).toEqual(['ca']);
  });
});

describe('review of PR 3: guards that had no test', () => {
  it('publish: an archived draft stays archived, a pick of ANOTHER store in the same object is never touched, a running import cannot be published', async () => {
    const S = R(10);
    const OTHER = R(11);
    await liveStore(S);
    await runInDurableObject(stubFor(S), (_i, st) => {
      st.storage.sql.exec(
        `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Other', ?, 'owner-b')`,
        OTHER,
        OTHER
      );
    });
    shop = fullShop();
    const jobId = await start(S);
    await runAll(S, jobId);
    await sql(S, "UPDATE products SET status = 'archived' WHERE name = 'Item 2'");
    // rows of the other store that this store's items name
    await sql(
      S,
      `INSERT INTO categories (id, store_id, name, slug, is_active) VALUES ('oc', ?, 'Other', 'oc', 0)`,
      OTHER
    );
    await sql(
      S,
      `INSERT INTO store_pages (id, store_id, slug, title, content_blocks, is_published) VALUES ('op', ?, 'op', 'Other', '[]', 0)`,
      OTHER
    );
    await insertItem(S, jobId, 'x-c', 'collection', 'oc', '[]');
    await insertItem(S, jobId, 'x-p', 'page', 'op', '[]');
    await publishAll(S, jobId);
    expect(
      await one(S, "SELECT COUNT(*) n FROM products WHERE name = 'Item 2' AND status = 'archived'")
    ).toBe(1);
    expect(
      await one(S, "SELECT COUNT(*) n FROM categories WHERE id = 'oc' AND is_active = 0")
    ).toBe(1);
    expect(
      await one(S, "SELECT COUNT(*) n FROM store_pages WHERE id = 'op' AND is_published = 0")
    ).toBe(1);
    await sql(S, "UPDATE shopify_import_jobs SET status = 'importing'");
    await expect(publishAll(S, jobId)).rejects.toMatchObject({ code: 'IMPORT_NOT_READY' });
  }, 120_000);

  it('an import whose currency is unknown is held like a USD one, and a collection description is stored as plain text', async () => {
    const S = R(12);
    await liveStore(S);
    shop = fullShop({
      meta: { ...META, currency: null },
      collections: [
        coll(3, 'tops', {
          description: '<p>Warm <b>layers</b></p><script>x()</script><img src=x onerror=y>',
        }),
      ],
    });
    const jobId = await start(S);
    await runAll(S, jobId);
    await expect(
      sql(S, "UPDATE products SET status = 'active' WHERE name = 'Item 1'")
    ).rejects.toThrow(/IMPORT_CURRENCY_NOT_ACKNOWLEDGED/);
    await expect(inStore(S, () => publishImport(S, jobId, {}))).rejects.toMatchObject({
      code: 'CURRENCY_NOT_ACKNOWLEDGED',
    });
    const [c] = await sql<{ description: string }>(
      S,
      "SELECT description FROM categories WHERE slug = 'tops'"
    );
    expect(c.description).toBe('Warm layers');
  });
});

describe('review of PR 3, round 2', () => {
  it('H3: a product the merchant made live by hand is marked at the next publish, so hiding it later sticks', async () => {
    const S = R(20);
    await liveStore(S);
    shop = newShop({ pages: { 1: [flat(1), flat(2)] } });
    const jobId = await start(S, undefined, { collections: false, pages: false });
    await runAll(S, jobId);
    await sql(S, "UPDATE products SET status = 'active' WHERE name = 'Item 1'"); // by hand
    await publishAll(S, jobId);
    await sql(S, "UPDATE products SET status = 'draft' WHERE name = 'Item 1'"); // hidden again
    await publishAll(S, jobId);
    expect(
      await one(S, "SELECT COUNT(*) n FROM products WHERE name = 'Item 1' AND status = 'draft'")
    ).toBe(1);
  });

  it("M3: the products mass edit refuses only the held product, by name; the merchant's own goes live", async () => {
    const S = R(21);
    await liveStore(S);
    shop = fullShop({ meta: { ...META, currency: 'USD' } });
    const jobId = await start(S, undefined, { collections: false, pages: false });
    await runAll(S, jobId);
    await sql(
      S,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('mine', ?, 'Mine', 'mine', 1000, 1, 'draft')`,
      S
    );
    const [held] = await sql<{ id: string }>(S, "SELECT id FROM products WHERE name = 'Item 1'");
    const r = await inStore(S, () =>
      ProductService.bulkUpdate(S, [held.id, 'mine'], { status: 'active' })
    );
    expect(r.updated).toBe(1);
    expect(r.refused?.join(' ')).toMatch(/Item 1/);
    expect(
      await one(S, "SELECT COUNT(*) n FROM products WHERE id = 'mine' AND status = 'active'")
    ).toBe(1);
    expect(
      await one(S, "SELECT COUNT(*) n FROM products WHERE id = ? AND status = 'draft'", held.id)
    ).toBe(1);
  });

  it('L1: a second import whose membership list is rate limited says the links are incomplete', async () => {
    const S = R(22);
    await liveStore(S);
    shop = fullShop();
    await runAll(S, await start(S));
    shop = fullShop({
      pages: { 1: [flat(1), flat(2), product(3), product(4), flat(5)] },
      membership429: 1,
    });
    await runAll(S, await start(S));
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items WHERE reason_code = 'ALREADY_IMPORTED_LINKS_INCOMPLETE'"
      )
    ).toBe(2);
  }, 120_000);

  it('L2: once one collection has used its five waits, the next one is not waited for', async () => {
    const S = R(23);
    await liveStore(S);
    shop = fullShop({ membership429: 1 });
    await runAll(S, await start(S));
    // first collection: 5 waits + the read that gives up = 6; second: one read, no wait
    expect(calls.shop.filter(c => /^\/collections\/[^/]+\/products\.json/.test(c))).toHaveLength(7);
  }, 120_000);

  it('L3: a collection the merchant deleted comes back marked incomplete (it only holds the new products)', async () => {
    const S = R(24);
    await liveStore(S);
    shop = fullShop();
    await runAll(S, await start(S));
    await sql(S, 'DELETE FROM product_categories');
    await sql(S, "DELETE FROM categories WHERE slug = 'tops'");
    shop = fullShop({
      pages: { 1: [flat(1), flat(2), product(3), product(4), flat(5)] },
      collectionProducts: { tops: [flat(5)], [ARABIC_COLLECTION]: [product(3), product(4)] },
    });
    await runAll(S, await start(S));
    expect(await one(S, "SELECT COUNT(*) n FROM categories WHERE slug LIKE 'tops%'")).toBe(1);
    expect(
      await one(
        S,
        "SELECT COUNT(*) n FROM shopify_import_items i JOIN categories c ON c.id = i.entity_id WHERE c.slug LIKE 'tops%' AND i.flags LIKE '%INCOMPLETE_IMPORT%'"
      )
    ).toBe(1);
  }, 120_000);
});

// Lives here for the real StoreDO setup above: the mocked unit test cannot show that the store database applies the filter.
describe('recommended products on a real store database', () => {
  it('a picked product that is archived, draft or deleted is not recommended', async () => {
    const S = V(90);
    await liveStore(S);
    for (const [id, status, deletedAt] of [
      ['seen', 'active', null],
      ['open', 'active', null],
      ['arch', 'archived', null],
      ['drft', 'draft', null],
      ['gone', 'active', Date.UTC(2026, 11, 1)],
    ])
      await sql(
        S,
        `INSERT INTO products (id, store_id, name, slug, price, status, deleted_at) VALUES (?1, ?2, ?1, ?1, 100, ?3, ?4)`,
        id,
        S,
        status,
        deletedAt
      );
    for (const type of ['cross_sell', 'upsell'])
      for (const target of ['open', 'arch', 'drft', 'gone'])
        await sql(
          S,
          `INSERT INTO product_relations (id, store_id, source_product_id, target_product_id, type) VALUES (?1, ?2, 'seen', ?3, ?4)`,
          `${type}-${target}`,
          S,
          target,
          type
        );
    // Only the store's own settings are stood in for: its full payload asks the sign-in service, which this pool has none
    // of. The products are read from the real store database.
    const settings = vi
      .spyOn(StoreService, 'getById')
      .mockResolvedValue({ settings: {} } as Awaited<ReturnType<typeof StoreService.getById>>);
    const got = await inStore(S, () => recommendationService.getProductRecommendations(S, 'seen'));
    settings.mockRestore();
    const ids = (list: unknown[]) => (list as { id: string }[]).map(p => p.id);
    expect([ids(got.crossSell), ids(got.upsell)]).toEqual([['open'], ['open']]);
  });
});

describe('undo by batch: take away what an import made, keep what became real', () => {
  const U = (n: number) => `5e000000-0000-4000-8000-0000000005${String(n).padStart(2, '0')}`;
  const undo = (S: string, jobId: string) => inStore(S, () => undoImport(S, jobId));
  const imported = async (S: string) => {
    await liveStore(S);
    shop = fullShop();
    const jobId = await start(S);
    await runAll(S, jobId);
    return jobId;
  };
  const live = (S: string, table: string, where = '1=1') =>
    one(S, `SELECT COUNT(*) n FROM ${table} WHERE ${where}`);

  /** What was kept of the products only: every collection and page is always kept, so most tests look at the products alone. */
  const keptProducts = (r: Awaited<ReturnType<typeof undo>>) =>
    r.kept.filter(k => k.kind === 'product');

  it('removes every untouched draft and marks its claim; no collection or page row is gone or changed, each is reported as hidden', async () => {
    const S = U(1);
    const jobId = await imported(S);
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(4);
    const rows = async () => ({
      cats: await sql(S, 'SELECT * FROM categories ORDER BY id'),
      pages: await sql(S, 'SELECT * FROM store_pages ORDER BY id'),
    });
    const before = await rows();
    // fullShop: two real collections and two pages (system, empty and blank ones are skipped on import)
    expect([before.cats.length, before.pages.length]).toEqual([2, 2]);
    const r = await undo(S, jobId);
    expect(r.products).toBe(4);
    expect(r.kept.map(k => [k.kind, k.reason, !!k.title])).toEqual([
      ['collection', 'HIDDEN', true],
      ['collection', 'HIDDEN', true],
      ['page', 'HIDDEN', true],
      ['page', 'HIDDEN', true],
    ]);
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(0);
    expect(await rows()).toEqual(before);
    expect(await live(S, 'shopify_import_items', "status = 'undone' AND kind = 'product'")).toBe(4);
    expect(await live(S, 'shopify_import_items', "status = 'undone' AND kind <> 'product'")).toBe(
      0
    );
  }, 120_000);

  it('is safe to repeat: the second call deletes nothing and names the same hidden collections and pages', async () => {
    const S = U(2);
    const jobId = await imported(S);
    const first = await undo(S, jobId);
    expect(await undo(S, jobId)).toEqual({ products: 0, kept: first.kept });
  }, 120_000);

  it('keeps a product that is live, one an order names, and one a coupon names; reports each reason', async () => {
    const S = U(3);
    const jobId = await imported(S);
    const ids = await sql<{ id: string; name: string }>(
      S,
      'SELECT id, name FROM products ORDER BY name'
    );
    const [liveP, soldP, namedP] = ids;
    await sql(S, "UPDATE products SET status = 'active' WHERE id = ?", liveP.id);
    await sql(
      S,
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address)
       VALUES ('o1', ?, 'ORD-1', 'confirmed', 'paid', 1000, 0, 0, 0, 1000, 0, '{}', '{}')`,
      S
    );
    await sql(
      S,
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total) VALUES ('i1', 'o1', ?, 'x', 1, 1000, 1000)`,
      soldP.id
    );
    await sql(
      S,
      `INSERT INTO coupons (id, store_id, code, name, value, scope_product_ids, scope_category_ids) VALUES ('c1', ?, 'X', 'X', 10, ?, '[]')`,
      S,
      JSON.stringify([namedP.id])
    );
    const r = await undo(S, jobId);
    expect(r.products).toBe(1);
    expect(
      keptProducts(r)
        .map(k => k.reason)
        .sort()
    ).toEqual(['LIVE', 'NAMED', 'SOLD']);
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(3);
    expect(await live(S, 'products', 'deleted_at IS NOT NULL')).toBe(1); // trashed, restorable (not erased)
  }, 120_000);

  it('says which collection and page are visible and which stayed hidden; one the merchant deleted is not named', async () => {
    const S = U(4);
    const jobId = await imported(S);
    await sql(S, "UPDATE categories SET is_active = 1 WHERE slug = 'tops'");
    await sql(S, "UPDATE store_pages SET is_published = 1 WHERE slug LIKE 'about%'");
    const reasons = (r: Awaited<ReturnType<typeof undo>>) =>
      r.kept.map(k => `${k.kind} ${k.reason}`).sort();
    expect(reasons(await undo(S, jobId))).toEqual([
      'collection HIDDEN',
      'collection LIVE',
      'page HIDDEN',
      'page LIVE',
    ]);
    expect(await live(S, 'categories', "slug = 'tops' AND is_active = 1")).toBe(1);
    await sql(S, "UPDATE categories SET deleted_at = created_at WHERE slug = 'tops'");
    expect(reasons(await undo(S, jobId))).toEqual([
      'collection HIDDEN',
      'page HIDDEN',
      'page LIVE',
    ]);
  }, 120_000);

  // What the app writes on any edit: `updated_at` moves. An hour later, so it is outside the importer's own writes.
  const EDIT = 'updated_at = created_at + 3600000';

  it('undo, import again, undo again: the products go both times, although the second import used the collections of the first', async () => {
    const S = U(9);
    await undo(S, await imported(S));
    const again = await imported(S);
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(4);
    // the links to the first import's collections are the importer's work, not an edit by the merchant
    expect(await undo(S, again)).toEqual({ products: 4, kept: [] });
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(0);
    expect(await live(S, 'categories')).toBe(2);
    expect(await live(S, 'store_pages')).toBe(2);
  }, 120_000);

  it('a draft the merchant put in a collection of their own is still kept', async () => {
    const S = U(10);
    const jobId = await imported(S);
    const [p] = await sql<{ id: string }>(S, 'SELECT id FROM products ORDER BY name LIMIT 1');
    await sql(
      S,
      `INSERT INTO categories (id, store_id, name, slug) VALUES ('own', ?, 'Own', 'own')`,
      S
    );
    await sql(
      S,
      "INSERT INTO product_categories (product_id, category_id) VALUES (?, 'own')",
      p.id
    );
    const r = await undo(S, jobId);
    expect(r.products).toBe(3);
    expect(keptProducts(r).map(k => k.reason)).toEqual(['EDITED']);
  }, 120_000);

  it('keeps a draft product whose text, stock, size or picture the merchant changed', async () => {
    const S = U(11);
    const jobId = await imported(S);
    const all = await sql<{ id: string }>(S, 'SELECT id FROM products ORDER BY name');
    const [withSizes] = await sql<{ id: string }>(
      S,
      'SELECT product_id AS id FROM product_variants ORDER BY id LIMIT 1'
    );
    const [text, stock, picture] = all.map(p => p.id).filter(id => id !== withSizes.id);
    await sql(S, `UPDATE products SET name = 'Renamed', ${EDIT} WHERE id = ?`, text);
    await sql(S, 'UPDATE products SET inventory = 7 WHERE id = ?', stock);
    await sql(S, `UPDATE product_variants SET ${EDIT} WHERE product_id = ?`, withSizes.id);
    await sql(
      S,
      `INSERT INTO product_images (id, product_id, url, created_at) VALUES ('img-mine', ?, 'https://media.invalid/mine.jpg', (SELECT created_at + 3600000 FROM products WHERE id = ?))`,
      picture,
      picture
    );
    const r = await undo(S, jobId);
    expect(r.products).toBe(0);
    expect(r.kept.filter(k => k.kind === 'product').map(k => k.reason)).toEqual([
      'EDITED',
      'EDITED',
      'EDITED',
      'EDITED',
    ]);
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(4);
  }, 120_000);

  it('a product published between the check and the write is not trashed: the write carries the condition', async () => {
    const S = U(12);
    const jobId = await imported(S);
    const [p] = await sql<{ id: string }>(S, 'SELECT id FROM products ORDER BY name LIMIT 1');
    const real = BulkService.bulkDelete.bind(BulkService);
    const spy = vi.spyOn(BulkService, 'bulkDelete').mockImplementationOnce(async (...a) => {
      // the merchant presses Publish after the undo has read the drafts
      await sql(S, `UPDATE products SET status = 'active', ${EDIT} WHERE id = ?`, p.id);
      return real(...a);
    });
    try {
      const r = await undo(S, jobId);
      expect(spy).toHaveBeenCalled();
      expect(r.products).toBe(3);
      expect(keptProducts(r)).toMatchObject([{ kind: 'product', reason: 'LIVE' }]);
    } finally {
      spy.mockRestore();
    }
    expect(await live(S, 'products', "status = 'active' AND deleted_at IS NULL")).toBe(1);
    // and it is not marked as undone
    expect(await live(S, 'shopify_import_items', "kind = 'product' AND status = 'created'")).toBe(
      1
    );
  }, 120_000);

  // The AI fills in new drafts by itself, minutes later. As on a real store: the products are an hour old when it writes.
  const importedAnHourAgo = async (S: string, collections = false) => {
    await liveStore(S);
    shop = fullShop();
    const jobId = await start(S, undefined, { collections, pages: false });
    await runAll(S, jobId);
    const back = (c: string) => `${c} = ${c} - 3600000`;
    await sql(S, `UPDATE products SET ${back('created_at')}, ${back('updated_at')}`);
    await sql(S, `UPDATE product_variants SET ${back('created_at')}, ${back('updated_at')}`);
    await sql(S, `UPDATE product_images SET ${back('created_at')}`);
    await sql(S, `UPDATE product_options SET ${back('created_at')}`);
    await sql(S, `UPDATE product_option_values SET ${back('created_at')}`);
    await sql(
      S,
      `INSERT INTO categories (id, store_id, name, slug) VALUES ('own', ?, 'Own', 'own')`,
      S
    );
    const rows = await sql<{ id: string }>(S, 'SELECT id FROM products ORDER BY name');
    return { jobId, ids: rows.map(r => r.id) };
  };
  /** The write half of the real autofill: one empty field, and a category for a product that has none. */
  const aiFill = async (S: string, productId: string, field = 'citationCopy') => {
    const plan = {
      storeId: S,
      productId,
      fillSet: [field],
      values: { [field]: null },
      sources: {},
      categoryNames: [],
      hasCategories: false,
      storeCategories: [],
      storeName: 'Shop',
      storeNameAr: null,
    };
    const gen = {
      writes: { [field]: 'Written by the AI' },
      pickedCategoryIds: ['own'],
      calls: 1,
      rateLimited: false,
      capped: false,
    };
    expect(await inStore(S, () => applyFill(plan, gen, true))).toEqual({ filled: 1 });
  };

  /** Item 3 and Item 4 have sizes; Item 1 and Item 2 have none. */
  const idOf = async (S: string, name: string) =>
    (await sql<{ id: string }>(S, 'SELECT id FROM products WHERE name = ?', name))[0].id;
  const optionOf = async (S: string, productId: string) =>
    (
      await sql<{ id: string }>(S, 'SELECT id FROM product_options WHERE product_id = ?', productId)
    )[0].id;
  const valuesOf = async (S: string, optionId: string) =>
    (
      await sql<{ id: string }>(
        S,
        'SELECT id FROM product_option_values WHERE option_id = ? ORDER BY position',
        optionId
      )
    ).map(v => v.id);
  const variantOf = async (S: string, productId: string) =>
    (
      await sql<{ id: string }>(
        S,
        'SELECT id FROM product_variants WHERE product_id = ? ORDER BY position LIMIT 1',
        productId
      )
    )[0].id;
  const keptNames = async (S: string) =>
    (await sql<{ name: string }>(S, 'SELECT name FROM products WHERE deleted_at IS NULL'))
      .map(p => p.name)
      .sort();

  // None of these edits writes a column of the product row.
  const EDITS: Array<[string, (S: string, productId: string) => Promise<unknown>]> = [
    [
      'an option name typed in Arabic',
      async (S, p) => VariantService.updateOption(S, p, await optionOf(S, p), { nameAr: 'المقاس' }),
    ],
    [
      'an option value renamed',
      async (S, p) => {
        const [v] = await valuesOf(S, await optionOf(S, p));
        return VariantService.updateOptionValue(S, p, v, { value: 'Small' });
      },
    ],
    [
      'the values put in another order',
      async (S, p) => {
        const o = await optionOf(S, p);
        return VariantService.reorderOptionValues(S, p, o, (await valuesOf(S, o)).reverse());
      },
    ],
    [
      'an option value deleted',
      async (S, p) => {
        const [v] = await valuesOf(S, await optionOf(S, p));
        return VariantService.deleteOptionValue(S, p, v);
      },
    ],
    ['a size deleted', async (S, p) => VariantService.deleteVariant(S, p, await variantOf(S, p))],
    [
      'a size switched off',
      async (S, p) =>
        VariantService.updateVariant(S, p, await variantOf(S, p), { isActive: false }),
    ],
    [
      'the whole option deleted',
      async (S, p) => VariantService.deleteOption(S, p, await optionOf(S, p)),
    ],
  ];

  it.each(EDITS.map(([what, edit], i) => [what, edit, 20 + i] as const))(
    'keeps the draft after %s; the untouched one with sizes goes',
    async (_what, edit, n) => {
      const S = U(n);
      const { jobId } = await importedAnHourAgo(S);
      const p = await idOf(S, 'Item 3');
      await inStore(S, () => edit(S, p));
      const r = await undo(S, jobId);
      expect(r.products).toBe(3);
      expect(r.kept).toMatchObject([{ kind: 'product', reason: 'EDITED', title: 'Item 3' }]);
      expect(await keptNames(S)).toEqual(['Item 3']);
    },
    120_000
  );

  it('keeps a draft whose tags were changed (a single product: no size carries a time either)', async () => {
    const S = U(30);
    const { jobId } = await importedAnHourAgo(S);
    const p = await idOf(S, 'Item 1');
    await inStore(S, () => applyProductTags(S, [{ productId: p, tags: ['mine'] }], 'set'));
    const r = await undo(S, jobId);
    expect(r.products).toBe(3);
    expect(await keptNames(S)).toEqual(['Item 1']);
  }, 120_000);

  it("another store's job in the SAME database is not found: nothing of either store is touched", async () => {
    const S = U(31);
    const OTHER = U(32);
    await liveStore(S);
    await sql(
      S,
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Other', ?, 'owner-b')`,
      OTHER,
      OTHER
    );
    await sql(
      S,
      `INSERT INTO shopify_import_jobs (id, store_id, status, source_url, source_host, source_shop_id, source_currency, ownership_confirmed_at) VALUES ('b-job', ?, 'review', 'https://x.test', 'x.test', '9', 'EGP', 1)`,
      OTHER
    );
    await sql(
      S,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('b-prod', ?, 'B', 'b', 1000, 0, 'draft')`,
      OTHER
    );
    await sql(
      S,
      `INSERT INTO shopify_import_items (id, job_id, store_id, source_shop_id, kind, source_id, status, entity_id, r2_keys, flags) VALUES ('b-item', 'b-job', ?, '9', 'product', '1', 'created', 'b-prod', '[]', '[]')`,
      OTHER
    );
    await expect(undo(S, 'b-job')).rejects.toMatchObject({ statusCode: 404 });
    expect(await live(S, 'products', "id = 'b-prod' AND deleted_at IS NULL")).toBe(1);
    expect(await live(S, 'shopify_import_items', "id = 'b-item' AND status = 'created'")).toBe(1);
  }, 120_000);

  const removed = (S: string, jobId: string) => inStore(S, () => listRemoved(S, jobId));
  const restore = (S: string, jobId: string, itemId: string) =>
    inStore(S, () => restoreRemoved(S, jobId, itemId));
  /** Undo, then the list's entry for "Item 1". */
  const undoneWithItem1 = async (S: string) => {
    const { jobId } = await importedAnHourAgo(S);
    await undo(S, jobId);
    const list = await removed(S, jobId);
    return { jobId, list, item: list.items.find(i => i.title === 'Item 1')! };
  };
  const reimport = async (S: string) => {
    shop = fullShop();
    const jobId = await start(S, undefined, { collections: false, pages: false });
    await runAll(S, jobId);
    return jobId;
  };

  it('restores a draft the undo removed; a later undo keeps it', async () => {
    const S = U(37);
    const { jobId, list, item } = await undoneWithItem1(S);
    expect(list.total).toBe(4);
    await restore(S, jobId, item.itemId);
    expect(await keptNames(S)).toEqual(['Item 1']);
    expect((await removed(S, jobId)).total).toBe(3);
    await expect(restore(S, jobId, item.itemId)).rejects.toMatchObject({ statusCode: 404 });
    const again = await undo(S, jobId);
    expect(again.products).toBe(0);
    expect(keptProducts(again)).toMatchObject([{ reason: 'EDITED', title: 'Item 1' }]);
  }, 120_000);

  it('a second import after a restore makes no second copy', async () => {
    const S = U(38);
    const { jobId, item } = await undoneWithItem1(S);
    await restore(S, jobId, item.itemId);
    await reimport(S);
    expect(await keptNames(S)).toEqual(['Item 1', 'Item 2', 'Item 3', 'Item 4']);
  }, 120_000);

  it('after a second import made it again, the old draft is not offered or restored', async () => {
    const S = U(39);
    const { jobId, item } = await undoneWithItem1(S);
    await reimport(S);
    expect((await removed(S, jobId)).total).toBe(0);
    await expect(restore(S, jobId, item.itemId)).rejects.toMatchObject({ statusCode: 404 });
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(4);
  }, 120_000);

  it('after 30 days a draft is no longer offered, and its row is still there', async () => {
    const S = U(40);
    const { jobId, item } = await undoneWithItem1(S);
    const month = 31 * 86_400_000;
    await sql(S, `UPDATE products SET deleted_at = deleted_at - ${month}`);
    // the claim's mark names that same time
    await sql(
      S,
      `UPDATE shopify_import_items SET reason_code = 'REMOVED:' || (CAST(substr(reason_code, 9) AS INTEGER) - ${month}) WHERE reason_code LIKE 'REMOVED:%'`
    );
    expect((await removed(S, jobId)).total).toBe(0);
    await expect(restore(S, jobId, item.itemId)).rejects.toMatchObject({ statusCode: 404 });
    expect(await live(S, 'products')).toBe(4);
  }, 120_000);

  it('a draft the merchant deleted before the undo is not offered as removed by it', async () => {
    const S = U(41);
    const { jobId } = await importedAnHourAgo(S);
    const p = await idOf(S, 'Item 1');
    await inStore(S, () => ProductService.delete(S, p));
    await undo(S, jobId);
    const list = await removed(S, jobId);
    expect(list.total).toBe(3);
    expect(list.items.map(i => i.title)).not.toContain('Item 1');
  }, 120_000);

  it('an undo that stops right after the delete still lists the drafts, also after a second run', async () => {
    const S = U(44);
    const { jobId } = await importedAnHourAgo(S);
    const real = BulkService.bulkDelete.bind(BulkService);
    const spy = vi.spyOn(BulkService, 'bulkDelete').mockImplementationOnce(async (...args) => {
      await real(...args);
      throw new Error('the request stopped here');
    });
    await expect(undo(S, jobId)).rejects.toThrow('the request stopped here');
    spy.mockRestore();
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(0);
    expect((await removed(S, jobId)).total).toBe(4);
    await undo(S, jobId);
    expect((await removed(S, jobId)).total).toBe(4);
  }, 120_000);

  it('a restore that stopped before bringing the product back can be asked again', async () => {
    const S = U(45);
    const { jobId, item } = await undoneWithItem1(S);
    await sql(S, "UPDATE shopify_import_items SET status = 'created' WHERE id = ?", item.itemId);
    expect((await removed(S, jobId)).total).toBe(4);
    await restore(S, jobId, item.itemId);
    expect(await keptNames(S)).toEqual(['Item 1']);
    expect(await live(S, 'shopify_import_items', "reason_code LIKE 'REMOVED:%'")).toBe(3);
  }, 120_000);

  it('an offer made while a stopped undo was deleting: the repeat brings the product back', async () => {
    const S = U(48);
    const { jobId } = await importedAnHourAgo(S);
    const p = await idOf(S, 'Item 1');
    const real = BulkService.bulkDelete.bind(BulkService);
    const spy = vi.spyOn(BulkService, 'bulkDelete').mockImplementationOnce(async (...args) => {
      await real(...args);
      await sql(
        S,
        `INSERT INTO coupons (id, store_id, code, name, value, scope_product_ids, scope_category_ids) VALUES ('late', ?, 'L', 'L', 10, ?, '[]')`,
        S,
        JSON.stringify([p])
      );
      throw new Error('the request stopped here');
    });
    await expect(undo(S, jobId)).rejects.toThrow('the request stopped here');
    spy.mockRestore();
    const r = await undo(S, jobId);
    expect(r.kept).toMatchObject([{ kind: 'product', reason: 'NAMED', title: 'Item 1' }]);
    expect(await keptNames(S)).toEqual(['Item 1']);
    expect((await removed(S, jobId)).total).toBe(3);
  }, 120_000);

  it('a second run that marks over the claims while the first deletes loses nothing from the list', async () => {
    const S = U(50);
    const { jobId } = await importedAnHourAgo(S);
    const real = BulkService.bulkDelete.bind(BulkService);
    const spy = vi.spyOn(BulkService, 'bulkDelete').mockImplementationOnce(async (...args) => {
      const r = await real(...args);
      await sql(
        S,
        "UPDATE shopify_import_items SET reason_code = 'REMOVED:1' WHERE kind = 'product'"
      );
      return r;
    });
    await undo(S, jobId);
    spy.mockRestore();
    expect((await removed(S, jobId)).total).toBe(4);
  }, 120_000);

  it('a named draft whose SKU was taken meanwhile stays in the restore list and the undo still finishes', async () => {
    const S = U(51);
    const { jobId } = await importedAnHourAgo(S);
    const p = await idOf(S, 'Item 1');
    const real = BulkService.bulkDelete.bind(BulkService);
    const spy = vi.spyOn(BulkService, 'bulkDelete').mockImplementationOnce(async (...args) => {
      const r = await real(...args);
      await sql(S, "UPDATE products SET sku = 'TAKEN' WHERE id = ?", p);
      await sql(
        S,
        `INSERT INTO products (id, store_id, name, slug, sku, price, inventory, status) VALUES ('new', ?, 'New', 'new', 'TAKEN', 1000, 1, 'draft')`,
        S
      );
      await sql(
        S,
        `INSERT INTO coupons (id, store_id, code, name, value, scope_product_ids, scope_category_ids) VALUES ('late', ?, 'L', 'L', 10, ?, '[]')`,
        S,
        JSON.stringify([p])
      );
      return r;
    });
    const r = await undo(S, jobId);
    spy.mockRestore();
    expect(r.products).toBe(4);
    expect((await removed(S, jobId)).total).toBe(4);
  }, 120_000);

  it('a draft somebody else deletes after the mark is not counted as removed by the undo', async () => {
    const S = U(49);
    const { jobId } = await importedAnHourAgo(S);
    const p = await idOf(S, 'Item 1');
    const real = BulkService.bulkDelete.bind(BulkService);
    const spy = vi.spyOn(BulkService, 'bulkDelete').mockImplementationOnce(async (...args) => {
      // recent, but not the time the undo writes
      await sql(S, 'UPDATE products SET deleted_at = ? WHERE id = ?', Date.now() - 5000, p);
      return real(...args);
    });
    const r = await undo(S, jobId);
    spy.mockRestore();
    expect(r.products).toBe(3);
    const list = await removed(S, jobId);
    expect(list.items.map(i => i.title)).not.toContain('Item 1');
    expect(list.total).toBe(3);
  }, 120_000);

  it('another store can neither list nor restore them', async () => {
    const A = U(42);
    const B = U(43);
    const { jobId, item } = await undoneWithItem1(A);
    const other = await undoneWithItem1(B);
    await expect(removed(B, jobId)).rejects.toMatchObject({ statusCode: 404 });
    await expect(restore(B, jobId, item.itemId)).rejects.toMatchObject({ statusCode: 404 });
    await expect(restore(B, other.jobId, item.itemId)).rejects.toMatchObject({ statusCode: 404 });
    expect(await live(A, 'products', 'deleted_at IS NULL')).toBe(0);
    expect(await live(B, 'products', 'deleted_at IS NULL')).toBe(0);
  }, 120_000);

  it('an import from before edit tracking keeps every draft and lists it', async () => {
    const S = U(33);
    const { jobId } = await importedAnHourAgo(S);
    await sql(S, "UPDATE shopify_import_jobs SET options = json_remove(options, '$.editsTracked')");
    const r = await undo(S, jobId);
    expect(r.products).toBe(0);
    expect(r.kept.filter(k => k.kind === 'product').map(k => k.reason)).toEqual(
      Array(4).fill('UNSURE')
    );
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(4);
  }, 120_000);

  it('a coupon saved while the undo runs keeps its product', async () => {
    const S = U(34);
    const { jobId } = await importedAnHourAgo(S);
    const p = await idOf(S, 'Item 1');
    const real = BulkService.bulkDelete.bind(BulkService);
    const spy = vi.spyOn(BulkService, 'bulkDelete').mockImplementationOnce(async (...args) => {
      const r = await real(...args);
      await sql(
        S,
        `INSERT INTO coupons (id, store_id, code, name, value, scope_product_ids, scope_category_ids) VALUES ('late', ?, 'L', 'L', 10, ?, '[]')`,
        S,
        JSON.stringify([p])
      );
      return r;
    });
    const r = await undo(S, jobId);
    spy.mockRestore();
    expect(r.products).toBe(3);
    expect(r.kept).toMatchObject([{ kind: 'product', reason: 'NAMED', title: 'Item 1' }]);
    expect(await keptNames(S)).toEqual(['Item 1']);
  }, 120_000);

  it('keeps a draft the merchant added to a collection the import made', async () => {
    const S = U(35);
    const { jobId } = await importedAnHourAgo(S, true);
    const p = await idOf(S, 'Item 1');
    const [made] = await sql<{ id: string }>(
      S,
      "SELECT entity_id AS id FROM shopify_import_items WHERE kind = 'collection' AND status = 'created' LIMIT 1"
    );
    await sql(S, 'DELETE FROM product_categories WHERE product_id = ?', p);
    await inStore(S, () => ProductService.bulkUpdate(S, [p], { addCategoryId: made.id }));
    const r = await undo(S, jobId);
    expect(r.products).toBe(3);
    expect(keptProducts(r)).toMatchObject([{ reason: 'EDITED', title: 'Item 1' }]);
  }, 120_000);

  it('keeps a draft with text from an AI run the merchant started', async () => {
    const S = U(36);
    const { jobId } = await importedAnHourAgo(S);
    const p = await idOf(S, 'Item 1');
    await inStore(S, () =>
      writeBulkProductFields(S, p, { citationCopy: null }, { citationCopy: 'Asked for' })
    );
    const r = await undo(S, jobId);
    expect(r.products).toBe(3);
    expect(await keptNames(S)).toEqual(['Item 1']);
  }, 120_000);

  it('text and a category that only the AI filled in do not keep a draft', async () => {
    const S = U(13);
    const { jobId, ids } = await importedAnHourAgo(S);
    for (const id of ids) await aiFill(S, id);
    await aiFill(S, ids[0], 'citationCopyAr'); // a second AI write on top of the first
    expect(await live(S, 'product_categories', "source = 'ai'")).toBe(4);
    expect(await live(S, 'products', 'updated_at > created_at + 60000')).toBe(4); // it does look written to
    expect(await undo(S, jobId)).toMatchObject({ products: 4, kept: [] });
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(0);
    expect(await live(S, 'categories', "id = 'own'")).toBe(1);
  }, 120_000);

  it('shoppers never see who picked the category or when the AI wrote: not in the list, not on the product page', async () => {
    const S = U(16);
    const { ids } = await importedAnHourAgo(S);
    await aiFill(S, ids[0]);
    await sql(S, "UPDATE products SET status = 'active' WHERE id = ?", ids[0]);
    const [{ slug }] = await sql<{ slug: string }>(
      S,
      'SELECT slug FROM products WHERE id = ?',
      ids[0]
    );
    const list = await inStore(S, () => ProductService.listPublic(S, {}));
    const page = await inStore(S, () => ProductService.getPublicBySlug(S, slug));
    for (const json of [JSON.stringify(list), JSON.stringify(page)]) {
      expect(json).toContain('"categoryId":"own"'); // the link itself is there
      expect(json).not.toMatch(/"source":|aiOnlyUpdatedAt/);
    }
  }, 120_000);

  it('an AI write never hides an edit by the merchant, whichever came first', async () => {
    const S = U(14);
    const { jobId, ids } = await importedAnHourAgo(S);
    const [sized] = await sql<{ id: string }>(
      S,
      'SELECT product_id AS id FROM product_variants ORDER BY id LIMIT 1'
    );
    const [before, after, linked] = ids.filter(id => id !== sized.id);
    const minutesAgo = (n: number) => `updated_at = updated_at + ${(60 - n) * 60_000}`;
    await sql(S, `UPDATE products SET price = 5, ${minutesAgo(30)} WHERE id = ?`, before);
    await sql(
      S,
      `UPDATE product_variants SET price = 5, ${minutesAgo(30)} WHERE product_id = ?`,
      sized.id
    );
    for (const id of ids) await aiFill(S, id);
    await sql(
      S,
      `UPDATE products SET price = 5, updated_at = updated_at + 1000 WHERE id = ?`,
      after
    );
    // the merchant confirms the category by hand: the link is made again, without the AI's mark
    await sql(S, 'UPDATE product_categories SET source = NULL WHERE product_id = ?', linked);
    const r = await undo(S, jobId);
    expect(r.products).toBe(0);
    expect(r.kept.map(k => k.reason)).toEqual(['EDITED', 'EDITED', 'EDITED', 'EDITED']);
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(4);
  }, 120_000);

  it('an AI write between the check and the write is looked at again; an edit by the merchant there is kept', async () => {
    const S = U(15);
    const { jobId, ids } = await importedAnHourAgo(S);
    const real = BulkService.bulkDelete.bind(BulkService);
    const spy = vi.spyOn(BulkService, 'bulkDelete').mockImplementationOnce(async (...a) => {
      await aiFill(S, ids[0]);
      await sql(
        S,
        'UPDATE products SET price = 5, updated_at = updated_at + 1800000 WHERE id = ?',
        ids[1]
      );
      return real(...a);
    });
    try {
      const r = await undo(S, jobId);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(r.products).toBe(3);
      expect(r.kept).toMatchObject([{ kind: 'product', reason: 'EDITED' }]);
    } finally {
      spy.mockRestore();
    }
    expect(await live(S, 'products', 'price = 5 AND deleted_at IS NULL')).toBe(1);
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(1);
  }, 120_000);

  it('each draft is held to its OWN read time: a newer neighbour does not cover a write to an older one', async () => {
    const S = U(46);
    const { jobId, ids } = await importedAnHourAgo(S);
    await aiFill(S, ids[0]); // the newest write of the group is now
    const real = BulkService.bulkDelete.bind(BulkService);
    const spy = vi.spyOn(BulkService, 'bulkDelete').mockImplementationOnce(async (...a) => {
      // saved while we delete, with a stamp older than the neighbour's (taken before it was committed)
      await sql(
        S,
        'UPDATE products SET price = 5, updated_at = updated_at + 1800000 WHERE id = ?',
        ids[1]
      );
      return real(...a);
    });
    const r = await undo(S, jobId);
    spy.mockRestore();
    expect(r.products).toBe(3);
    expect(r.kept).toMatchObject([{ kind: 'product', reason: 'EDITED' }]);
    expect(await live(S, 'products', 'price = 5 AND deleted_at IS NULL')).toBe(1);
  }, 120_000);

  it('never touches a product the merchant made, or another import of the same shop', async () => {
    const S = U(5);
    const jobId = await imported(S);
    await sql(
      S,
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('mine', ?, 'Mine', 'mine', 1000, 1, 'draft')`,
      S
    );
    await undo(S, jobId);
    expect(await live(S, 'products', "id = 'mine' AND deleted_at IS NULL")).toBe(1);
  }, 120_000);

  it('another store cannot undo this import (404), and an import still running is refused (409)', async () => {
    const S = U(6);
    const jobId = await imported(S);
    const OTHER = U(7);
    await liveStore(OTHER);
    await expect(undo(OTHER, jobId)).rejects.toMatchObject({ statusCode: 404 });
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(4);
    await sql(S, "UPDATE shopify_import_jobs SET status = 'importing'");
    await expect(undo(S, jobId)).rejects.toMatchObject({ code: 'IMPORT_NOT_READY' });
  }, 120_000);

  it('after an undo the same shop can be imported again: new products, no second copy of the hidden collections and pages', async () => {
    const S = U(8);
    await undo(S, await imported(S));
    const ids = async () => ({
      cats: await sql(S, 'SELECT id, slug, is_active FROM categories ORDER BY id'),
      pages: await sql(S, 'SELECT id, slug, is_published FROM store_pages ORDER BY id'),
    });
    const before = await ids();
    const again = await imported(S);
    expect(await live(S, 'products', 'deleted_at IS NULL')).toBe(4);
    expect(await ids()).toEqual(before); // the very same rows, still hidden
    // the new products are in the old collections (tops has three, the Arabic one two)
    expect(
      await one(
        S,
        'SELECT COUNT(*) n FROM product_categories pc JOIN products p ON p.id = pc.product_id WHERE p.deleted_at IS NULL'
      )
    ).toBe(5);
    expect(
      await live(
        S,
        'shopify_import_items',
        "reason_code = 'ALREADY_IMPORTED' AND kind IN ('collection','page')"
      )
    ).toBe(4);
    // publishing the second import shows its products; collections and pages of an earlier import stay as they are
    await publishAll(S, again);
    expect(await ids()).toEqual(before);
  }, 120_000);
});
