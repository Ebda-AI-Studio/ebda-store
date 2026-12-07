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
      1 + 30 + 30 + 2
    );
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
        "SELECT COUNT(*) n FROM shopify_import_items WHERE status = 'created' AND flags LIKE '%KEPT_CHANGED%'"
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

  it('at most 500 products per import, with a clear job message', async () => {
    const S = U(4);
    await liveStore(S);
    const many = Array.from({ length: 520 }, (_, i) => flat(1000 + i, { images: [] }));
    shop = newShop({
      pages: { 1: many.slice(0, 250), 2: many.slice(250, 500), 3: many.slice(500) },
    });
    const jobId = await start(S);
    await runAll(S, jobId, 400);
    expect(await one(S, 'SELECT COUNT(*) n FROM products')).toBe(500);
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
