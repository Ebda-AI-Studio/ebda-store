import { describe, expect, it } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import meta from '@ebda-src/prisma-meta';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/lib/store-scope-resolver';
import { storeDb } from '../src/lib/repo-factory';
import { orderSearchWhere } from '../src/services/order.service';
import { scanCodeFor } from '@ebda/shared';
import { hubStorePage } from '../src/lib/platform-hub';
import { ALL_STORES } from '../src/lib/store-owner';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import { ORDER_NUMBER_PREFIX_SQL } from '../../../packages/repo/src/do/search-customers';
import type { StoreDO } from '../src/cf/store-do/store-do';

// A long Arabic search answered 500 on the admin customers list: a Durable Object's SQLite refuses a LIKE pattern over 50
// bytes and an Arabic letter is two bytes, so 25 letters are enough. Real StoreDO on workerd, through the customer lookup.
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
// a store the platform knows as served by its Durable Object, so `storeDb` resolves it (as list-filters.test.ts does)
async function registerStore(id: string) {
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never).catch(
    () => undefined
  );
  const now = Date.now();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'S', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(id, now)
    .run();
  await stubFor(id).seed({
    store: { id, slug: id, name: id, currency: 'EGP', createdAt: now, updatedAt: now },
    products: [],
  });
}
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer =
  | { ok: true; json: string }
  | { ok: false; code: string; status: number; message?: string };
const op = async (stub: ReturnType<typeof stubFor>, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const out = <T>(a: Answer) => decodeRpc<T>((a as { json: string }).json);
const exec = (stub: ReturnType<typeof stubFor>, sql: string, ...b: unknown[]) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...b).toArray());

const AIN = (n: number) => 'ع'.repeat(n);
type M = { userIds: string[]; guestOrderIds: string[] };
const phone = (i: number) => `010000000${i}`;

describe('customer search with a long Arabic term', () => {
  it.each([23, 24, 25, 60])(
    '%i Arabic letters: answers, and finds exactly the row that holds them',
    async n => {
      const store = `ls-cust-${n}`;
      const stub = stubFor(store);
      await op(stub, store, 'cancel', { orderId: 'nope' });
      await exec(
        stub,
        "INSERT INTO customers (id, store_id, first_name, last_name, phone, email, created_at, updated_at) VALUES ('hit', ?, ?, 'x', '0100', 'h@x.test', 1, 1), ('near', ?, ?, 'x', '0101', 'n@x.test', 1, 1)",
        store,
        AIN(n),
        store,
        AIN(n - 1) // one letter short: holds a shortened term but not the real one
      );
      const a = await op(stub, store, 'searchCustomers', { q: AIN(n) });
      expect(a.ok, JSON.stringify(a)).toBe(true);
      expect(out<M>(a).userIds).toEqual(['hit']);
    }
  );

  it('percent, underscore, backslash and Latin case inside a long term stay literal', async () => {
    const store = 'ls-cust-meta';
    const stub = stubFor(store);
    await op(stub, store, 'cancel', { orderId: 'nope' });
    const name = `${AIN(12)}%_\\${AIN(12)}`;
    await exec(
      stub,
      "INSERT INTO customers (id, store_id, first_name, last_name, phone, email, created_at, updated_at) VALUES ('hit', ?, ?, 'x', '0100', 'Long.Address.Here.For.A.Test.Case.Ok@Example.Test', 1, 1), ('wild', ?, ?, 'x', '0101', '', 1, 1)",
      store,
      name,
      store,
      `${AIN(12)}ab${AIN(12)}` // would match if % _ \\ were wildcards
    );
    const q = async (t: string) =>
      out<M>(await op(stub, store, 'searchCustomers', { q: t })).userIds;
    expect(await q(name)).toEqual(['hit']);
    expect(await q('long.address.here.for.a.test.case.ok@example.test')).toEqual(['hit']);
    expect(await q(`${AIN(12)}%_${AIN(12)}`)).toEqual([]);
  });

  it('another store never sees the row, however long the term', async () => {
    const a = 'ls-two-a';
    const b = 'ls-two-b';
    for (const s of [a, b]) {
      const stub = stubFor(s);
      await op(stub, s, 'cancel', { orderId: 'nope' });
      if (s === a)
        await exec(
          stub,
          "INSERT INTO customers (id, store_id, first_name, last_name, phone, email, created_at, updated_at) VALUES ('only-a', ?, ?, 'x', '0100', 'o@x.test', 1, 1)",
          s,
          AIN(40)
        );
    }
    const find = async (s: string) =>
      out<M>(await op(stubFor(s), s, 'searchCustomers', { q: AIN(40) })).userIds;
    expect(await find(a)).toEqual(['only-a']);
    expect(await find(b)).toEqual([]);
  });

  it('the admin order search answers a long Arabic term, and finds a guest order by it', async () => {
    const store = 'ls-orders';
    const stub = stubFor(store);
    await op(stub, store, 'cancel', { orderId: 'nope' });
    await exec(
      stub,
      "INSERT INTO orders (id, store_id, order_number, subtotal, total, shipping_address, billing_address, created_at, updated_at) VALUES ('g1', ?, 'EB-1', 1, 1, ?, '{}', 1, 1)",
      store,
      JSON.stringify({ firstName: AIN(30), lastName: 'س', phone: '01123456789', email: '' })
    );
    const r = await op(stub, store, 'searchOrders', { search: AIN(30) });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(JSON.stringify(out(r))).toContain('g1');
    const none = await op(stub, store, 'searchOrders', { search: `EB-${AIN(40)}` });
    expect(none.ok, JSON.stringify(none)).toBe(true);
  });
});

