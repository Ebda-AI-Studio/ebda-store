import { describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import { regionDayStartOffset, zonedIsoDay } from '@ebda/shared';
import { createDoClient } from '@ebda-src/repo';
import {
  productDemandDays,
  revenueForecast,
  stockoutForecast,
} from '../src/services/forecast.service';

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
const C = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const D = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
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
  const noon = regionDayStartOffset(NOW, -daysAgo).getTime() + 12 * 3600_000;
  await orderAt(store, productId, noon, qty, status);
}

async function orderAt(
  store: string,
  productId: string,
  at: number,
  qty: number,
  status = 'delivered'
) {
  n += 1;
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
    await seedStore(B, 'shop-b', [
      ['b-fast', 20],
      ['b-slow', 500],
      ['b-new', 2],
    ]);
    for (let d = 1; d <= 70; d++) await order(A, 'a-fast', d, 2);
    for (let d = 1; d <= 70; d++) await order(A, 'a-slow', d, d % 7 === 0 ? 1 : 0 || 1);
    await order(A, 'a-fast', 1, 50, 'cancelled'); // cancelled: not demand, not revenue
    await order(A, 'a-thin', 2, 1);
    await order(A, 'a-thin', 4, 1);
    for (let d = 1; d <= 10; d++) await order(B, 'b-fast', d, 3);
    for (let d = 1; d <= 10; d++) await order(B, 'b-slow', d, 1);
    for (let d = 1; d <= 5; d++) await order(B, 'b-new', d, 1); // under a week: never guessed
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

  it('a size or colour comes with its Arabic name, so an Arabic screen can show it', async () => {
    const E = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
    await seedStore(E, 'shop-e', [['e-shirt', 0]]);
    const db = createDoClient(
      q => stub(E).query(E, q as never),
      m => stub(E).mutate(E, m as never)
    ) as any;
    await db.productVariant.create({
      data: {
        id: 'e-red',
        productId: 'e-shirt',
        title: 'Large / Red',
        titleAr: 'كبير / أحمر',
        price: 5000,
      },
    });
    await sql(E, `UPDATE product_variants SET inventory = 20`);
    for (let d = 1; d <= 70; d++) await order(E, 'e-shirt', d, 2);
    await sql(E, `UPDATE order_items SET variant_id = 'e-red'`);
    const r = await run(() => stockoutForecast(E, NOW));
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      variantName: 'Large / Red',
      variantNameAr: 'كبير / أحمر',
    });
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
    // Ten days of history: the fast seller still gets its run-out date, from the recent rate and marked low confidence.
    expect(bs.rows).toHaveLength(1);
    expect(bs.rows[0]).toMatchObject({
      productId: 'b-fast',
      daysOfCover: 6,
      demand30d: 90,
      method: 'velocity_fallback',
      confidence: 'low',
    });
    // The slow one is not called "fine" on ten days of history, and five days is too little to say anything.
    expect(bs.notEnoughSales).toBe(2);
    expect(bs.fineForNow).toBe(0);
    const a = await run(() => stockoutForecast(A, NOW));
    expect(a.rows.some(x => x.productId === 'b-fast')).toBe(false);
  });

  it('a sale lands on its Cairo day: around midnight and across both clock changes', async () => {
    await seedStore(C, 'shop-c', [['c-item', 5]]);
    // [instant, Cairo day]. 2026: clocks go forward on 24 April (midnight becomes 01:00) and back at the end of 29 October.
    const autumn: Array<[string, string]> = [
      ['2026-09-10T20:59:59Z', '2026-09-10'], // summer time, one second before midnight
      ['2026-09-10T21:00:00Z', '2026-09-11'],
      ['2026-10-29T20:30:00Z', '2026-10-29'], // 23:30, first time
      ['2026-10-29T21:30:00Z', '2026-10-29'], // 23:30 again: the 25-hour day
      ['2026-10-29T22:00:00Z', '2026-10-30'],
      ['2026-11-10T21:59:59Z', '2026-11-10'], // winter time
      ['2026-11-10T22:00:00Z', '2026-11-11'],
    ];
    const spring: Array<[string, string]> = [
      ['2026-04-23T21:59:59Z', '2026-04-23'],
      ['2026-04-23T22:00:00Z', '2026-04-24'],
      ['2026-04-24T20:59:59Z', '2026-04-24'], // the 23-hour day
      ['2026-04-24T21:00:00Z', '2026-04-25'],
    ];
    for (const [at] of [...autumn, ...spring]) await orderAt(C, 'c-item', Date.parse(at), 1);
    for (const [now, sales] of [
      ['2026-11-20T10:00:00Z', autumn],
      ['2026-05-20T10:00:00Z', spring],
    ] as const) {
      const { starts, products } = await run(() => productDemandDays(C, new Date(now)));
      const got: Record<string, number> = {};
      products[0]!.units.forEach((u, i) => {
        if (u > 0) got[zonedIsoDay(starts[i]!, 'Africa/Cairo')] = u;
      });
      const want: Record<string, number> = {};
      for (const [, day] of sales) want[day] = (want[day] ?? 0) + 1;
      expect(got).toEqual(want);
    }
  });

  it('a large store (10,000 order lines, 200 products) is forecast from every line', async () => {
    const ids = Array.from({ length: 200 }, (_, i) => `d-${i}`);
    await seedStore(
      D,
      'shop-d',
      ids.map(id => [id, 5])
    );
    const base = regionDayStartOffset(NOW, -120).getTime() + 12 * 3600_000;
    await sql(
      D,
      `WITH RECURSIVE k(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM k WHERE n < 4999)
       INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, updated_at, created_at)
       SELECT 'do-' || n, ?, 'cust', 'D-' || n, 'delivered', 'paid', 10000, 0, 0, 0, 10000, 0, '{}', '{}', ?, ? + (n % 120) * ${DAY} FROM k`,
      D,
      base,
      base
    );
    await sql(
      D,
      `WITH RECURSIVE k(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM k WHERE n < 9999)
       INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price)
       SELECT 'di-' || n, 'do-' || (n / 2), 'd-' || ((n * 7) % 200), 'x', 1, 5000, 5000, 2000 FROM k`
    );
    const t0 = Date.now();
    const { products } = await run(() => productDemandDays(D, NOW));
    const t1 = Date.now();
    const r = await run(() => stockoutForecast(D, NOW));
    const t2 = Date.now();
    const rev = await run(() => revenueForecast(D, NOW));
    const t3 = Date.now();
    console.log(
      `forecast, 10,000 lines: grouped read ${t1 - t0} ms, stock-out ${t2 - t1} ms, revenue ${t3 - t2} ms`
    );
    expect(products).toHaveLength(200);
    expect(products.flatMap(p => p.units).reduce((a, b) => a + b, 0)).toBe(10_000);
    expect(r.rows.length + r.fineForNow + r.notEnoughSales).toBeGreaterThan(0);
    expect(rev.status).toBe('ok');
  });
});
