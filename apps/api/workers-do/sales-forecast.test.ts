import { describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import { regionDayStartOffset, zonedIsoDay } from '@ebda/shared';
import { revenueForecast, stockoutForecast } from '../src/services/forecast.service';

// Sales forecast on a real StoreDO (workerd): two stores, history that is enough for one and thin for the other,
// cancelled orders left out, thin products never guessed.
vi.mock('../src/lib/derived-secret', () => ({ derivedSecret: () => Buffer.alloc(32, 7) }));

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const A = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const B = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const stub = (id: string) => e.STORE_DO.get(e.STORE_DO.idFromName(id));
const sql = <T>(id: string, q: string, ...a: unknown[]) =>
  runInDurableObject(stub(id), (_i, s) => s.storage.sql.exec(q, ...a).toArray() as T[]);
const run = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
const NOW = new Date();
const DAY = 86_400_000;

async function seedStore(id: string, slug: string, products: Array<[string, number]>) {
  const T = Date.now();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, ?2, ?3, 'owner', 'do', 'active', ?4, ?4)"
  )
    .bind(id, `Shop ${slug}`, slug, T)
    .run();
  await stub(id).seed({
    store: { id, slug, name: `Shop ${slug}`, currency: 'EGP', createdAt: T, updatedAt: T },
    products: products.map(([pid, stock]) => ({
      id: pid,
      storeId: id,
      name: pid,
      slug: pid,
      price: 5000,
      inventory: stock,
      status: 'active',
      hasVariants: false,
      createdAt: T,
      updatedAt: T,
    })),
  });
}

let n = 0;
/** one order of `qty` units of `productId`, placed at Cairo noon `daysAgo` days ago */
async function order(
  store: string,
  productId: string,
  daysAgo: number,
  qty: number,
  status = 'delivered'
) {
  n += 1;
  const at = regionDayStartOffset(NOW, -daysAgo).getTime() + 12 * 3600_000;
  const total = qty * 5000;
  await sql(
    store,
    `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, updated_at, created_at)
     VALUES (?, ?, 'cust', ?, ?, 'paid', ?, 0, 0, 0, ?, 0, '{}', '{}', ?, ?)`,
    `o-${n}`,
    store,
    `ORD-${n}`,
    status,
    total,
    total,
    at,
    at
  );
  await sql(
    store,
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES (?, ?, ?, ?, ?, 5000, ?, 2000)`,
    `i-${n}`,
    `o-${n}`,
    productId,
    productId,
    qty,
    total
  );
}

describe('sales forecast on a real StoreDO', () => {
  it('fixture: two stores', async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    await seedStore(A, 'shop-a', [
      ['a-fast', 20],
      ['a-thin', 10],
      ['a-slow', 500],
    ]);
    await seedStore(B, 'shop-b', [['b-fast', 20]]);
    for (let d = 1; d <= 70; d++) await order(A, 'a-fast', d, 2);
    for (let d = 1; d <= 70; d++) await order(A, 'a-slow', d, d % 7 === 0 ? 1 : 0 || 1);
    await order(A, 'a-fast', 1, 50, 'cancelled'); // cancelled: not demand, not revenue
    await order(A, 'a-thin', 2, 1);
    await order(A, 'a-thin', 4, 1);
    for (let d = 1; d <= 10; d++) await order(B, 'b-fast', d, 3);
  });

  it('stock-out: the fast product runs out in about ten days; cancelled orders do not count; thin products are never guessed', async () => {
    const r = await run(() => stockoutForecast(A, NOW));
    const fast = r.rows.find(x => x.productId === 'a-fast');
    expect(fast).toBeTruthy();
    expect(fast!.daysOfCover).toBeGreaterThanOrEqual(9);
    expect(fast!.daysOfCover).toBeLessThanOrEqual(10);
    expect(fast!.stockoutDate).toBe(
      zonedIsoDay(regionDayStartOffset(NOW, fast!.daysOfCover), 'Africa/Cairo')
    );
    expect(fast!.demand30d).toBe(60);
    expect(fast!.demand30dHigh).toBeGreaterThanOrEqual(fast!.demand30d);
    expect(r.rows.find(x => x.productId === 'a-thin')).toBeUndefined();
    expect(r.notEnoughSales).toBe(1);
    expect(r.fineForNow).toBe(1); // a-slow: 500 in stock, 1 a day
  });

  it('revenue: 30/60/90 day totals follow the store history, money in integer piastres', async () => {
    const r = await run(() => revenueForecast(A, NOW));
    if (r.status !== 'ok') throw new Error('expected ok');
    // 70 days x (2 + 1 units) x 5000 = 15000 per day; the cancelled 50 units are not in it
    // (the 28-day average also holds the two thin-product orders of 5000 each)
    const perDay = (15000 * 28 + 10000) / 28;
    expect(r.horizons.map(h => h.total)).toEqual([30, 60, 90].map(d => Math.round(perDay * d)));
    for (const h of r.horizons) {
      expect(Number.isInteger(h.total)).toBe(true);
      expect(h.low).toBeLessThanOrEqual(h.total);
      expect(h.high).toBeGreaterThanOrEqual(h.total);
    }
    expect(r.lowAccuracy).toBe(false);
  });

  it('two stores: a store with too little history says so, and never shows the other store numbers', async () => {
    const b = await run(() => revenueForecast(B, NOW));
    expect(b).toMatchObject({ status: 'insufficient', neededDays: 56 });
    expect((b as { historyDays: number }).historyDays).toBe(10);
    const bs = await run(() => stockoutForecast(B, NOW));
    expect(bs.rows).toEqual([]);
    expect(bs.notEnoughSales).toBe(1);
    const a = await run(() => stockoutForecast(A, NOW));
    expect(a.rows.some(x => x.productId === 'b-fast')).toBe(false);
  });
});
