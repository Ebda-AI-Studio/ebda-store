// LIVE BUG (Amelia, ORD-TQ4PC1-Z30B8): checkout showed «Loyalty points -EGP 5.10» and 3,744.90, the order went through at 3,750 with
// discount 0 and the points not spent. The server must apply the redemption the quote showed (integer piastres, recomputed on the
// server), the quote and the order must agree, and the points must really be spent. Real StoreDO on workerd; the shop is a gold-priced
// jewellery shop shape: 3690.00 of goods + 60.00 delivery.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Row = Record<string, any>;
const address = { name: 'A', phone: '+201001234567', area: 'Cairo', city: 'Cairo' };

async function shop(opts: { settings?: object; enabled?: 0 | 1 } = {}) {
  const store = `lr-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const op = async (name: string, args: object): Promise<Row> => {
    const a = (await stub.moneyOp(store, name, encodeRpc(args))) as
      | { ok: true; json: string }
      | { ok: false; code: string };
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<Row>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, loyalty_enabled, loyalty_settings) VALUES (?, ?, ?)`,
    store,
    opts.enabled ?? 1,
    JSON.stringify(opts.settings ?? {})
  );
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o1')`,
    store
  );
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm', ?, 'A', 'B', 'cust')`,
    store
  );
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Ring', 'ring', 369000, 50, 'active')`,
    store
  );
  await q(
    `INSERT INTO shipping_zones (id, store_id, name, countries, areas, rate, free_over, enabled) VALUES ('z', ?, 'Egypt', '[]', '[]', 6000, NULL, 1)`,
    store
  ).catch(() => undefined);
  await q(
    `INSERT INTO loyalty_points (id, store_id, customer_id, points, total_earned) VALUES ('l', ?, 'cust', 510, 510)`,
    store
  );
  const args = (extra: object = {}) => ({
    lines: [{ productId: 'p1', quantity: 1 }],
    customerId: 'cust',
    pointsToRedeem: 510,
    loyaltyFeatureEnabled: true,
    paymentMethod: 'cod',
    shippingAddress: address,
    ...extra,
  });
  return { store, op, q, args };
}

describe('loyalty redemption lands (live bug ORD-TQ4PC1-Z30B8)', () => {
  it('the quote and the order both take the points off: 510 points are 5.10 off, the points are spent', async () => {
    const s = await shop({ settings: { minRedeemPoints: 500 } });
    const quote = await s.op('quoteOrder', s.args());
    expect(quote.discount).toBe(510);
    const expected = quote.total as number;
    const placed = await s.op('createOrder', s.args({ expectedTotal: expected }));
    const order = (await s.q('SELECT * FROM orders WHERE id = ?', placed.orderId))[0]!;
    expect(order.discount).toBe(510);
    expect(order.loyalty_points_redeemed).toBe(510);
    expect(order.total).toBe(expected);
    const balance = (await s.q(`SELECT points FROM loyalty_points WHERE customer_id = 'cust'`))[0]!;
    expect(balance.points).toBe(0);
  });

  it('a redemption the server cannot apply is said in the quote, never silently dropped', async () => {
    // the merchant switch is off in the store config: the shopper must be told, and the total must not claim a discount
    const s = await shop({ enabled: 0 });
    const quote = await s.op('quoteOrder', s.args());
    expect(quote.discount).toBe(0);
    expect(quote.loyalty).toMatchObject({ requested: 510, applied: 0, reason: 'program_off' });
  });
});