describe('every list on a store DO: contains / startsWith / endsWith with a long Arabic term', () => {
  it('no String column of any store-DO model makes the query throw, in either case mode', async () => {
    setCfBindings(e as unknown as CfBindings);
    const store = 'ls-matrix';
    await registerStore(store);
    const db = (await storeDb(store)) as any;
    const models = Object.entries((meta as any).models as Record<string, any>).filter(
      ([, m]) => m.db === 'store-do'
    );
    expect(models.length).toBeGreaterThan(50);
    const failed: string[] = [];
    let ran = 0;
    for (const [name, m] of models) {
      const delegate = db[name.charAt(0).toLowerCase() + name.slice(1)];
      if (!delegate) continue;
      for (const [fname, f] of Object.entries(m.fields as Record<string, any>)) {
        if (f.kind !== 'scalar' || f.type !== 'String' || f.list) continue;
        for (const op2 of ['contains', 'startsWith', 'endsWith'])
          for (const mode of [undefined, 'insensitive'])
            try {
              await delegate.findMany({
                where: { [fname]: { [op2]: AIN(60), ...(mode ? { mode } : {}) } },
                take: 1,
              });
              ran++;
            } catch (err) {
              failed.push(`${name}.${fname} ${op2} ${mode ?? ''}: ${String(err).slice(0, 90)}`);
            }
      }
    }
    expect(failed).toEqual([]);
    expect(ran).toBeGreaterThan(500);
  });

  it('coupons and purchase orders: a long term finds exactly the row that holds it', async () => {
    setCfBindings(e as unknown as CfBindings);
    const store = 'ls-coupons';
    await registerStore(store);
    const db = (await storeDb(store)) as any;
    for (const [id, code, name] of [
      ['c-hit', 'LONG1', `خصم ${AIN(30)} كبير`],
      ['c-near', 'LONG2', `خصم ${AIN(29)} كبير`],
    ])
      await exec(
        stubFor(store),
        "INSERT INTO coupons (id, store_id, code, name, type, value, scope_product_ids, scope_category_ids, created_at, updated_at) VALUES (?, ?, ?, ?, 'percentage', 10, '[]', '[]', 1, 1)",
        id,
        store,
        code,
        name
      );
    const rows = await db.coupon.findMany({
      where: {
        storeId: store,
        OR: [
          { code: { contains: AIN(30), mode: 'insensitive' } },
          { name: { contains: AIN(30), mode: 'insensitive' } },
        ],
      },
      select: { id: true },
    });
    expect(rows.map((r: { id: string }) => r.id)).toEqual(['c-hit']);
  });
});

