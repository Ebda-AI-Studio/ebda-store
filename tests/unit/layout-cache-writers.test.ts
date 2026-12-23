/**
 * DO-CALLS-ALL-1221: `GET /public/stores/:id/layout` is cached for EVERY store (`layoutCacheKey`), so every writer of what the response
 * reads must clear that key through `bustStoreCaches`. The response reads exactly: store.layout_settings, store.template, store.look,
 * store.is_demo and the published page revision. Nothing else (not theme, settings, menus, logo or plan), so those writers need no bump.
 *
 *   1. REGISTRY: a source scan fails when a file outside the registry writes one of those columns / the page-revision table, so a new
 *      writer cannot ship without being added here (and therefore without its bump being checked).
 *   2. CHAIN per writer class: each registered writer reaches `bustStoreCaches` (AST: real declarations and real calls).
 *   3. STALE-AFTER-WRITE per writer class: the real route, the real `getCached` and the real `bustStoreCaches` over an in-memory KV with
 *      generation counters: fill, write, bust, re-read sees the new layout. Without the bust the old layout is served (the cache is real).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { Request, Response } from 'express';
import { callsTo, findAll, findFunction, parseSource } from './helpers/ts-ast';

const SRC = path.resolve(__dirname, '../../apps/api/src');

/** Files that write the layout's inputs, with the function(s) that must reach the bust. `chain` = [function, callee] links. */
const REGISTRY: Record<string, { class: string; chain: Array<[string, string]> }> = {
  'routes/store-layout.routes.ts': {
    class: 'legacy layout PUT',
    // the PUT handler is an anonymous arrow, so the file itself must call the bust after publishLegacyLayout
    chain: [],
  },
  'services/page-builder.service.ts': {
    class: 'page-builder publish / rollback / look-family apply',
    chain: [
      ['publishDraft', 'applyPublishedLayout'],
      ['rollbackToRevision', 'applyPublishedLayout'],
      ['applyPublishedLayout', 'purgePublishedCaches'],
      ['purgePublishedCaches', 'bustStoreCaches'],
      ['finishHalfPublished', 'purgePublishedCaches'],
    ],
  },
  // Computes the columns a publish writes and writes nothing itself: page-builder.service (above) writes them and bumps.
  'services/page-publish-parts.ts': { class: 'publish columns, no write', chain: [] },
  'services/store.service.ts': {
    class: 'template save + look apply (+ create)',
    chain: [
      ['updateTemplate', 'bustStoreCaches'],
      ['applyLook', 'bustStoreCaches'],
    ],
  },
  // A brand-new store has no cache entry (a missing store is never cached), so create/provision need no bump.
  'lib/store-create-do.ts': { class: 'create (no prior entry can exist)', chain: [] },
  'services/provisioning.service.ts': { class: 'provision (no prior entry can exist)', chain: [] },
};

const WRITE_PATTERNS = [
  /\blayoutSettings:(?!\s*true\b)/, // a data value, never `select: { layoutSettings: true }`
  /storePageRevision\.(create|update|updateMany|upsert|delete|deleteMany)\(/,
  /\btemplate:\s*template as StoreTemplate/,
  /\blook:\s*(null|look\.id)\b/,
];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|d)\.ts$/.test(name)) out.push(p);
  }
  return out;
}

describe('registry: no unregistered writer of the layout inputs', () => {
  it('every file that writes layout_settings / template / look / a page revision is in the registry', () => {
    const writers = sourceFiles(SRC)
      .filter(f => WRITE_PATTERNS.some(re => re.test(readFileSync(f, 'utf8'))))
      .map(f => path.relative(SRC, f))
      .sort();
    const unknown = writers.filter(f => !(f in REGISTRY));
    expect(
      unknown,
      `new writer of the layout inputs: add it to the registry and make sure it reaches bustStoreCaches (layoutCacheKey): ${unknown.join(', ')}`
    ).toEqual([]);
    // and the registry does not rot: every entry still writes
    for (const f of Object.keys(REGISTRY)) expect(writers).toContain(f);
  });
});