// FOUND 2026-12-17: a wholesale shopper picked points and the order did not take them. That is the rule (Ruling B2B-M3: lines at a
// group or quantity price take no points); the checkout now says it before the shopper picks. These pin the server half.
describe('points on wholesale-priced lines (Ruling B2B-M3)', () => {
  async function wholesaleShop() {
    const s = await shop({ settings: { minRedeemPoints: 100, maxRedeemPercentage: 50 } });
    await s.q(
      `INSERT INTO customer_groups (id, store_id, name, is_wholesale, pricing_mode, discount_bps) VALUES ('g', ?, 'Trade', 1, 'percent_off', 1000)`,
      s.store
    );
    await s.q(`UPDATE customers SET group_id = 'g' WHERE id = 'crm'`);
    const wholesale = (extra: object = {}) =>
      s.args({
        buyer: { kind: 'session', userId: 'cust' },
        wholesaleEntitled: true,
        ...extra,
      });
    const points = async () =>
      (await s.q(`SELECT points FROM loyalty_points WHERE customer_id = 'cust'`))[0]!
        .points as number;
    const spent = async () =>
      (await s.q(`SELECT points FROM loyalty_transactions WHERE type = 'redeem_discount'`)).map(
        r => r.points
      );
    const orders = () => s.q('SELECT * FROM orders');
    return { ...s, wholesale, points, spent, orders };
  }

  it('an all-wholesale cart: the quote says why, the order charges that total and the points stay', async () => {
    const s = await wholesaleShop();
    const quote = await s.op('quoteOrder', s.wholesale());
    expect(quote.subtotal).toBe(332_100); // 369,000 less 10%
    expect(quote.discount).toBe(0);
    expect(quote.loyalty).toMatchObject({
      requested: 510,
      applied: 0,
      reason: 'no_eligible_goods',
    });
    await s.op('createOrder', s.wholesale({ expectedTotal: quote.total }));
    const [order] = await s.orders();
    expect(order).toMatchObject({ total: quote.total, discount: 0, loyalty_points_redeemed: null });
    expect(await s.points()).toBe(510);
    expect(await s.spent()).toEqual([]);
  });

  it('a refused order keeps the points; the accepted one spends them once, and a retry does not spend them again', async () => {
    const s = await wholesaleShop();
    await s.q(`UPDATE customer_groups SET discount_bps = 0, pricing_mode = 'none'`); // a member with no price of their own: retail goods
    const quote = await s.op('quoteOrder', s.wholesale());
    expect(quote.loyalty).toMatchObject({ requested: 510, applied: 510, discount: 510 });

    await expect(
      s.op('createOrder', s.wholesale({ expectedTotal: quote.total - 1, idempotencyKey: 'k1' }))
    ).rejects.toThrow('PRICE_CHANGED');
    expect(await s.orders()).toEqual([]);
    expect(await s.points()).toBe(510);
    expect(await s.spent()).toEqual([]);

    const send = () =>
      s.op('createOrder', s.wholesale({ expectedTotal: quote.total, idempotencyKey: 'k1' }));
    const first = await send();
    const again = await send();
    expect(again.orderId).toBe(first.orderId);
    expect(again).toMatchObject({ replayed: true, total: quote.total, loyaltyDiscount: 510 });
    const all = await s.orders();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      total: quote.total,
      discount: 510,
      loyalty_discount: 510,
      loyalty_points_redeemed: 510,
    });
    expect(await s.points()).toBe(0);
    expect(await s.spent()).toEqual([-510]);
  });

  it('a mixed cart takes points off its regular-price line only', async () => {
    const s = await wholesaleShop();
    // a public quantity price on p1 (2 or more), and p2 at its regular price of 5.00; no group price
    await s.q(`UPDATE customer_groups SET discount_bps = 0, pricing_mode = 'none'`);
    await s.q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p2', ?, 'Cloth', 'cloth', 500, 50, 'active')`,
      s.store
    );
    await s.q(
      `INSERT INTO product_price_tiers (id, store_id, product_id, min_qty, price_minor) VALUES ('t', ?, 'p1', 2, 300000)`,
      s.store
    );
    const cart = {
      lines: [
        { productId: 'p1', quantity: 2 },
        { productId: 'p2', quantity: 1 },
      ],
    };
    const quote = await s.op('quoteOrder', s.wholesale(cart));
    expect(quote.subtotal).toBe(600_500);
    // half of the 500 of regular-price goods, not half of 600,500
    expect(quote.loyalty).toEqual({ requested: 510, applied: 250, discount: 250 });
    await s.op('createOrder', s.wholesale({ ...cart, expectedTotal: quote.total }));
    const [order] = await s.orders();
    expect(order).toMatchObject({ total: quote.total, loyalty_discount: 250 });
    expect(await s.points()).toBe(260);
    expect(await s.spent()).toEqual([-250]);
  });
});
