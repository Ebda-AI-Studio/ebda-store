// The merchant's loyalty switch on the real StoreDO (workerd): while it is off a shopper earns nothing, in any way. The return of an
// order that earned points while it was on is in return-service-path.test.ts (the real return path).
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Row = Record<string, any>;
const on = { featureEnabled: true };

async function shop(enabled: 0 | 1) {
  const store = crypto.randomUUID();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const op = async (name: string, args: object): Promise<Row> => {
    const a = (await stub.moneyOp(store, name, encodeRpc(args))) as
      | { ok: true; json: string }
      | { ok: false; code: string };
    return a.ok ? decodeRpc<Row>(a.json) : { refused: a.code };
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await op('loyaltyReverseEarned', { orderId: 'nope' }); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, loyalty_enabled, loyalty_settings) VALUES (?, ?, '{}')`,
    store,
    enabled
  );
  for (const id of ['o1', 'o2'])
    await q(
      `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address)
       VALUES (?, ?, 'c1', ?, 'delivered', 'paid', 34500, 34500, '{}', '{}')`,
      id,
      store,
      id
    );
  const earn = (orderId: string) => op('loyaltyEarn', { customerId: 'c1', orderId, ...on });
  const turn = (to: 0 | 1) => q('UPDATE store_config SET loyalty_enabled = ?', to);
  const balance = async () => (await q('SELECT points AS n FROM loyalty_points'))[0]?.n;
  const ledger = async () =>
    (await q('SELECT type, points FROM loyalty_transactions ORDER BY created_at')).map(r => [
      r.type,
      r.points,
    ]);
  return { op, q, earn, turn, balance, ledger };
}

describe('the loyalty switch of the shop', () => {
  it('off: a delivered order gives no points and creates no member', async () => {
    const s = await shop(0);
    expect(await s.earn('o1')).toEqual({ pointsEarned: 0, newBalance: 0, replayed: false });
    expect(await s.balance()).toBeUndefined();
    expect(await s.ledger()).toEqual([]);
  });

  it('off: joining is refused and gives no welcome bonus; switched on it does', async () => {
    const s = await shop(0);
    const join = () => s.op('loyaltyInit', { customerId: 'c1', giveSignupBonus: true, ...on });
    expect(await join()).toEqual({ refused: 'LOYALTY_DISABLED' });
    expect(await s.balance()).toBeUndefined();
    await s.turn(1);
    await join();
    expect(await s.ledger()).toEqual([['earn_signup', 100]]);
  });

  it('off: a review gives no bonus', async () => {
    const s = await shop(0);
    const review = { customerId: 'c1', productId: 'p1', reviewId: 'r1', ...on };
    expect(await s.op('loyaltyReviewBonus', review)).toEqual({ awarded: false, points: 0 });
    expect(await s.ledger()).toEqual([]);
  });

  it('on: the order gives its points once, also when the same order is delivered again', async () => {
    const s = await shop(1);
    expect(await s.earn('o1')).toMatchObject({ pointsEarned: 345, replayed: false });
    expect(await s.earn('o1')).toMatchObject({ pointsEarned: 0, replayed: true });
    expect(await s.ledger()).toEqual([['earn_purchase', 345]]);
  });

  it('off after on: the points stay, the same order and a new one give nothing more', async () => {
    const s = await shop(1);
    await s.earn('o1');
    await s.turn(0);
    for (const id of ['o1', 'o2']) expect(await s.earn(id)).toMatchObject({ pointsEarned: 0 });
    expect(await s.balance()).toBe(345);
    // on again: the first order is still counted once
    await s.turn(1);
    expect(await s.earn('o1')).toMatchObject({ pointsEarned: 0, replayed: true });
    expect(await s.balance()).toBe(345);
  });
});
