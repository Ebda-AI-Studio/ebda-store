import { describe, expect, it, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { activationOf } from '../src/lib/ci/activation';

// INFRA-CF-1 PR R4 (Ruling CF-R4-2): the merchant's manual order on real workerd. Postgres serialised its coupon claim with a
// conditional UPDATE and the per-customer limit with a pg_advisory_xact_lock; here the single DO thread does both, so
// concurrent phone orders can never pass a coupon limit, a per-customer cap or leave a gap in the fiscal numbers.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (stub: ReturnType<typeof stubFor>, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const admin = (over: object = {}) => ({
  lines: [{ productId: 'p1', quantity: 1 }],
  shippingAddress: { firstName: 'A', lastName: 'B', phone: '01012345678' },
  actorId: 'admin',
  actorRole: 'store_admin',
  ...over,
});
const num = (stub: ReturnType<typeof stubFor>, sql: string) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql).one().n as number);
const codes = (a: Answer[]) =>
  a.reduce<Record<string, number>>((m, x) => {
    const k = x.ok ? 'ok' : x.code;
    m[k] = (m[k] ?? 0) + 1;
    return m;
  }, {});

async function seed(store: string, extra = '', stock = 10) {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')`,
      store,
      store
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 1000, ?, 'active')`,
      store,
      stock
    );
    if (extra) for (const q of extra.split(';;')) s.storage.sql.exec(q.replaceAll('$S', store));
  });
  return stub;
}
const coupon = (limit: number, perUser = 0) =>
  `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit, usage_limit_per_user, scope_product_ids, scope_category_ids) VALUES ('c1', '$S', 'SEVEN', 'x', 'fixed', 100, ${limit}, ${perUser}, '[]', '[]')`;

describe('StoreDO.moneyOp createAdminOrder', () => {
  it('records whether a delivery price was set: none, typed by the merchant, a free-delivery coupon, a zone; amounts as before', async () => {
    const store = 'adm-delivery';
    const stub = await seed(store, coupon(0).replace("'fixed', 100", "'free_shipping', 0"));
    const place = async (over: object) => {
      const a = await op(stub, store, 'createAdminOrder', admin(over));
      expect(a.ok, JSON.stringify(a)).toBe(true);
      return runInDurableObject(stub, (_i, s) =>
        s.storage.sql
          .exec(
            'SELECT shipping, total, delivery_unset AS unset FROM orders ORDER BY rowid DESC LIMIT 1'
          )
          .one()
      );
    };
    expect(await place({})).toEqual({ shipping: 0, total: 1000, unset: 1 });
    expect(await place({ shippingOverride: 0 })).toEqual({ shipping: 0, total: 1000, unset: 0 });
    expect(await place({ couponCode: 'SEVEN' })).toEqual({ shipping: 0, total: 1000, unset: 0 });
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO shipping_zones (id, store_id, name, areas, delivery_fee) VALUES ('z', ?, 'Egypt', '[]', 500)`,
        store
      );
    });
    expect(await place({})).toEqual({ shipping: 500, total: 1500, unset: 0 });
  });

  it('a store with delivery zones refuses an address none covers (never 0, never the first zone); a typed fee still goes through; the rest-of-Egypt zone prices it', async () => {
    const store = 'adm-unmatched';
    const stub = await seed(store);
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO shipping_zones (id, store_id, name, areas, delivery_fee) VALUES ('z', ?, 'Tanta only', '["Tanta"]', 700)`,
        store
      );
    });
    const there = {
      shippingAddress: {
        firstName: 'A',
        lastName: 'B',
        phone: '01012345678',
        area: 'Nowhere',
        governorate: 'Nowhere',
      },
    };
    const refused = await op(stub, store, 'createAdminOrder', admin(there));
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).toContain('AREA_NOT_DELIVERABLE');
    const typed = await op(
      stub,
      store,
      'createAdminOrder',
      admin({ ...there, shippingOverride: 300 })
    );
    expect(typed.ok, JSON.stringify(typed)).toBe(true);
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO shipping_zones (id, store_id, name, areas, delivery_fee) VALUES ('rest', ?, 'Egypt', '[]', 1200)`,
        store
      );
    });
    const rest = await op(stub, store, 'createAdminOrder', admin(there));
    expect(rest.ok, JSON.stringify(rest)).toBe(true);
    const row = await runInDurableObject(stub, (_i, s) =>
      s.storage.sql.exec('SELECT shipping FROM orders ORDER BY rowid DESC LIMIT 1').one()
    );
    expect(row.shipping).toBe(1200);
  });

  it('Ruling ACT-1: a FULLY STOCKED phone order still carries the actor-bearing admin sign, so activation reads it as an admin order', async () => {
    const store = 'adm-activation';
    const stub = await seed(store); // stock 10, the order takes 1: no shortage, no stock_not_taken
    const a = await op(stub, store, 'createAdminOrder', admin({ actorId: 'staff-7' }));
    expect(a.ok, JSON.stringify(a)).toBe(true);
    const events = await runInDurableObject(stub, (_i, s) =>
      s.storage.sql
        .exec('SELECT to_status AS "to", actor_id AS actor, created_at AS at FROM order_events')
        .toArray()
    );
    expect(events.map(x => x.to)).not.toContain('stock_not_taken');
    const act = activationOf({
      id: 'o1',
      source: null,
      status: 'pending',
      paymentStatus: 'unpaid',
      createdAt: new Date(),
      payments: [],
      transitions: events.map(x => ({
        from: null,
        to: String(x.to),
        at: new Date(Number(x.at)),
        actorId: (x.actor as string | null) ?? null,
      })),
      shipmentDeliveredAt: null,
    });
    expect(act.adminActorId).toBe('staff-7');
  });

  it('a coupon with 7 uses, 40 concurrent phone orders: exactly 7 get it, the rest are refused, usage_count ends at 7', async () => {
    const stub = await seed('adm-coupon', coupon(7));
    const answers = await Promise.all(
      Array.from({ length: 40 }, () =>
        op(stub, 'adm-coupon', 'createAdminOrder', admin({ couponCode: 'seven' }))
      )
    );
    expect(codes(answers)).toEqual({ ok: 7, COUPON_LIMIT_REACHED: 33 });
    expect(await num(stub, `SELECT usage_count AS n FROM coupons`)).toBe(7);
    expect(await num(stub, `SELECT count(*) AS n FROM orders WHERE coupon_code = 'SEVEN'`)).toBe(7);
    // an admin order reserves its unit; a refused one (coupon limit) rolls back and takes none
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(3);
  });

  it('a per-customer limit of 1, 25 concurrent phone orders for one guest phone: exactly one gets the coupon', async () => {
    const stub = await seed('adm-peruser', coupon(0, 1));
    const answers = await Promise.all(
      Array.from({ length: 25 }, () =>
        op(stub, 'adm-peruser', 'createAdminOrder', admin({ couponCode: 'SEVEN' }))
      )
    );
    expect(codes(answers)).toEqual({ ok: 1, COUPON_LIMIT_REACHED: 24 });
    expect(await num(stub, `SELECT usage_count AS n FROM coupons`)).toBe(1);
  });

  it('an override races the limit: every permitted override is recorded as an event and counted, none is lost', async () => {
    const stub = await seed('adm-override', coupon(2), 100);
    const answers = await Promise.all(
      Array.from({ length: 12 }, () =>
        op(
          stub,
          'adm-override',
          'createAdminOrder',
          admin({
            couponCode: 'SEVEN',
            overrideCouponRules: true,
            couponOverrideReason: 'phone deal',
          })
        )
      )
    );
    expect(codes(answers)).toEqual({ ok: 12 });
    expect(await num(stub, `SELECT usage_count AS n FROM coupons`)).toBe(12);
    expect(
      await num(stub, `SELECT count(*) AS n FROM order_events WHERE to_status = 'coupon_override'`)
    ).toBe(12);
    // the override is recorded for the 10 orders that broke the limit, and for the 2 that did not (empty violations)
    expect(
      await num(
        stub,
        `SELECT count(*) AS n FROM order_events WHERE json_array_length(json_extract(metadata, '$.violations')) > 0`
      )
    ).toBe(10);
  });

  it('50 concurrent phone orders get 50 consecutive receipt numbers: no gap, no duplicate', async () => {
    const stub = await seed('adm-gapless', '', 100);
    const answers = await Promise.all(
      Array.from({ length: 50 }, () => op(stub, 'adm-gapless', 'createAdminOrder', admin()))
    );
    expect(codes(answers)).toEqual({ ok: 50 });
    const serials = await runInDurableObject(stub, (_i, s) =>
      s.storage.sql
        .exec(`SELECT serial FROM fiscal_documents WHERE doc_type = 'receipt' ORDER BY serial`)
        .toArray()
        .map(r => r.serial as number)
    );
    expect(serials).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(await num(stub, `SELECT count(DISTINCT order_number) AS n FROM orders`)).toBe(50);
  });

  it('phone orders racing checkouts of the last items: one stock decides, never an oversell, every refusal is a clean 4xx', async () => {
    const stub = await seed('adm-mixed');
    const calls = [
      ...Array.from({ length: 30 }, () => op(stub, 'adm-mixed', 'createAdminOrder', admin())),
      ...Array.from({ length: 30 }, () =>
        op(stub, 'adm-mixed', 'createOrder', {
          lines: [{ productId: 'p1', quantity: 1 }],
          shippingAddress: { name: 'A' },
        })
      ),
    ];
    const answers = await Promise.all(calls);
    const c = codes(answers);
    // 10 units, 60 racers (phone orders now reserve like checkout): exactly 10 win, stock ends at 0, never negative
    expect(c.ok).toBe(10);
    expect((c.OUT_OF_STOCK ?? 0) + (c.INSUFFICIENT_STOCK ?? 0)).toBe(50);
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(0);
    expect(await num(stub, `SELECT count(*) AS n FROM orders`)).toBe(10);
    expect(await num(stub, `SELECT count(DISTINCT serial) AS n FROM fiscal_documents`)).toBe(10);
  });

  it('a phone order and a checkout that draw the same order number in one second both succeed, with distinct numbers', async () => {
    const stub = await seed('adm-ordnum');
    const real = crypto.getRandomValues.bind(crypto);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-06T10:00:00.250Z') }); // one second for both orders
    let forced = 3; // order 1 draws 0; order 2 draws 0 (taken), 0 (taken), then a real one
    const spy = vi
      .spyOn(crypto, 'getRandomValues')
      .mockImplementation(<T extends ArrayBufferView | null>(a: T) => {
        if (a instanceof Uint32Array && a.length === 1 && forced > 0) {
          forced--;
          a[0] = 0;
          return a;
        }
        return real(a as never) as T;
      });
    try {
      const answers = await Promise.all([
        op(stub, 'adm-ordnum', 'createAdminOrder', admin()),
        op(stub, 'adm-ordnum', 'createOrder', {
          lines: [{ productId: 'p1', quantity: 1 }],
          shippingAddress: { name: 'A' },
        }),
      ]);
      expect(codes(answers)).toEqual({ ok: 2 });
      expect(forced).toBe(0);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
    const nums = await runInDurableObject(stub, (_i, s) =>
      s.storage.sql
        .exec(`SELECT order_number FROM orders`)
        .toArray()
        .map(r => r.order_number as string)
    );
    expect(new Set(nums).size).toBe(2);
    expect(nums.filter(n => n.endsWith('-00000'))).toHaveLength(1);
    expect(nums.every(n => /^ORD-[0-9A-Z]{6}-[0-9A-Z]{5}$/.test(n))).toBe(true);
  });

  it('override orders racing checkouts for 6 units: the ledger and the markers equal what was ACTUALLY taken, and a cancel restocks exactly that', async () => {
    const stub = await seed('adm-override-race', '', 6);
    const calls = [
      ...Array.from({ length: 5 }, () =>
        op(
          stub,
          'adm-override-race',
          'createAdminOrder',
          admin({
            lines: [{ productId: 'p1', quantity: 3 }],
            overrideStock: true,
            stockOverrideReason: 'phone deal',
          })
        )
      ),
      ...Array.from({ length: 5 }, () =>
        op(stub, 'adm-override-race', 'createOrder', {
          lines: [{ productId: 'p1', quantity: 2 }],
          shippingAddress: { name: 'A' },
        })
      ),
    ];
    const answers = await Promise.all(calls);
    const left = await num(stub, `SELECT inventory AS n FROM products`);
    const ledger = await num(
      stub,
      `SELECT coalesce(-sum(quantity), 0) AS n FROM inventory_history WHERE type = 'sale'`
    );
    expect(left).toBe(0); // 6 units all sold, never negative
    expect(ledger).toBe(6); // ledger == units actually taken, not the units requested
    for (const a of answers)
      if (a.ok)
        await op(stub, 'adm-override-race', 'cancel', {
          orderId: (decodeRpc(a.json) as { orderId: string }).orderId,
        });
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(6); // exactly what was taken comes back
  });

  it('WAREHOUSE-ROUTE-2b: with a reasoned override, an in-stock line is still routed to a warehouse and only the short line lands in the override audit', async () => {
    const wh = (code: string, priority: number, isDefault: number) =>
      `INSERT INTO warehouses (id, store_id, name, code, priority, is_default) VALUES ('w-${code}', '$S', '${code}', '${code}', ${priority}, ${isDefault})`;
    const ws = (code: string, product: string, qty: number) =>
      `INSERT INTO warehouse_stock (id, warehouse_id, product_id, quantity, store_id) VALUES ('ws-${code}-${product}', 'w-${code}', '${product}', ${qty}, '$S')`;
    const stub = await seed(
      'adm-override-route',
      [
        wh('A', 5, 1),
        wh('B', 1, 0),
        ws('A', 'p1', 6),
        ws('B', 'p1', 4),
        `INSERT INTO products (id, store_id, name, slug, price, inventory, status, track_inventory) VALUES ('p2', '$S', 'Gadget', 'gadget', 900, 1, 'active', 1)`,
        ws('A', 'p2', 1),
      ].join(';;'),
      10
    );
    const a = await op(
      stub,
      'adm-override-route',
      'createAdminOrder',
      admin({
        lines: [
          { productId: 'p1', quantity: 3 },
          { productId: 'p2', quantity: 3 },
        ],
        overrideStock: true,
        stockOverrideReason: 'phone deal',
      })
    );
    expect(a.ok).toBe(true);
    // p1 was fully in stock: routed to A (highest priority holding all 3) and recorded
    expect(await num(stub, `SELECT quantity AS n FROM warehouse_stock WHERE id = 'ws-A-p1'`)).toBe(
      3
    );
    expect(
      await num(
        stub,
        `SELECT count(*) AS n FROM order_events WHERE to_status = 'warehouse_allocated'`
      )
    ).toBe(1);
    // the override audit names ONLY the short line (p2)
    const audit = await runInDurableObject(stub, (_i, s) =>
      s.storage.sql
        .exec(`SELECT metadata FROM order_events WHERE to_status = 'stock_override'`)
        .toArray()
        .map(r => JSON.parse(String(r.metadata)) as { shortages: Array<{ productId: string }> })
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].shortages.map(x => x.productId)).toEqual(['p2']);
  });

  it('WAREHOUSE-ROUTE-4: an inactive default warehouse never receives units when the order reconciles drifted rows', async () => {
    const wh = (code: string, priority: number, isDefault: number, active: number) =>
      `INSERT INTO warehouses (id, store_id, name, code, priority, is_default, is_active) VALUES ('w-${code}', '$S', '${code}', '${code}', ${priority}, ${isDefault}, ${active})`;
    const ws = (code: string, qty: number) =>
      `INSERT INTO warehouse_stock (id, warehouse_id, product_id, quantity, store_id) VALUES ('ws-${code}', 'w-${code}', 'p1', ${qty}, '$S')`;
    // A is the flagged default but switched off; B and C are active. The aggregate (10) is above the rows (3 + 2): drift.
    const stub = await seed(
      'adm-inactive-default',
      [wh('A', 9, 1, 0), wh('B', 5, 0, 1), wh('C', 1, 0, 1), ws('B', 3), ws('C', 2)].join(';;'),
      10
    );
    const a = await op(stub, 'adm-inactive-default', 'createAdminOrder', admin());
    expect(a.ok).toBe(true);
    // the 5 drifted units are repaired onto an ACTIVE warehouse, never onto the inactive default A
    expect(
      await num(
        stub,
        `SELECT coalesce(sum(quantity), 0) AS n FROM warehouse_stock WHERE warehouse_id = 'w-A'`
      )
    ).toBe(0);
    expect(await num(stub, `SELECT coalesce(sum(quantity), 0) AS n FROM warehouse_stock`)).toBe(9);
    expect(await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p1'`)).toBe(9);
  });

  it('a random source that only ever repeats a taken number: a clean 503 refusal, nothing written, no 500', async () => {
    const stub = await seed('adm-ordnum-dead');
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-06T10:00:00.250Z') }); // one second for both orders
    const spy = vi
      .spyOn(crypto, 'getRandomValues')
      .mockImplementation(<T extends ArrayBufferView | null>(a: T) => {
        if (a instanceof Uint32Array) a.fill(0);
        return a;
      });
    let answers: Answer[];
    try {
      answers = [await op(stub, 'adm-ordnum-dead', 'createAdminOrder', admin())];
      answers.push(
        await op(stub, 'adm-ordnum-dead', 'createOrder', {
          lines: [{ productId: 'p1', quantity: 1 }],
          shippingAddress: { name: 'A' },
        })
      );
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
    expect(answers[0]!.ok).toBe(true);
    expect(answers[1]).toMatchObject({ ok: false, code: 'ORDER_NUMBER_UNAVAILABLE', status: 503 });
    expect(await num(stub, `SELECT count(*) AS n FROM orders`)).toBe(1);
    // the first (phone) order took its unit; the refused checkout took none
    expect(await num(stub, `SELECT inventory AS n FROM products`)).toBe(9);
  });
});
