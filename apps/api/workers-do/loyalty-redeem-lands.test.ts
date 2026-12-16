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
