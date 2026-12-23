// Who gets the wholesale price at checkout (real StoreDO on workerd): only the signed-in member, never a guest who types the
// member's phone, and an order is not booked at a price the buyer lost after seeing the quote.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, any>;
const PHONE = '+201001234567';

/** one product at 10000; the member `cust` (with PHONE) is in a group that takes 10% off */
async function shop() {
  const store = `wcp-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const op = async (name: string, args: object) =>
    (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
  const ok = async (name: string, args: object): Promise<Row> => {
    const a = await op(name, args);
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<Row>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await op('cancel', { orderId: 'nope' }); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'owner')`,
    store
  );
  await q(
    `INSERT INTO customer_groups (id, store_id, name, is_wholesale, pricing_mode, discount_bps) VALUES ('g', ?, 'Trade', 1, 'percent_off', 1000)`,
    store
  );
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id, phone, group_id) VALUES ('crm', ?, 'A', 'B', 'cust', ?, 'g')`,
    store,
    PHONE
  );
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 10000, 50, 'active')`,
    store
  );
  const args = (extra: object) => ({
    lines: [{ productId: 'p1', quantity: 1 }],
    paymentMethod: 'cod',
    shippingAddress: { name: 'A', phone: PHONE, area: 'Cairo', city: 'Cairo' },
    wholesaleEntitled: true,
    ...extra,
  });
  const member = (extra: object = {}) =>
    args({ customerId: 'cust', buyer: { kind: 'session', userId: 'cust' }, ...extra });
  const guest = () => args({ buyer: { kind: 'anonymous' } });
  return { op, ok, q, member, guest };
}

describe('the wholesale price at checkout', () => {
  it("goes to the signed-in member, not to a guest typing the member's phone", async () => {
    const s = await shop();
    expect((await s.ok('quoteOrder', s.member())).subtotal).toBe(9000);
    await s.ok('createOrder', s.guest());
    expect((await s.q('SELECT subtotal, total FROM orders'))[0]).toEqual({
      subtotal: 10000,
      total: 10000,
    });
  });

  it('revoked between the quote and the order: PRICE_CHANGED, nothing booked, no stock taken', async () => {
    const s = await shop();
    const { total } = await s.ok('quoteOrder', s.member());
    expect(total).toBe(9000);
    await s.q(`UPDATE customers SET group_id = NULL WHERE id = 'crm'`);

    expect(await s.op('createOrder', s.member({ expectedTotal: total }))).toMatchObject({
      ok: false,
      code: 'PRICE_CHANGED',
      status: 409,
    });
    expect((await s.q('SELECT COUNT(*) AS n FROM orders'))[0].n).toBe(0);
    expect((await s.q('SELECT inventory AS n FROM products'))[0].n).toBe(50);
  });
});
