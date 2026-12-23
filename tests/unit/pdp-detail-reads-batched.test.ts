/**
 * PERF-PDP-FOLD (DO calls per request): a product page fill sends the reads that only need the product row (rating aggregate,
 * B2B price tiers, gold-rate spec) together, so the StoreDO transport folds them into ONE `query` RPC (repo-factory
 * `coalesceReads`). Before, they ran one after another: detail, rating, tiers (entitled stores), gold spec = 3-4 RPCs.
 *
 * Runs the real `ProductService.getPublicBySlug` / `getPublicById` and the real gold-rate reads on the StoreDO schema (node:sqlite
 * through prisma-lite) behind the real DO client (`createDoClient`) over the real coalescing transport, counting RPCs. The payload
 * is pinned byte for byte by a snapshot recorded on the sequential implementation (the order of keys included).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSqlite, insertSqlite, META } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';
import { createPrismaLite } from '../../packages/repo/src/prisma-lite/client';
import { createDoClient } from '../../packages/repo/src/rpc/client';
import { runReads } from '../../packages/repo/src/rpc/reads';
import { encodeRpc, decodeRpc } from '../../packages/repo/src/rpc/codec';

const STORE = '11111111-1111-4111-8111-111111111111';
const db = openSqlite();
const lite = createPrismaLite(META, nodeSqlRunner(db), 'store-do', { unscoped: true }) as never;
const h = vi.hoisted(() => ({
  rpcs: [] as string[][],
  features: new Set<string>(),
  failModel: null as string | null,
  storeAsked: 0,
  storeGate: undefined as Promise<void> | undefined,
}));

vi.mock('../../apps/api/src/lib/repo-factory', async () => {
  const { coalesceReads } = await vi.importActual<
    typeof import('../../apps/api/src/lib/repo-factory')
  >('../../apps/api/src/lib/repo-factory');
  const send = coalesceReads(
    async queries => {
      const models = (queries as Array<{ model: string }>).map(q => q.model);
      h.rpcs.push(models);
      if (h.failModel && models.includes(h.failModel))
        return { ok: false, code: 'PRISMA_LITE', message: 'read failed' };
      return runReads(lite, queries as never) as never;
    },
    encodeRpc,
    decodeRpc
  );
  const client = createDoClient(send as never) as unknown as Record<string, unknown>;
  // the D1 `Store` record is not in the DO schema (storeRefFor reads it through the store's own backend): answer it here
  const withStore = new Proxy(client, {
    get: (t, prop) =>
      prop === 'store'
        ? {
            findUnique: async () => {
              h.storeAsked += 1;
              await h.storeGate;
              return { id: STORE, name: 'Gold house', slug: 'gold-house' };
            },
          }
        : t[prop as string],
  });
  return {
    storeDb: async () => withStore,
    storeWriter: async () => withStore,
    storeRepo: async () => ({ backend: 'do', db: withStore }),
  };
});
vi.mock('../../apps/api/src/lib/customer-directory', () => ({
  customerRows: async (_s: string, ids: string[]) =>
    ids.map(id => ({ id, firstName: 'Mona', lastName: 'Adel' })),
}));
vi.mock('../../apps/api/src/services/feature.service', () => ({
  featureService: { isFeatureEnabled: async (_s: string, key: string) => h.features.has(key) },
}));

const { ProductService } = await import('../../apps/api/src/services/product.service');

const T0 = new Date('2026-12-01T10:00:00.000Z');
beforeAll(() => {
  // a review's order row and a current rate's history row are not part of this fixture
  db.exec('PRAGMA foreign_keys = OFF');
  insertSqlite(db, 'Product', [
    {
      id: 'p-gold',
      storeId: STORE,
      name: 'Gold ring',
      slug: 'gold-ring',
      price: 900000,
      status: 'active',
      inventory: 3,
      hasVariants: true,
      pricingMode: 'gold_rate',
      goldKarat: 21,
      goldWeightMg: 4200,
      makingChargeType: 'fixed',
      makingChargeValue: 15000,
      moq: 2,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      id: 'p-plain',
      storeId: STORE,
      name: 'Scarf',
      slug: 'scarf',
      price: 25000,
      status: 'active',
      inventory: 9,
      createdAt: T0,
      updatedAt: T0,
    },
  ]);
  insertSqlite(db, 'ProductVariant', [
    {
      id: 'v-gold-1',
      productId: 'p-gold',
      title: 'Size 7',
      price: 880000,
      inventory: 2,
      isActive: true,
      position: 0,
      pricingMode: 'gold_rate',
      goldKarat: 21,
      goldWeightMg: 4000,
    },
    {
      id: 'v-gold-2',
      productId: 'p-gold',
      title: 'Size 8',
      inventory: 1,
      isActive: true,
      position: 1,
    },
  ]);
  insertSqlite(db, 'Review', [
    {
      id: 'r-1',
      storeId: STORE,
      productId: 'p-gold',
      orderId: 'o-1',
      customerId: 'c-1',
      rating: 5,
      title: 'Lovely',
      body: 'Shines',
      verifiedPurchase: true,
      status: 'published',
      createdAt: T0,
      updatedAt: T0,
    },
    {
      id: 'r-2',
      storeId: STORE,
      productId: 'p-gold',
      orderId: 'o-2',
      rating: 4,
      body: 'Good',
      verifiedPurchase: true,
      status: 'published',
      createdAt: T0,
      updatedAt: T0,
    },
  ]);
  insertSqlite(db, 'ProductPriceTier', [
    {
      id: 't-1',
      storeId: STORE,
      productId: 'p-gold',
      variantId: null,
      groupId: null,
      minQty: 5,
      priceMinor: 850000,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      id: 't-2',
      storeId: STORE,
      productId: 'p-gold',
      variantId: 'v-gold-1',
      groupId: null,
      minQty: 3,
      priceMinor: 870000,
      createdAt: T0,
      updatedAt: T0,
    },
  ]);
  insertSqlite(db, 'GoldRateSettings', [
    { storeId: STORE, enabled: true, showBreakdown: true, maxAgeMinutes: 120, updatedAt: T0 },
  ]);
  insertSqlite(db, 'GoldRateCurrent', [
    { storeId: STORE, karat: 21, rateId: 'rate-21', ratePerGram: 410000, appliedAt: T0 },
  ]);
});
beforeEach(() => {
  h.rpcs.length = 0;
  h.features.clear();
  h.failModel = null;
  h.storeAsked = 0;
  h.storeGate = undefined;
});

describe('PDP fill: reads after the detail row go out as ONE StoreDO RPC', () => {
  it('gold product, B2B entitled, by slug: detail, then one folded call (+ the gold rates the spec asks for)', async () => {
    h.features.add('b2b.wholesale');
    const pdp = await ProductService.getPublicBySlug(STORE, 'gold-ring');
    expect(JSON.stringify(pdp)).toMatchSnapshot();
    expect(h.rpcs).toHaveLength(3);
    expect(h.rpcs[0]).toEqual(['Product']);
    expect([...h.rpcs[1]].sort()).toEqual(['Product', 'ProductPriceTier', 'Review'].sort());
    expect([...h.rpcs[2]].sort()).toEqual(['GoldRateCurrent', 'GoldRateSettings']);
  });

  it('gold product, not entitled, by id: same payload rules (no tiers shown), same two-step shape', async () => {
    const pdp = await ProductService.getPublicById(STORE, 'p-gold');
    expect(JSON.stringify(pdp)).toMatchSnapshot();
    expect((pdp as { priceTiers: unknown[] }).priceTiers).toEqual([]);
    expect(h.rpcs).toHaveLength(3);
    expect([...h.rpcs[1]].sort()).toEqual(['Product', 'ProductPriceTier', 'Review'].sort());
  });

  it('a plain product: TWO StoreDO RPCs in all (it used to be three, four with B2B)', async () => {
    h.features.add('b2b.wholesale');
    const pdp = await ProductService.getPublicBySlug(STORE, 'scarf');
    expect(JSON.stringify(pdp)).toMatchSnapshot();
    expect(h.rpcs).toHaveLength(2);
  });

  it('an unknown product is still a 404, after the detail read only', async () => {
    await expect(ProductService.getPublicBySlug(STORE, 'nope')).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(h.rpcs).toHaveLength(1);
    // a made-up address costs nothing more: the store record is asked only once there is a product
    expect(h.storeAsked).toBe(0);
  });

  it('the store record does not hold back the reads that follow the product row', async () => {
    let release = () => {};
    h.storeGate = new Promise<void>(resolve => {
      release = resolve;
    });
    const page = ProductService.getPublicBySlug(STORE, 'scarf');
    await vi.waitFor(() => expect(h.rpcs).toHaveLength(2), { timeout: 2000 });
    expect(h.storeAsked).toBe(1);
    release();
    await expect(page).resolves.toMatchObject({ store: { slug: 'gold-house' } });
  });

  it('a failed tier read fails the page only where the tiers are shown (as when it ran after the entitlement check)', async () => {
    h.failModel = 'ProductPriceTier';
    const plain = await ProductService.getPublicBySlug(STORE, 'scarf');
    expect((plain as { priceTiers: unknown[] }).priceTiers).toEqual([]);
    h.features.add('b2b.wholesale');
    await expect(ProductService.getPublicBySlug(STORE, 'scarf')).rejects.toThrow('read failed');
  });
});