describe('cost and the shop search', () => {
  it('10,000 customers: a long term answers with the one true row; the time is printed', async () => {
    const store = 'ls-10k';
    const stub = stubFor(store);
    await op(stub, store, 'cancel', { orderId: 'nope' });
    await exec(
      stub,
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10000)
       INSERT INTO customers (id, store_id, first_name, last_name, phone, email, created_at, updated_at)
       SELECT 'c' || i, ?, 'عميل' || i, 'اختبار طويل جدا', '010' || (10000000 + i), 'c' || i || '@x.test', 1, 1 FROM n`,
      store
    );
    await exec(stub, "UPDATE customers SET first_name = ? WHERE id = 'c777'", `${AIN(30)}`);
    // first search builds the search index for the 10,000 rows (one-off); the timed ones read it
    const first = await op(stub, store, 'searchCustomers', { q: AIN(30) });
    expect(out<M>(first).userIds).toEqual(['c777']);
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) {
      const r = await op(stub, store, 'searchCustomers', { q: AIN(30) });
      expect(out<M>(r).userIds).toEqual(['c777']);
    }
    const long = (performance.now() - t0) / 5;
    const t1 = performance.now();
    for (let i = 0; i < 5; i++) await op(stub, store, 'searchCustomers', { q: 'ععع' });
    const short = (performance.now() - t1) / 5;
    // measured on workerd 2026-12-08: about 8 ms for 30 letters, 7 ms for 3 letters (an index scan of 10,000 rows either way)
    expect(long).toBeLessThan(2000);
    expect(short).toBeLessThan(2000);
  });

  it('the shop product search answers a long Arabic term and finds the product', async () => {
    const store = 'ls-shop';
    const stub = stubFor(store);
    await op(stub, store, 'cancel', { orderId: 'nope' });
    const row = (i: number, nameAr: string) => ({
      rowIndex: i,
      existingId: null,
      existingSlug: null,
      slug: `s-${i}`,
      fields: {
        name: `Item ${i}`,
        nameAr,
        slug: `s-${i}`,
        price: 1000,
        sku: `K${i}`,
        inventory: 5,
        status: 'active',
        trackInventory: true,
      },
      imported: { name: `Item ${i}` },
      categoryIds: null,
      tagIds: null,
      imageUrls: null,
      variants: [],
    });
    const w = await op(stub, store, 'importBatch', {
      rows: [row(2, `خاتم ${AIN(30)} ذهب`), row(3, `خاتم ${AIN(29)} ذهب`)],
      aiFields: ['name'],
      userId: 'u1',
    });
    expect(w.ok).toBe(true);
    for (const scope of ['storefront', 'admin']) {
      const r = await op(stub, store, 'searchProducts', {
        raw: AIN(30),
        opts: { scope, limit: 20 },
      });
      expect(r.ok, JSON.stringify(r)).toBe(true);
      expect(out<{ ids: string[] }>(r).ids).toHaveLength(1);
      const r2 = await op(stub, store, 'searchProducts', {
        raw: `خاتم ${AIN(30)} ذهب`,
        opts: { scope, limit: 20 },
      });
      expect(r2.ok, JSON.stringify(r2)).toBe(true);
    }
  });
});

describe('platform database (D1) has the same limit', () => {
  it('the super-admin store search answers a long Arabic term and finds exactly the store that holds it', async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never).catch(
      () => undefined
    );
    const now = Date.now();
    for (const [id, name] of [
      ['d1-hit', `متجر ${AIN(30)} الكبير`],
      ['d1-near', `متجر ${AIN(29)} الكبير`],
    ])
      await e.PLATFORM_DB.prepare(
        'INSERT INTO stores (id, name, slug, owner_id, created_at, updated_at) VALUES (?1, ?2, ?1, ?3, ?4, ?4)'
      )
        .bind(id, name, 'owner-d1', now)
        .run();
    const r = await hubStorePage({ ownerId: ALL_STORES, skip: 0, take: 10, search: AIN(30) });
    expect(r.rows.map(x => x.id)).toEqual(['d1-hit']);
    expect(r.total).toBe(1);
    const mixed = await hubStorePage({
      ownerId: ALL_STORES,
      skip: 0,
      take: 10,
      search: `${AIN(30)}%_\\`,
    });
    expect(mixed.rows).toEqual([]);
  });

  it('a long search combined with owner, status, an id list and paging returns the right stores (values bind in order)', async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never).catch(
      () => undefined
    );
    const hit = `متجر ${AIN(30)}`;
    // id, name, owner, status, created_at
    const rows: Array<[string, string, string, string, number]> = [
      ['m1', hit, 'o-a', 'active', 1000],
      ['m2', hit, 'o-a', 'active', 2000],
      ['m3', hit, 'o-a', 'active', 3000],
      ['m4', hit, 'o-a', 'suspended', 4000],
      ['m5', hit, 'o-b', 'active', 5000],
      ['m6', `متجر ${AIN(29)}`, 'o-a', 'active', 6000],
      ['m7', hit, 'o-a', 'active', 7000], // matches everything but is not in the id list
    ];
    for (const [id, name, owner, status, at] of rows)
      await e.PLATFORM_DB.prepare(
        'INSERT INTO stores (id, name, slug, owner_id, status, created_at, updated_at) VALUES (?1, ?2, ?1, ?3, ?4, ?5, ?5)'
      )
        .bind(`hubx-${id}`, name, owner, status, at)
        .run();
    const f = {
      search: AIN(30),
      ownerId: 'o-a',
      status: 'active',
      ids: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map(x => `hubx-${x}`),
    };
    const all = await hubStorePage({ ...f, skip: 0, take: 10 });
    expect(all.rows.map(x => x.id)).toEqual(['hubx-m3', 'hubx-m2', 'hubx-m1']); // newest first
    expect(all.total).toBe(3);
    const page2 = await hubStorePage({ ...f, skip: 1, take: 1 });
    expect(page2.rows.map(x => x.id)).toEqual(['hubx-m2']);
    expect(page2.total).toBe(3);
  });
});

describe('half an order number', () => {
  const NUM = 'ORD-TPQ30Y-9V0L8';
  const addOrder = (store: string, id: string, num: string) =>
    exec(
      stubFor(store),
      "INSERT INTO orders (id, store_id, order_number, subtotal, total, shipping_address, billing_address, created_at, updated_at) VALUES (?, ?, ?, 1, 1, '{}', '{}', 1, 1)",
      id,
      store,
      num
    );
  const find = async (store: string, q: string) => {
    const arms = await orderSearchWhere(store, q);
    const db = (await storeDb(store)) as any;
    return (
      (await db.order.findMany({
        where: { storeId: store, OR: arms },
        select: { id: true },
      })) as Array<{ id: string }>
    ).map(r => r.id);
  };
  it('a half number finds the order; the full number, small letters and a scanned code open exactly it; another store never', async () => {
    setCfBindings(e as unknown as CfBindings);
    await registerStore('hn-a');
    await registerStore('hn-b');
    await addOrder('hn-a', 'oa', NUM);
    await addOrder('hn-a', 'oa2', 'ORD-ZZZZZZ-11111');
    await addOrder('hn-b', 'ob', NUM);
    await addOrder('hn-a', 'old', 'ORD-1700000000000-abcdef12'); // the old 24-char shape keeps opening directly
    await addOrder('hn-a', 'old2', 'ORD-1700000000001-abcdef12');
    const plan = await exec(
      stubFor('hn-a'),
      `EXPLAIN QUERY PLAN ${ORDER_NUMBER_PREFIX_SQL}`,
      'hn-a',
      'ORD-TPQ30Y',
      'ORD-TPQ30Z',
      10
    );
    expect(plan.map(row => row.detail).join(' ')).toMatch(
      /SEARCH .*orders_order_number_key \(order_number>\? AND order_number<\?\)/
    );
    for (const q of [
      'ORD-',
      'ORD-TPQ',
      'ORD-TPQ30Y',
      'ORD-TPQ30Y-',
      'ord-tpq30y',
      'TPQ30Y',
      NUM,
      NUM.toLowerCase(),
    ]) {
      const ids = await find('hn-a', q);
      expect(ids, q).toContain('oa');
      expect(ids, q).not.toContain('ob');
    }
    expect(await find('hn-a', 'ORD-')).toEqual(expect.arrayContaining(['oa', 'oa2']));
    expect(await find('hn-a', 'ORD-TPQ')).toEqual(['oa']);
    expect(await find('hn-a', NUM)).toEqual(['oa']);
    expect(await find('hn-a', 'ORD-1700000000000-abcdef12')).toEqual(['old']);
    expect(await find('hn-a', 'ORD-17000000000')).toEqual(['old', 'old2']);
    expect(await find('hn-a', scanCodeFor(NUM))).toEqual(['oa']);
    expect(scanCodeFor(NUM)).toMatch(/^\d{18}$/);
    expect(await find('hn-a', 'ORD-NOPE00-00000')).toEqual([]);
    expect(await find('hn-b', NUM)).toEqual(['ob']);
  });
});

// The orders search by phone: the order holds +20…, the merchant types 010… (the open-order limit matches them through
// phoneVariants; the search read only the customer profile and the guest snapshot). The real store query on a real StoreDO.
describe('order search by the phone the order holds', () => {
  const addOrder = (store: string, id: string, customer: string | null, phone: string) =>
    exec(
      stubFor(store),
      "INSERT INTO orders (id, store_id, customer_id, order_number, subtotal, total, shipping_address, billing_address, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?, '{}', 1, 1)",
      id,
      store,
      customer,
      `N-${id}`,
      JSON.stringify({ firstName: 'Mona', phone })
    );
  const find = async (store: string, q: string) => {
    const arms = await orderSearchWhere(store, q);
    const db = (await storeDb(store)) as any;
    return (
      (await db.order.findMany({
        where: { storeId: store, OR: arms },
        select: { id: true },
        orderBy: { id: 'asc' },
      })) as Array<{ id: string }>
    ).map(r => r.id);
  };
  it('010…, spaces, +20…, 0020… and Arabic digits all find the order, registered buyer or guest; another store never', async () => {
    setCfBindings(e as unknown as CfBindings);
    await registerStore('ph-a');
    await registerStore('ph-b');
    await exec(
      stubFor('ph-a'),
      "INSERT INTO customers (id, store_id, first_name, last_name, phone, email, created_at, updated_at) VALUES ('c1', 'ph-a', 'Mona', 'Said', NULL, '', 1, 1)"
    );
    await addOrder('ph-a', 'reg', 'c1', '+201099998888'); // a registered shopper whose profile has no phone
    await addOrder('ph-a', 'guest', null, '+201099998888');
    await addOrder('ph-a', 'other', null, '+201111111111');
    await addOrder('ph-b', 'foreign', null, '+201099998888');
    for (const q of [
      '01099998888',
      '010 9999 8888',
      '+201099998888',
      '00201099998888',
      '٠١٠٩٩٩٩٨٨٨٨',
      '+٢٠ ١٠ ٩٩٩٩ ٨٨٨٨',
    ]) {
      expect(await find('ph-a', q), q).toEqual(['guest', 'reg']);
    }
    expect(await find('ph-b', '01099998888')).toEqual(['foreign']);
  });
});