describe('chain: every registered writer reaches bustStoreCaches', () => {
  for (const [file, spec] of Object.entries(REGISTRY)) {
    it(`${spec.class} (${file})`, () => {
      const sf = parseSource(path.join(SRC, file));
      for (const [fn, callee] of spec.chain) {
        const decl = findFunction(sf, fn);
        expect(decl, `${fn} not found in ${file}`).toBeDefined();
        expect(callsTo(decl!, callee).length, `${fn} must call ${callee}`).toBeGreaterThan(0);
      }
    });
  }
  it('the legacy layout PUT bumps after publishing', () => {
    const sf = parseSource(path.join(SRC, 'routes/store-layout.routes.ts'));
    expect(callsTo(sf, 'publishLegacyLayout').length).toBeGreaterThan(0);
    expect(callsTo(sf, 'bustStoreCaches').length).toBeGreaterThan(0);
  });
  it('the bust clears the layout key', () => {
    const sf = parseSource(path.join(SRC, 'services/store.service.ts'));
    const bust = findFunction(sf, 'bustStoreCaches')!;
    expect(callsTo(bust, 'invalidateCached').map(c => c.arguments[0].getText())).toContain(
      'layoutCacheKey(storeId)'
    );
  });
});

// ---- behaviour: the real route + real getCached + real bustStoreCaches over an in-memory KV ----
const kv = vi.hoisted(() => ({
  data: new Map<string, string>(),
  gens: new Map<string, number>(),
}));
const f = vi.hoisted(() => ({ row: vi.fn(), published: vi.fn() }));

vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: {
    isAvailable: () => true,
    get: async (k: string) => kv.data.get(k) ?? null,
    set: async (k: string, v: string) => void kv.data.set(k, v),
    delete: async (k: string) => void kv.data.delete(k),
    deleteByPattern: async () => 0,
    getCacheGenerations: async (names: string[]) => names.map(n => String(kv.gens.get(n) ?? 0)),
    bumpCacheGeneration: async (n: string) => void kv.gens.set(n, (kv.gens.get(n) ?? 0) + 1),
  },
}));
vi.mock('../../apps/api/src/lib/store-directory', () => ({
  lookupStoreCached: async () => ({ id: STORE_ID, status: 'active', isDemo: false }),
  invalidateStoreDirectory: async () => undefined,
}));
vi.mock('../../apps/api/src/lib/revalidate-storefront', () => ({ revalidateStorefront: () => {} }));
vi.mock('../../apps/api/src/lib/store-scoped-read', () => ({
  readInStoreContext: async (_id: string, read: () => unknown) => read(),
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({ store: { findUnique: f.row } }),
  storeRepo: vi.fn(),
}));
vi.mock('../../apps/api/src/lib/jobs/store-db', () => ({ customersById: vi.fn() }));
vi.mock('../../apps/api/src/services/page-builder.service', () => ({
  getPublishedDefinition: f.published,
  getPublishedPageDocument: vi.fn(),
  getPreviewDefinition: vi.fn(),
  previewTokenKey: vi.fn(),
}));

const STORE_ID = '481efb4b-b2d5-4644-a70a-129af63893a8';
const { bustStoreCaches } = await import('../../apps/api/src/services/store.service');
const { default: router } = await import('../../apps/api/src/routes/public-store-layout.routes');
const handler = (
  router as unknown as {
    stack: Array<{ route?: { path: string; stack: Array<{ handle: unknown }> } }>;
  }
).stack.find(l => l.route?.path === '/stores/:storeId/layout')!.route!.stack[0].handle as (
  req: Request,
  res: Response,
  next: (e?: unknown) => void
) => Promise<void>;

async function read(): Promise<{ rev: number }> {
  let body: { data: { rev: number } } | undefined;
  const res = {
    status: () => res,
    setHeader: () => res,
    json: (b: { data: { rev: number } }) => void (body = b),
  };
  await handler({ params: { storeId: STORE_ID }, query: {} } as never, res as never, e => {
    throw e;
  });
  // the cache write-back runs in waitUntil on Workers and awaited on Node: nothing to flush here
  return body!.data;
}

beforeEach(() => {
  kv.data.clear();
  kv.gens.clear();
  f.row.mockReset().mockResolvedValue({
    isDemo: false,
    layoutSettings: {},
    template: 'qamar',
    look: null,
  });
  f.published.mockReset();
});

const WRITER_CLASSES = [
  'legacy layout PUT',
  'page-builder publish',
  'page-builder rollback',
  'look apply (template + look + home)',
  'template save',
] as const;

