import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Ruling P07-1 (b): the store engine compares WHAT was asked under a checkout key, not only who asked and which lines.
const ns = (env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> }).STORE_DO;
type Answer =
  | { ok: true; json: string }
  | { ok: false; code: string; status: number; meta?: Record<string, unknown> };

async function shop(store: string) {
  const stub = ns.get(ns.idFromName(store));
  const run = async (name: string, args: object) =>
    (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
  await run('cancel', { orderId: 'nope' }); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')`,
      store,
      store
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 1000, 50, 'active')`,
      store
    );
  });
  const send = (over: object = {}) =>
    run('createOrder', {
      lines: [{ productId: 'p1', quantity: 1 }],
      idempotencyKey: 'key-details-1',
      requestHash: 'hash-one',
      paymentMethod: 'cod',
      shippingAddress: { address1: '1 Test St' },
      ...over,
    });
  const sql = (q: string) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(q).toArray() as Array<{ n: number }>);
  return { send, sql };
}
const idOf = (a: Answer) => {
  expect(a.ok, JSON.stringify(a)).toBe(true);
  return decodeRpc<{ orderId: string }>((a as { json: string }).json).orderId;
};
const CONFLICT = { ok: false, code: 'IDEMPOTENCY_CONFLICT', status: 409 };

describe('the same checkout key with other details, in the store engine', () => {
  it('the same fingerprint replays the order; another one is refused and names the order', async () => {
    const s = await shop('key-hash');
    const first = await s.send();
    expect(idOf(await s.send())).toBe(idOf(first));
    expect(await s.send({ requestHash: 'hash-two' })).toMatchObject({
      ...CONFLICT,
      meta: { reason: 'changed', orderNumber: expect.any(String) },
    });
    expect((await s.sql('SELECT count(*) AS n FROM orders'))[0]!.n).toBe(1);
    expect((await s.sql('SELECT inventory AS n FROM products'))[0]!.n).toBe(49);
  });

  it('a changed request that arrives while the first one takes the cart hears that the cart is gone', async () => {
    const s = await shop('key-cart');
    const fill = (id: string) =>
      s.sql(
        `INSERT INTO cart_items (id, cart_id, product_id, quantity) VALUES ('${id}', 'cart-1', 'p1', 1)`
      );
    await s.sql(
      `INSERT INTO carts (id, store_id, session_id) VALUES ('cart-1', 'key-cart', 'sess')`
    );
    await fill('ci1');
    const [first, second] = await Promise.all([
      s.send({ cart: { id: 'cart-1' } }),
      s.send({ cart: { id: 'cart-1' }, requestHash: 'hash-two' }),
    ]);
    idOf(first);
    expect(second).toMatchObject({ ...CONFLICT, meta: { reason: 'changed', cartClaimed: true } });
    await fill('ci2'); // the shopper filled the cart again: a second order is possible, so nothing is said about the cart
    const later = await s.send({ cart: { id: 'cart-1' }, requestHash: 'hash-two' });
    expect(later).toMatchObject(CONFLICT);
    expect((later as { meta?: object }).meta).not.toHaveProperty('cartClaimed');
  });

  it('another customer is refused without a word about the order', async () => {
    const s = await shop('key-customer');
    idOf(await s.send());
    const other = await s.send({ customerId: 'someone-else' });
    expect(other).toMatchObject(CONFLICT);
    expect((other as { meta?: unknown }).meta).toEqual({ reason: 'other-customer' });
  });

  it('an order from before the fingerprint: its address and payment method are compared', async () => {
    const s = await shop('key-legacy');
    const first = await s.send();
    await s.sql('UPDATE orders SET checkout_request_hash = NULL');
    expect(idOf(await s.send({ requestHash: 'any' }))).toBe(idOf(first));
    expect(await s.send({ shippingAddress: { address1: '9 Other St' } })).toMatchObject(CONFLICT);
    expect(await s.send({ paymentMethod: 'paymob' })).toMatchObject(CONFLICT);
  });

  it('a caller that sends no fingerprint (WhatsApp) replays as before', async () => {
    const s = await shop('key-whatsapp');
    const first = await s.send({ requestHash: undefined });
    const again = await s.send({
      requestHash: undefined,
      shippingAddress: { address1: '9 Other St' },
    });
    expect(idOf(again)).toBe(idOf(first));
  });
});
