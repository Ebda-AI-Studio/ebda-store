import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// PROOF-TESTS-1217 row 748 (first half): an order that holds TWO cash-on-delivery payment rows (a failed first attempt, then a
// fresh one) is settled on the row that is still waiting for its cash (`cod_pending`), whichever of the two is older. Before
// #1356 mark-paid took the oldest row, completed a dead one and left the live one pending. Real StoreDO on workerd.
// (The second half of the row, a rule for an order whose ONLY COD row is cancelled/expired, is a decision, not tested here.)
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };

async function twoRows(store: string, older: string, newer: string) {
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    const x = (sql: string, ...p: unknown[]) => s.storage.sql.exec(sql, ...p);
    x(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o')`,
      store
    );
    x(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address)
       VALUES ('o1', ?, 'ORD-748', 'shipped', 'unpaid', 10000, 10000, '{}', '{}')`,
      store
    );
    const pay = (id: string, status: string, at: number) =>
      x(
        `INSERT INTO payments (id, order_id, provider, status, amount, currency, metadata, created_at, updated_at) VALUES (?, 'o1', 'cod', ?, 10000, 'EGP', '{}', ?, ?)`,
        id,
        status,
        at,
        at
      );
    pay('old-row', older, 1000);
    pay('new-row', newer, 2000);
  });
  const rows = () =>
    runInDurableObject(stub, (_i, s) =>
      Object.fromEntries(
        s.storage.sql
          .exec(`SELECT id, status FROM payments`)
          .toArray()
          .map(r => [r.id as string, r.status as string])
      )
    );
  const orderPaid = () =>
    runInDurableObject(
      stub,
      (_i, s) => s.storage.sql.exec(`SELECT payment_status AS p FROM orders`).one().p as string
    );
  const markPaid = async () => {
    const a = (await stub.moneyOp(store, 'codMarkPaid', encodeRpc({ orderIds: ['o1'] }))) as
      | { ok: true; json: string }
      | { ok: false; code: string };
    if (!a.ok) throw new Error(`refused ${a.code}`);
    return decodeRpc<{ updated: Array<{ paymentId: string }> }>(a.json);
  };
  return { rows, orderPaid, markPaid };
}

describe('PROOF-TESTS-1217 row 748: COD mark-paid settles the row still waiting for cash', () => {
  it('older row failed, newer row cod_pending: the newer one is completed, the dead one untouched', async () => {
    const t = await twoRows('proof748-a', 'failed', 'cod_pending');
    const r = await t.markPaid();
    expect(r.updated.map(u => u.paymentId)).toEqual(['new-row']);
    expect(await t.rows()).toEqual({ 'old-row': 'failed', 'new-row': 'completed' });
    expect(await t.orderPaid()).toBe('paid');
  });

  it('older row cod_pending, newer row cancelled: the OLDER (live) one is completed', async () => {
    const t = await twoRows('proof748-b', 'cod_pending', 'cancelled');
    const r = await t.markPaid();
    expect(r.updated.map(u => u.paymentId)).toEqual(['old-row']);
    expect(await t.rows()).toEqual({ 'old-row': 'completed', 'new-row': 'cancelled' });
    expect(await t.orderPaid()).toBe('paid');
  });

  it('a second click books nothing again', async () => {
    const t = await twoRows('proof748-c', 'expired', 'cod_pending');
    expect((await t.markPaid()).updated).toHaveLength(1);
    expect((await t.markPaid()).updated).toHaveLength(0);
    expect(await t.rows()).toEqual({ 'old-row': 'expired', 'new-row': 'completed' });
  });
});