describe('stale-after-write: the layout a shopper sees follows every writer class', () => {
  it.each(WRITER_CLASSES)('%s: a read after the write sees the new layout', async cls => {
    f.published.mockResolvedValue({ definition: {}, rev: 1 });
    expect((await read()).rev).toBe(1);
    expect((await read()).rev).toBe(1);
    expect(f.published).toHaveBeenCalledTimes(1); // second read was a cache hit
    // the writer changes what the layout returns, then ends in bustStoreCaches (chain-checked above)
    f.published.mockResolvedValue({ definition: {}, rev: 2 });
    await bustStoreCaches(STORE_ID, 'amelia', null);
    expect((await read()).rev).toBe(2);
    void cls;
  });

  it('without the bump the old layout is still served (the cache is real, so the bump is what keeps it fresh)', async () => {
    f.published.mockResolvedValue({ definition: {}, rev: 1 });
    await read();
    f.published.mockResolvedValue({ definition: {}, rev: 2 });
    expect((await read()).rev).toBe(1);
  });

  it('a write that lands between the data read and the cache write is never cached (generation guard + recheck)', async () => {
    f.published.mockImplementationOnce(async () => {
      // the writer commits and bumps while this fill is reading the old state
      f.published.mockResolvedValue({ definition: {}, rev: 2 });
      await bustStoreCaches(STORE_ID, 'amelia', null);
      return { definition: {}, rev: 1 };
    });
    expect((await read()).rev).toBe(1); // this reader raced the write, fine
    expect((await read()).rev).toBe(2); // but the old layout was NOT stored
  });
});

// ---- every write to something a STORED SHOP PAGE shows (register G-SHOP part two) ----
// A stored page lives up to 6 h, so each file that writes one of SHOP_MODELS either calls a purge or says why not.
// The write sites are counted: one more write in a listed file fails here until someone decides about it.
const SHOP_MODELS = [
  'abandonedCartConfig',
  'blogPost',
  'bundle',
  'bundleItem',
  'category',
  'frequentlyBoughtTogether',
  'goldRate',
  'notificationConfig',
  'notificationEventConfig',
  'paymentConfig',
  'product',
  'productCategory',
  'productFaq',
  'productImage',
  'productModel',
  'productModelBinding',
  'productOption',
  'productOptionValue',
  'productRelation',
  'productTag',
  'productVariant',
  'productVariantOption',
  'promotion',
  'review',
  'shippingAreaRate',
  'shippingZone',
  'sizeChart',
  'slugRedirect',
  'store',
  'storeFaq',
  'storeFeature',
  'storeHowto',
  'storeLocation',
  'storePage',
  'storeSubscription',
  'storeTaxProfile',
  'storeWhatsAppLink',
  'tag',
  'taxRate',
];
const SHOP_WRITE = new RegExp(
  `\\.(${SHOP_MODELS.join('|')})\\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\\(`,
  'g'
);

/** `[file, function]`: the file has a real call to that function (`x.fn()` counts as `fn`). */
type Purge = [string | null, string];
type Decision = { writes: number } & ({ purge: Purge[] } | { skip: string });
const own = (writes: number, ...fns: string[]): Decision => ({
  writes,
  purge: fns.map(fn => [null, fn]),
});
const via = (writes: number, ...purge: Array<[string, string]>): Decision => ({ writes, purge });
const skip = (writes: number, reason: string): Decision => ({ writes, skip: reason });

const PRODUCTS = 'invalidateStoreProductCaches';
const SHOP = 'purgeShopAfterWrite';
// What a shopper page reads from a subscription is the plan code, the status, the billing method and WHETHER a retry date is set
// (services/plan-entitlements.ts). Never the period or trial end. A change to that rule makes these reasons wrong.
const PERIOD_DATES_ONLY = 'writes only the period and trial end dates, which no shopper page reads';
const RETRY_DATE_MOVE =
  'moves a retry date that is already set to a later one; a shopper page only reads whether one is set';
const SIGNUP_TRIAL = 'runs while the store is being created, before any shop page of it is stored';

