/**
 * The bulk edit of sizes, from the rows the window shows to the REAL Durable Object stock op: only the fields the merchant
 * changed are sent, each stock with the number that was SEEN; "add or subtract" works from the shown number; a sale between
 * opening and saving refuses that size alone (409 STOCK_CHANGED with the live number) and leaves the other sizes saved.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqlite, META } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';
import { nodeSyncSql } from '../../packages/repo/test/node-sync-sql';
import { createPrismaLite } from '../../packages/repo/src/prisma-lite/client';
import { answerStockOp, decodeRpc, encodeRpc, ensureStockOpsSchema } from '@ebda-src/repo';

const guard = vi.hoisted(() => ({ authorized: [] as string[][], access: 0, authenticated: 0 }));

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

import {
  applyStockToAll,
  buildVariantPatches,
  rebaseAfterSave,
  sizeRowFromVariant,
} from '../../apps/admin/src/app/stores/[id]/products/[productId]/edit/_components/sizes-card-model';

const P = '11111111-1111-4111-8111-111111111111';
const V = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
];
const send = (variantId: string, body: Record<string, unknown>) =>
  request(app).put(`/stores/shop-a/products/${P}/variants/${variantId}`).send(body);
const stockOf = (id: string) =>
  (raw.prepare('SELECT inventory FROM product_variants WHERE id = ?').get(id) as any)
    .inventory as number;
const priceOf = (id: string) =>
  (raw.prepare('SELECT price FROM product_variants WHERE id = ?').get(id) as any).price as
    | number
    | null;

beforeEach(() => {
  raw.exec('DELETE FROM inventory_history; DELETE FROM product_variants; DELETE FROM products;');
  raw.exec(`
    INSERT INTO products (id, store_id, name, slug, price, status) VALUES ('${P}', 'shop-a', 'Tee', 'tee', 11000, 'draft');
    INSERT INTO product_variants (id, product_id, title, price, inventory) VALUES ('${V[0]}', '${P}', 'S', NULL, 10);
    INSERT INTO product_variants (id, product_id, title, price, inventory) VALUES ('${V[1]}', '${P}', 'M', 13000, 10);
    INSERT INTO product_variants (id, product_id, title, price, inventory) VALUES ('${V[2]}', '${P}', 'L', NULL, 10);
  `);
});

const shown = () =>
  V.map((id, i) =>
    sizeRowFromVariant(
      { id, title: ['S', 'M', 'L'][i], price: i === 1 ? 13000 : null, inventory: 10 },
      11000
    )
  );
const opts = { sameForAll: false, productPriceMinor: 11000, goldPriced: false };

describe('bulk edit of sizes on the production path', () => {
  it('add 5 to all: each size is sent with the seen number and NO price; a sale on M refuses M alone', async () => {
    const rows = applyStockToAll(shown(), 'adjust', 5).rows;
    const patches = buildVariantPatches(rows, opts);
    expect(patches.map(p => p.body)).toEqual([
      { inventory: 15, expectedInventory: 10 },
      { inventory: 15, expectedInventory: 10 },
      { inventory: 15, expectedInventory: 10 },
    ]);
    raw.exec(`UPDATE product_variants SET inventory = 7 WHERE id = '${V[1]}'`); // three sold since the window opened
    const answers = [];
    for (const p of patches) answers.push(await send(p.variantId, p.body));
    expect(answers.map(a => a.status)).toEqual([200, 409, 200]);
    expect(answers[1].body.error.details).toEqual({ current: 7 });
    expect(V.map(stockOf)).toEqual([15, 7, 15]);
    // a size that follows the product price stays null; the own price stays
    expect(V.map(priceOf)).toEqual([null, 13000, null]);
    // the screen: saved sizes are the new base, M keeps its typed number with the live one beside it
    const after = rebaseAfterSave(rows, patches, {
      saved: new Set([V[0], V[2]]),
      live: new Map([[V[1], 7]]),
      productPriceMinor: 11000,
    });
    expect(after.map(r => [r.stock, r.loadedStock, r.liveStock])).toEqual([
      ['15', 15, null],
      ['15', 10, 7],
      ['15', 15, null],
    ]);
  });

  it('B1: after a 409, "keep my number" sends the typed number with the LIVE number as seen, and it goes through', async () => {
    let rows = shown();
    rows[1] = { ...rows[1], stock: '12', stockTouched: true };
    const first = buildVariantPatches(rows, opts);
    raw.exec(`UPDATE product_variants SET inventory = 7 WHERE id = '${V[1]}'`); // 3 sold since the window opened
    const a1 = await send(first[0].variantId, first[0].body);
    expect(a1.status).toBe(409);
    rows = rebaseAfterSave(rows, first, {
      saved: new Set(),
      live: new Map([[V[1], 7]]),
      productPriceMinor: 11000,
    });
    expect(rows[1].liveStock).toBe(7);
    // the card's "keep my number" button (SizeConflict): the live number becomes the one compared against
    rows[1] = { ...rows[1], loadedStock: 7, liveStock: null, stockTouched: false };
    const second = buildVariantPatches(rows, opts);
    expect(second[0].body).toEqual({ inventory: 12, expectedInventory: 7 });
    expect((await send(second[0].variantId, second[0].body)).status).toBe(200);
    expect(stockOf(V[1])).toBe(12);
  });

  it('a double press of Save writes once: after the answer nothing is left to send', async () => {
    const rows = applyStockToAll(shown(), 'adjust', 5).rows;
    const patches = buildVariantPatches(rows, opts);
    for (const p of patches) expect((await send(p.variantId, p.body)).status).toBe(200);
    const saved = rebaseAfterSave(rows, patches, { saved: new Set(V), productPriceMinor: 11000 });
    expect(V.map(stockOf)).toEqual([15, 15, 15]);
    expect(buildVariantPatches(saved, opts)).toEqual([]);
  });

  it('add or subtract starts from what the field shows now, and never turns a negative into 0', () => {
    const typed = shown().map(r => ({ ...r, stock: '20', stockTouched: true }));
    expect(applyStockToAll(typed, 'adjust', 5).rows.map(r => r.stock)).toEqual(['25', '25', '25']);
    const backorder = shown().map(r => ({ ...r, stock: '-3', loadedStock: -3 }));
    const r = applyStockToAll(backorder, 'adjust', -2);
    expect(r.refused).toEqual(['S', 'M', 'L']);
    expect(r.rows.map(x => x.stock)).toEqual(['-3', '-3', '-3']);
  });

  it('an emptied own price follows the product again (null); a following size is left alone', () => {
    const rows = shown();
    rows[1] = { ...rows[1], priceMajor: '', priceTouched: true };
    rows[0] = { ...rows[0], priceMajor: '', priceTouched: true };
    expect(buildVariantPatches(rows, { ...opts, emptyFollows: true }).map(p => p.body)).toEqual([
      { price: null },
    ]);
  });

  it('only what changed is sent: an untouched size sends nothing, so its stock is never overwritten', async () => {
    const rows = shown();
    rows[1] = { ...rows[1], stock: '12', stockTouched: true };
    const patches = buildVariantPatches(rows, opts);
    expect(patches).toHaveLength(1);
    expect(patches[0].body).toEqual({ inventory: 12, expectedInventory: 10 });
    raw.exec(`UPDATE product_variants SET inventory = 4 WHERE id = '${V[0]}'`); // a sale on S: not touched by the save
    expect((await send(patches[0].variantId, patches[0].body)).status).toBe(200);
    expect(V.map(stockOf)).toEqual([4, 12, 10]);
  });

  it('set all: the typed number with each size seen number', () => {
    const rows = applyStockToAll(shown(), 'set', 20).rows;
    expect(buildVariantPatches(rows, opts).map(p => p.body)).toEqual(
      V.map(() => ({ inventory: 20, expectedInventory: 10 }))
    );
  });
});
