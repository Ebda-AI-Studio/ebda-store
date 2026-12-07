import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { createPostgresRemovedClient, runInStoreScope, runWithRequestDb } from '@ebda/database';
import '../src/lib/store-scope-resolver';
import '../src/services/platform/router';
import { inngest } from '../src/lib/inngest/client';
import { encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setHostResolver } from '../src/lib/safe-fetch';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import {
  cancelJob,
  getJob,
  listItems,
  runImportChunk,
  startImport,
} from '../src/services/shopify-import.service';
import { publishImport, undoImport } from '../src/services/shopify-import-extras.service';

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
  images: Record<string, 'html' | 404 | 'svg' | 'big'>;
  /** the Nth request to products.json page P answers 429 with this Retry-After, once */
  rateLimit?: { page: number; retryAfter: number };
  /** /collections.json (first page) and the products of each collection by handle */
  collections?: unknown[];
  collectionProducts?: Record<string, unknown[]>;
  /** /pages.json; undefined = the shop does not expose it (404) */
  pagesList?: unknown[];
}
const sent: unknown[] = [];
const calls = { shop: [] as string[], image: [] as string[], s3: [] as string[] };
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
        return json({ pages: page === 1 ? shop.pagesList : [] });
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
const start = (store: string, url = 'https://fake-shop.example') =>
  inStore(
    store,
    async () => (await startImport(store, 'user-1', { url, ownershipConfirmed: true })).jobId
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
  calls.shop.length = calls.image.length = calls.s3.length = 0;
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
    const jobId = await start(S_BIG);
    const before = calls.shop.length + calls.image.length + calls.s3.length;
    await runAll(S_BIG, jobId);
    expect(await one(S_BIG, 'SELECT COUNT(*) n FROM product_variants')).toBe(100);
    expect(await one(S_BIG, 'SELECT COUNT(*) n FROM product_images')).toBe(30);
    // bounded work: one page + 30 image fetches + 30 puts (+ the empty last page)
    expect(calls.shop.length + calls.image.length + calls.s3.length - before).toBeLessThanOrEqual(
      1 + 30 + 30 + 8 // + the empty page, collections.json twice, pages.json twice
    );
  });
});

// ---- PR 3: collections, pages, publish, undo, redirect rows --------------------------------------------------------------------
const S_C1 = '5a000000-0000-4000-8000-0000000000c2';
const S_C2 = '5a000000-0000-4000-8000-0000000000c3';
const S_C3 = '5a000000-0000-4000-8000-0000000000c4';
const S_C4 = '5a000000-0000-4000-8000-0000000000c5';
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

describe('collections, pages, publish and undo on workerd', () => {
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

  it('undo removes products, variants, images, categories, pages and the copied files; keeps an image another product now uses; refused once an order exists', async () => {
    await liveStore(S_C3);
    shop = fullShop();
    const jobId = await start(S_C3);
    await runAll(S_C3, jobId);
    const keysBefore = (await e.MEDIA_BUCKET.list({ prefix: `stores/${S_C3}/` })).objects.length;
    expect(keysBefore).toBeGreaterThan(0);
    // the merchant reuses one imported image on a product of their own
    const [shared] = await sql<{ url: string }>(
      S_C3,
      "SELECT url FROM product_images WHERE url LIKE '%p3-1%' LIMIT 1"
    );
    await runInDurableObject(stubFor(S_C3), (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('mine', ?, 'Mine', 'mine', 1000, 1, 'active')`,
        S_C3
      );
      s.storage.sql.exec(
        `INSERT INTO product_images (id, product_id, url, position) VALUES ('mine-img', 'mine', ?, 0)`,
        shared.url
      );
    });
    // an order on one imported product blocks the WHOLE undo
    const [victim] = await sql<{ id: string }>(
      S_C3,
      "SELECT id FROM products WHERE name = 'Item 1'"
    );
    await runInDurableObject(stubFor(S_C3), (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO orders (id, store_id, order_number, subtotal, total, shipping_address, billing_address) VALUES ('o1', ?, '1', 1800, 1800, '{}', '{}')`,
        S_C3
      );
      s.storage.sql.exec(
        `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total) VALUES ('oi1', 'o1', ?, 'Item 1', 1, 1800, 1800)`,
        victim.id
      );
    });
    await expect(inStore(S_C3, () => undoImport(S_C3, jobId))).rejects.toMatchObject({
      code: 'UNDO_BLOCKED_HAS_ORDERS',
    });
    expect(await one(S_C3, "SELECT COUNT(*) n FROM products WHERE id <> 'mine'")).toBe(4);
    await sql(S_C3, 'DELETE FROM order_items; DELETE FROM orders');
    const r = await inStore(S_C3, () => undoImport(S_C3, jobId));
    expect(r).toMatchObject({
      removedProducts: 4,
      remaining: 0,
      removedCategories: 2,
      removedPages: 2,
    });
    expect(await one(S_C3, "SELECT COUNT(*) n FROM products WHERE id <> 'mine'")).toBe(0);
    for (const t of ['product_variants', 'product_categories', 'categories', 'store_pages'])
      expect(await one(S_C3, `SELECT COUNT(*) n FROM ${t}`)).toBe(0);
    expect(
      await one(S_C3, "SELECT COUNT(*) n FROM product_images WHERE product_id <> 'mine'")
    ).toBe(0);
    expect(await inStore(S_C3, () => getJob(S_C3, jobId))).toMatchObject({ status: 'undone' });
    // the files: only the shared one is left
    const left = (await e.MEDIA_BUCKET.list({ prefix: `stores/${S_C3}/` })).objects;
    expect(left).toHaveLength(1);
    expect(shared.url.endsWith(left[0].key)).toBe(true);
    // another store's job is not reachable for publish or undo
    await expect(inStore(S_B, () => publishImport(S_B, jobId, {}))).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(inStore(S_B, () => undoImport(S_B, jobId))).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});