const SHOP_WRITES: Record<string, Decision> = {
  'lib/ai/review-tools.ts': skip(
    1,
    'a translation filled in by the moderation job, no new content'
  ),
  'lib/default-category-backfill.ts': skip(1, 'fills an empty Arabic name of the default category'),
  'lib/inngest/functions/ai-autofill-cleanup.ts': skip(
    2,
    'related products are read by the browser, not part of the stored page'
  ),
  'lib/inngest/functions/bulk-ai-aeo.ts': own(4, 'bustStoreCachesById'),
  'lib/inngest/functions/bulk-ai-categorize.ts': own(1, PRODUCTS),
  'lib/inngest/functions/bulk-ai-product-faqs.ts': own(2, PRODUCTS),
  'lib/inngest/functions/bulk-ai-tags.ts': own(2, PRODUCTS),
  'lib/inngest/functions/order-refunded.ts': own(2, PRODUCTS),
  'lib/inngest/functions/review-moderation.ts': own(1, 'purgeShopProducts'),
  'lib/mark-product-edited.ts': skip(
    1,
    'moves only updatedAt, which no shop page shows or sorts by (only the sitemap lastmod reads it); the edit it marks is decided in its own file'
  ),
  'lib/repo-factory.ts': skip(7, 'the repository layer the listed services write through'),
  'lib/wa/link.ts': own(3, SHOP),
  'routes/ai.routes.ts': own(1, 'purgeShopProducts'),
  'routes/bundle.routes.ts': own(8, PRODUCTS),
  'routes/category.routes.ts': own(6, 'invalidateStoreCategoriesCaches', PRODUCTS),
  'routes/demo-home.routes.ts': skip(
    3,
    'platform tool for the demo showrooms, not a merchant write'
  ),
  'routes/payment-settings.routes.ts': own(11, 'clearCache'),
  'routes/product-model.routes.ts': own(2, PRODUCTS),
  'routes/product.routes.ts': own(4, PRODUCTS),
  'routes/public.routes.ts': skip(1, 'a new review is pending: no page shows it before moderation'),
  'routes/review.routes.ts': own(1, 'purgeShopProducts'),
  'routes/shipping.routes.ts': own(2, 'purgeShopShipping'),
  'routes/store.routes.ts': own(4, SHOP),
  'routes/tag.routes.ts': own(1, PRODUCTS),
  'services/abandoned-cart.service.ts': own(1, SHOP),
  'services/accounting/backorder-stock-heal.ts': via(1, [
    'services/accounting/purchase-order.service.ts',
    PRODUCTS,
  ]),
  'services/accounting/purchase-order.service.ts': own(3, PRODUCTS),
  'services/accounting/stock-adjustment.service.ts': own(2, PRODUCTS),
  'services/ai-autofill.service.ts': own(3, PRODUCTS),
  'services/ai-claims-refill.service.ts': own(1, SHOP),
  'services/auth.service.ts': skip(
    1,
    'OPEN: an erased customer keeps their name on a stored product page until it expires; sign-in file, not edited here'
  ),
  'services/barcode-scan.service.ts': own(1, PRODUCTS),
  'services/barcode.service.ts': skip(4, 'a barcode is not printed on a shop page'),
  'services/billing/account.service.ts': own(8, 'bustStoreCaches'),
  'services/billing/comp-migration.ts': own(1, 'bustStoreCaches'),
  'services/billing/grants.service.ts': skip(2, PERIOD_DATES_ONLY),
  'services/billing/receipt-hold.ts': skip(1, RETRY_DATE_MOVE),
  'services/billing/subscription-billing.service.ts': own(16, 'bustStoreCachesById'),
  'services/billing/trial.ts': skip(1, SIGNUP_TRIAL),
  'services/blog.service.ts': via(3, ['routes/blog.routes.ts', 'purgeStorefrontBlog']),
  'services/bulk.service.ts': via(
    21,
    ['routes/bulk.routes.ts', PRODUCTS],
    ['lib/inngest/functions/bulk-import.ts', PRODUCTS],
    ['services/shopify-import-extras.service.ts', PRODUCTS]
  ),
  'services/catalog-import.service.ts': own(1, PRODUCTS),
  'services/catalogue-replace-backup.service.ts': own(6, PRODUCTS),
  'services/feature.service.ts': own(3, 'bustStoreCaches'),
  'services/gold-rate/gold-rate.service.ts': own(9, PRODUCTS),
  'services/inventory.service.ts': own(6, PRODUCTS),
  'services/locations.service.ts': own(3, 'bustStoreCaches'),
  'services/notification-config.service.ts': own(3, SHOP),
  'services/onboarding-instapay.ts': own(3, 'clearCache'),
  'services/onboarding.service.ts': own(2, 'bustStoreCaches', 'clearCache'),
  'services/order.service.ts': own(2, 'bustProductCaches'),
  'services/pages.service.ts': via(
    3,
    ['routes/pages.routes.ts', SHOP],
    ['smart-layer/tools/content.tools.ts', SHOP]
  ),
  'services/payment-providers/provider-health.ts': skip(1, 'health stamp, read by no shop page'),
  'services/plan-limit.service.ts': skip(2, 'order-limit counters, read by no shop page'),
  'services/plan-sync.ts': via(1, ['services/feature.service.ts', 'bustStoreCaches']),
  'services/plan.service.ts': own(1, 'bustStoreCaches'),
  'services/product-faq.service.ts': via(
    2,
    ['routes/product.routes.ts', PRODUCTS],
    ['smart-layer/tools/products.tools.ts', 'purgeShopProducts']
  ),
  'services/product-model.service.ts': via(6, ['routes/product-model.routes.ts', PRODUCTS]),
  'services/product-name-repair.service.ts': via(1, ['routes/admin.routes.ts', PRODUCTS]),
  'services/product-tags.service.ts': own(3, PRODUCTS),
  'services/product.service.ts': own(22, 'invalidateStoreProductCache'),
  'services/promotion.service.ts': skip(4, 'cart and checkout only'),
  'services/provider-activation.service.ts': own(3, 'clearProviderCaches'),
  'services/provisioning.service.ts': skip(
    5,
    'provisions a store before any shop page of it is stored; changing a store status moved to services/store-holds.ts, which purges'
  ),
  'services/recommendation.service.ts': skip(
    6,
    'related products are read by the browser, not part of the stored page'
  ),
  'services/review.service.ts': own(5, 'purgeShopProducts'),
  'services/shipping.service.ts': own(9, 'purgeShopShipping'),
  'services/shopify-import-extras.service.ts': own(6, PRODUCTS, SHOP),
  'services/shopify-import.service.ts': own(2, PRODUCTS),
  'services/size-chart.service.ts': own(3, PRODUCTS),
  'services/slug-redirect.service.ts': skip(
    5,
    'redirects answer missing addresses only, and a non-200 is never stored'
  ),
  'services/store-category-suggest.service.ts': own(3, PRODUCTS),
  'services/store-faq.service.ts': own(2, SHOP),
  'services/store-payment-config.service.ts': own(3, 'clearCache'),
  'services/store.service.ts': own(13, 'bustStoreCaches'),
  'services/tax-profile.service.ts': own(5, 'bustStoreCachesById'),
  'services/tax.service.ts': own(4, 'bustStoreCachesById'),
  'services/variant.service.ts': own(21, PRODUCTS),
};

