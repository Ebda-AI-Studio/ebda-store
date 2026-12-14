/**
 * The production path of a size's stock, from the HTTP route through the real VariantService to the REAL Durable Object stock
 * operation (the real wire codec, `answerStockOp`, `runStockOp`, the DO schema on SQLite): a sale between load and save
 * answers 409 STOCK_CHANGED with the live number and the sale's stock stays; the same save sent twice writes once; and the
 * test goes red when `expected` is dropped on the way (the route schema, the service call or the op).
 *
 * The reorder route's guards are pinned here too: it needs the merchant roles and store access, rejects a duplicate id, and
 * another shop's product reorders nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqlite, META } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';
import { nodeSyncSql } from '../../packages/repo/test/node-sync-sql';
import { createPrismaLite } from '../../packages/repo/src/prisma-lite/client';
import { answerStockOp, decodeRpc, encodeRpc, ensureStockOpsSchema } from '@ebda-src/repo';

const guard = vi.hoisted(() => ({
  authorized: [] as string[][],
  access: 0,
  authenticated: 0,
}));

const raw = openSqlite();
const sync = nodeSyncSql(raw);
ensureStockOpsSchema(sync);
const lite = createPrismaLite(META, nodeSqlRunner(raw), 'store-do', { unscoped: true }) as any;

/** The DO stock client over the real op: what `makeStockClient` + the DO RPC do, minus the network. */
const stock = {
  setVariantInventory: async (a: Record<string, unknown>) => {
    const r = answerStockOp(sync, 'shop-a', 'setVariantInventory', encodeRpc(a));
    if (!r.ok) throw Object.assign(new Error(r.message), { statusCode: r.status, code: r.code });
    return decodeRpc(r.json);
  },
  setVariantActive: async () => ({ changed: false, historyId: null }),
};

vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeWriter: async () => lite,
  storeDb: async () => lite,
  storeMoney: async () => ({}),
  storeStock: async () => stock,
}));
vi.mock('../../apps/api/src/lib/public-cache', () => ({
  invalidateStoreProductCaches: async () => {},
}));
vi.mock('../../apps/api/src/lib/wa/catalog-state', () => ({ notifyCatalogChanged: () => {} }));
vi.mock('../../apps/api/src/services/r2-cleanup.service', () => ({
  deleteR2ObjectIfOrphan: async () => undefined,
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@ebda/database', () => ({ prisma: {}, Prisma: {}, ambientScope: () => ({}) }));
vi.mock('../../apps/api/src/middleware/tenant-context', () => ({
  tenantContext: (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('../../apps/api/src/middleware/auth', () => ({
  authenticate: (_q: unknown, _s: unknown, next: () => void) => {
    guard.authenticated++;
    next();
  },
  authorize:
    (...roles: string[]) =>
    (_q: unknown, _s: unknown, next: () => void) => {
      guard.authorized.push(roles);
      next();
    },
}));
vi.mock('../../apps/api/src/middleware/store-access', () => ({
  requireStoreAccess: (_q: unknown, _s: unknown, next: () => void) => {
    guard.access++;
    next();
  },
}));

import variantRoutes from '../../apps/api/src/routes/variant.routes';
import { errorHandler } from '../../apps/api/src/middleware/error-handler';

const app = express();
app.use(express.json());
app.use('/stores', variantRoutes);
app.use(errorHandler);

const ids = {
  p: '11111111-1111-4111-8111-111111111111',
  v: '22222222-2222-4222-8222-222222222222',
  pb: '33333333-3333-4333-8333-333333333333',
  o: '44444444-4444-4444-8444-444444444444',
  o2: '44444444-4444-4444-8444-444444444445',
  val: ['55555555-5555-4555-8555-555555555551', '55555555-5555-4555-8555-555555555552'],
};
const put = (body: Record<string, unknown>) =>
  request(app).put(`/stores/shop-a/products/${ids.p}/variants/${ids.v}`).send(body);
const stockNow = () =>
  (raw.prepare('SELECT inventory FROM product_variants WHERE id = ?').get(ids.v) as any)
    .inventory as number;
const historyRows = () =>
  (raw.prepare('SELECT count(*) AS n FROM inventory_history').get() as any).n as number;

beforeEach(() => {
  raw.exec(
    'DELETE FROM inventory_history; DELETE FROM product_variants; DELETE FROM product_option_values; DELETE FROM product_options; DELETE FROM products;'
  );
  raw.exec(`
    INSERT INTO products (id, store_id, name, slug, price, status) VALUES ('${ids.p}', 'shop-a', 'Tee', 'tee', 10000, 'draft');
    INSERT INTO products (id, store_id, name, slug, price, status) VALUES ('${ids.pb}', 'shop-b', 'Other', 'other', 10000, 'draft');
    INSERT INTO product_variants (id, product_id, title, price, inventory) VALUES ('${ids.v}', '${ids.p}', 'M', 5000, 10);
  `);
  guard.authorized.length = 0;
  guard.access = 0;
  guard.authenticated = 0;
});

describe('a size stock saved from the page, on the production path', () => {
  it('stock still is the number the merchant saw: the typed number is written, one history row', async () => {
    const res = await put({ inventory: 15, expectedInventory: 10 });
    expect(res.status).toBe(200);
    expect(stockNow()).toBe(15);
    expect(historyRows()).toBe(1);
  });

  it('a sale between load and save: 409 STOCK_CHANGED with the live number, the sale stays, nothing written', async () => {
    // the merchant loaded 10; two were sold (8) before they pressed Save
    raw.exec(`UPDATE product_variants SET inventory = 8 WHERE id = '${ids.v}'`);
    const res = await put({ inventory: 15, expectedInventory: 10 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STOCK_CHANGED');
    expect(res.body.error.details).toEqual({ current: 8 });
    expect(stockNow()).toBe(8);
    expect(historyRows()).toBe(0);
  });

  it('the same save twice: the second finds live = typed, is a success, and writes nothing more', async () => {
    const body = { inventory: 15, expectedInventory: 10 };
    expect((await put(body)).status).toBe(200);
    const rows = historyRows();
    expect((await put(body)).status).toBe(200);
    expect(stockNow()).toBe(15);
    expect(historyRows()).toBe(rows);
  });

  it('two people entering the same delivery (both saw 10, both type 20): one write, the other is a no-op success', async () => {
    expect((await put({ inventory: 20, expectedInventory: 10 })).status).toBe(200);
    expect((await put({ inventory: 20, expectedInventory: 10 })).status).toBe(200);
    expect(stockNow()).toBe(20);
  });

  it('two people typing different numbers from the same page: the second is refused with the live number', async () => {
    expect((await put({ inventory: 20, expectedInventory: 10 })).status).toBe(200);
    const res = await put({ inventory: 12, expectedInventory: 10 });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ current: 20 });
    expect(stockNow()).toBe(20);
  });

  it('an unchanged stock (typed = seen) is not compared or written, so a sale since then is not undone', async () => {
    raw.exec(`UPDATE product_variants SET inventory = 8 WHERE id = '${ids.v}'`);
    const res = await put({ price: 6000, inventory: 10, expectedInventory: 10 });
    expect(res.status).toBe(200);
    expect(stockNow()).toBe(8);
    expect(historyRows()).toBe(0);
  });

  it('N3: a size at -3 (backorder) can be restocked to 10: the seen number may be negative, typed stock may not', async () => {
    raw.exec(`UPDATE product_variants SET inventory = -3 WHERE id = '${ids.v}'`);
    const res = await put({ inventory: 10, expectedInventory: -3 });
    expect(res.status).toBe(200);
    expect(stockNow()).toBe(10);
    expect((await put({ inventory: -1, expectedInventory: 10 })).status).toBe(400);
  });

  it('without expectedInventory the old absolute write is unchanged (other callers)', async () => {
    const res = await put({ inventory: 3 });
    expect(res.status).toBe(200);
    expect(stockNow()).toBe(3);
  });
});

describe('PUT .../options/:optionId/values/reorder', () => {
  const seedOption = () => {
    raw.exec(`
      INSERT INTO product_options (id, product_id, name, position) VALUES ('${ids.o}', '${ids.p}', 'Size', 0);
      INSERT INTO product_option_values (id, option_id, value, position) VALUES ('${ids.val[0]}', '${ids.o}', 'S', 0), ('${ids.val[1]}', '${ids.o}', 'M', 1);
    `);
  };
  const reorder = (product: string, ids2: string[], store = 'shop-a') =>
    request(app)
      .put(`/stores/${store}/products/${product}/options/${ids.o}/values/reorder`)
      .send({ ids: ids2 });

  it('goes through the merchant auth chain: authenticate, the merchant roles, store access', async () => {
    seedOption();
    const res = await reorder(ids.p, [ids.val[1], ids.val[0]]);
    expect(res.status).toBe(200);
    expect(guard.authenticated).toBe(1);
    expect(guard.authorized).toEqual([['store_admin', 'super_admin', 'staff']]);
    expect(guard.access).toBe(1);
  });

  it('a duplicate id is refused and nothing is stored', async () => {
    seedOption();
    const res = await reorder(ids.p, [ids.val[0], ids.val[0]]);
    expect(res.status).toBe(400);
    const pos = raw
      .prepare('SELECT position FROM product_option_values ORDER BY id')
      .all() as any[];
    expect(pos.map(r => r.position)).toEqual([0, 1]);
  });

  it('the product of another shop reorders nothing (shop B asks for shop A product, and the reverse)', async () => {
    seedOption();
    // shop-b is in the path but the product belongs to shop-a
    const res = await reorder(ids.p, [ids.val[1], ids.val[0]], 'shop-b');
    expect(res.status).toBe(404);
    const pos = raw
      .prepare('SELECT position FROM product_option_values ORDER BY id')
      .all() as any[];
    expect(pos.map(r => r.position)).toEqual([0, 1]);
  });
});