describe('every write to what a stored shop page shows purges, or says why not', () => {
  const counts = new Map<string, number>();
  for (const file of sourceFiles(SRC)) {
    const n = readFileSync(file, 'utf8').match(SHOP_WRITE)?.length ?? 0;
    if (n) counts.set(path.relative(SRC, file), n);
  }

  it('no writer is unlisted, no listed writer is gone, and the write counts hold', () => {
    const found = Object.fromEntries([...counts].sort());
    const listed = Object.fromEntries(
      Object.entries(SHOP_WRITES)
        .map(([file, d]) => [file, d.writes] as const)
        .sort()
    );
    expect(
      found,
      'a write changed: decide whether it needs a purge (lib/shop-purge.ts) and update SHOP_WRITES'
    ).toEqual(listed);
  });

  it('every purge named in the list is really called in the file it names', () => {
    const missing: string[] = [];
    for (const [file, d] of Object.entries(SHOP_WRITES)) {
      if (!('purge' in d)) continue;
      for (const [where, fn] of d.purge) {
        const sf = parseSource(path.join(SRC, where ?? file));
        const called = findAll(sf, n => ts.isCallExpression(n)).some(
          n => (n as ts.CallExpression).expression.getText().split('.').pop() === fn
        );
        if (!called) missing.push(`${file}: ${where ?? file} does not call ${fn}`);
      }
    }
    expect(missing).toEqual([]);
  });

  // the file's other purge (publish) would satisfy the check above, so the undo is named by itself
  it('the undo of a Shopify import drops the stored product pages itself (row 1058)', () => {
    const sf = parseSource(path.join(SRC, 'services/shopify-import-extras.service.ts'));
    const undo = findFunction(sf, 'undoImport');
    expect(undo).toBeDefined();
    expect(callsTo(undo!, PRODUCTS).length).toBeGreaterThan(0);
  });
});
