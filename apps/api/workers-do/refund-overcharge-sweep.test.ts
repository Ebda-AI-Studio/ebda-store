import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// MONEY-FACT-STORE-1 follow-up (canon M13): the nightly refund-over-charge reconcile on REAL workerd (StoreDO SQLite).
// Read-only over payments / orders; one event + one do_flags row per NEW or CHANGED overshoot; run twice = no second page;
// never edits refunded_amount, never touches the ledger; a foreign store's rows in the same SQLite are invisible and untouched.
// The same cases run on node:sqlite in packages/repo/test/do-refund-overcharge-sweep.test.ts.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Stub = ReturnType<typeof stubFor>;
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const sweep = async (stub: Stub, store: string, args: { cap?: number } = {}) => {
  const a = (await stub.moneyOp(store, 'refundOverchargeSweep', encodeRpc(args))) as Answer;
  if (!a.ok) throw new Error(`op failed: ${a.code}`);
  return decodeRpc<{
    scanned: number;
    found: number;
    unchanged: number;
    changed: Array<{ orderId: string; level: string; overMinor: number; chargedMinor: number }>;
    errors: string[];
    capped: boolean;
  }>(a.json);
};
const sql = <T = Record<string, unknown>>(stub: Stub, text: string, ...p: unknown[]) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(text, ...p).toArray() as unknown as T[]);

async function seed(store: string, accounting = 1) {
  const stub = stubFor(store);
  await stub.stockOp(store, 'setProduct', encodeRpc({ productId: 'nope', quantity: 0 })); // binds the store
  await sql(
    stub,
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, ?)`,
    store,
    accounting
  );
  return stub;
}
const order = (
  stub: Stub,
  store: string,
  id: string,
  total: number,
  refunded: number,
  meta?: object
) =>
  runInDurableObject(stub, (_i, state) => {
    const x = (q: string, ...p: unknown[]) => state.storage.sql.exec(q, ...p);
    x(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES (?, ?, ?, 'delivered', 'paid', ?, ?, '{}', '{}')`,
      id,
      store,
      `N-${id}`,
      total,
      total
    );
    x(
      `INSERT INTO payments (id, order_id, provider, status, amount, refunded_amount, metadata, created_at, updated_at) VALUES (?, ?, 'paymob', 'completed', ?, ?, ?, ?, ?)`,
      `pay-${id}`,
      id,
      total,
      refunded,
      meta ? JSON.stringify(meta) : null,
      Date.now(),
      Date.now()
    );
  });
const setRefunded = (stub: Stub, id: string, v: number) =>
  sql(stub, 'UPDATE payments SET refunded_amount = ? WHERE order_id = ?', v, id);
const events = (stub: Stub, store: string) =>
  sql<{ details: string }>(
    stub,
    `SELECT details FROM payment_events WHERE store_id = ? AND event_type = 'refund_over_reconciled' ORDER BY rowid`,
    store
  );
const flags = (stub: Stub) =>
  sql<{ name: string; value: number }>(
    stub,
    `SELECT name, value FROM do_flags WHERE name LIKE 'refund_over_reported:%'`
  );

describe('refund-over-charge sweep on workerd', () => {
  it('no overshoot: nothing found, nothing written', async () => {
    const stub = await seed('rs-clean');
    await order(stub, 'rs-clean', 'o1', 5000, 5000);
    await order(stub, 'rs-clean', 'o2', 5000, 2000);
    expect(await sweep(stub, 'rs-clean')).toMatchObject({ found: 0, changed: [], errors: [] });
    expect(await events(stub, 'rs-clean')).toHaveLength(0);
    expect(await flags(stub)).toHaveLength(0);
  });

  it('records an overshoot once, never edits the column, run twice reports nothing new', async () => {
    const stub = await seed('rs-once');
    await order(stub, 'rs-once', 'o1', 5000, 6000);
    const first = await sweep(stub, 'rs-once');
    expect(first.changed).toEqual([
      expect.objectContaining({
        orderId: 'o1',
        level: 'payment',
        overMinor: 1000,
        chargedMinor: 5000,
      }),
    ]);
    expect(await events(stub, 'rs-once')).toHaveLength(1);
    expect(await flags(stub)).toEqual([{ name: 'refund_over_reported:o1', value: 1000 }]);
    expect((await sql<{ a: number }>(stub, 'SELECT refunded_amount AS a FROM payments'))[0].a).toBe(
      6000
    );
    expect(await sweep(stub, 'rs-once')).toMatchObject({ found: 1, unchanged: 1, changed: [] });
    expect(await events(stub, 'rs-once')).toHaveLength(1);
  });

  it('a changed amount reports again; resolved clears the memory; a later overshoot reports again', async () => {
    const stub = await seed('rs-change');
    await order(stub, 'rs-change', 'o1', 5000, 5500);
    expect((await sweep(stub, 'rs-change')).changed).toHaveLength(1);
    await setRefunded(stub, 'o1', 5900);
    expect((await sweep(stub, 'rs-change')).changed).toEqual([
      expect.objectContaining({ overMinor: 900 }),
    ]);
    await setRefunded(stub, 'o1', 5000);
    expect(await sweep(stub, 'rs-change')).toMatchObject({ found: 0, changed: [] });
    expect(await flags(stub)).toHaveLength(0);
    await setRefunded(stub, 'o1', 5900);
    expect((await sweep(stub, 'rs-change')).changed).toHaveLength(1);
    expect(await events(stub, 'rs-change')).toHaveLength(3);
  });

  it('finds the excess #1173 clamped out of the column (metadata.refundExcessMinor)', async () => {
    const stub = await seed('rs-meta');
    await order(stub, 'rs-meta', 'o1', 5000, 5000, { refundExcessMinor: 700 });
    expect((await sweep(stub, 'rs-meta')).changed).toEqual([
      expect.objectContaining({ level: 'payment', overMinor: 700 }),
    ]);
  });

  it('finds an order refunded past what was paid across channels (card + store credit)', async () => {
    const stub = await seed('rs-order');
    await order(stub, 'rs-order', 'o1', 5000, 3000);
    await sql(
      stub,
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('c1', 'rs-order', 'A', 'B', 'u1')`
    );
    await sql(
      stub,
      `INSERT INTO customer_wallets (id, store_id, customer_id, balance, created_at, updated_at) VALUES ('w1', 'rs-order', 'c1', 0, ?, ?)`,
      Date.now(),
      Date.now()
    );
    await sql(
      stub,
      `INSERT INTO wallet_transactions (id, store_id, wallet_id, customer_id, amount, balance_after, type, idempotency_key, order_id, created_at)
       VALUES ('wt1', 'rs-order', 'w1', 'c1', 2500, 2500, 'refund_credit', 'k1', 'o1', ?)`,
      Date.now()
    );
    expect((await sweep(stub, 'rs-order')).changed).toEqual([
      expect.objectContaining({ level: 'order', overMinor: 500, chargedMinor: 5000 }),
    ]);
  });

  it('two stores: a foreign store row in the same SQLite is never seen, flagged, or cleared', async () => {
    const stub = await seed('rs-a');
    await order(stub, 'rs-a', 'a1', 5000, 5000);
    await order(stub, 'rs-b', 'b1', 5000, 6500); // another store's order in this DO
    expect(await sweep(stub, 'rs-a')).toMatchObject({
      scanned: 1,
      found: 0,
      changed: [],
      errors: [],
    });
    expect(await events(stub, 'rs-b')).toHaveLength(0);
    // the DO is bound to rs-a: a sweep asked for another store is refused outright, and nothing was written for either
    await expect(sweep(stub, 'rs-b')).rejects.toThrow('STORE_MISMATCH');
    expect(await flags(stub)).toHaveLength(0);
    expect(await events(stub, 'rs-a')).toHaveLength(0);
    expect(await events(stub, 'rs-b')).toHaveLength(0);
    // (the foreign store's memory surviving a sweep of this store is proved on the node twin)
  });

  it('accounting off: still found, and no journal entry is created', async () => {
    const stub = await seed('rs-off', 0);
    await order(stub, 'rs-off', 'o1', 5000, 6000);
    expect((await sweep(stub, 'rs-off')).changed).toHaveLength(1);
    expect((await sql<{ n: number }>(stub, 'SELECT COUNT(*) AS n FROM journal_entries'))[0].n).toBe(
      0
    );
  });

  it('the cap resumes from a saved cursor: night 2 reaches an overshoot past the cap, then the pass wraps', async () => {
    const stub = await seed('rs-cap');
    for (const id of ['o1', 'o2', 'o3', 'o4']) await order(stub, 'rs-cap', id, 5000, 5000);
    await order(stub, 'rs-cap', 'o5', 5000, 6000); // past the first two slices
    const cursor = async () =>
      (
        await sql<{ name: string }>(
          stub,
          `SELECT name FROM do_flags WHERE name LIKE 'refund_over_cursor:rs-cap:%'`
        )
      ).map(f => f.name);
    expect(await sweep(stub, 'rs-cap', { cap: 2 })).toMatchObject({
      scanned: 2,
      found: 0,
      capped: true,
    });
    expect(await cursor()).toEqual(['refund_over_cursor:rs-cap:o2']);
    expect(await sweep(stub, 'rs-cap', { cap: 2 })).toMatchObject({
      scanned: 2,
      found: 0,
      capped: true,
    });
    const n3 = await sweep(stub, 'rs-cap', { cap: 2 });
    expect(n3).toMatchObject({ scanned: 1, found: 1, capped: false });
    expect(n3.changed).toEqual([expect.objectContaining({ orderId: 'o5', overMinor: 1000 })]);
    expect(await cursor()).toEqual([]); // wrapped
  });
});

// Returns completed through the REAL operations, every way to pay back, at once and line by line. However the refund is
// recorded (store credit in the wallet, or only on the return when the store has no wallet; one refund document or one per
// return), money that was given back once is never an overshoot.
describe('no false alarm on correctly completed returns', () => {
  const TOTAL = 18000; // two lines (5000 + 7000) + shipping 6000

  async function paidOrder(store: string, walletPaid: number) {
    const stub = await seed(store);
    await runInDurableObject(stub, (_i, state) => {
      const x = (q: string, ...p: unknown[]) => void state.storage.sql.exec(q, ...p);
      for (const [id, price] of [
        ['p1', 5000],
        ['p2', 7000],
      ] as const)
        x(
          `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES (?, ?, ?, ?, ?, 5, 'active', 1000)`,
          id,
          store,
          id,
          id,
          price
        );
      x(
        `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', ?, 'A', 'B', 'cust')`,
        store
      );
      x(
        `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
         VALUES ('o1', ?, 'cust', 'ORD-1', 'delivered', 'paid', 12000, 0, 0, 6000, ?, ?, '{}', '{}', 1, 1, 1)`,
        store,
        TOTAL,
        walletPaid
      );
      x(
        `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'p1', 1, 5000, 5000, 1000), ('i2', 'o1', 'p2', 'p2', 1, 7000, 7000, 1000)`
      );
      x(
        `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay1', 'o1', 'cod', 'completed', ?, 1, 1)`,
        TOTAL - walletPaid
      );
      if (walletPaid > 0) {
        x(
          `INSERT INTO customer_wallets (id, store_id, customer_id, balance) VALUES ('w1', ?, 'cust', 0)`,
          store
        );
        x(
          `INSERT INTO wallet_transactions (id, store_id, wallet_id, customer_id, order_id, type, amount, balance_after, idempotency_key, created_at) VALUES ('wt1', ?, 'w1', 'cust', 'o1', 'order_payment', ?, 0, 'order-pay:o1', 1)`,
          store,
          -walletPaid
        );
      }
    });
    return stub;
  }

  async function completeReturn(
    stub: Stub,
    store: string,
    ids: string[],
    refundMethod: string,
    walletFeature: boolean
  ) {
    const op = async (name: string, args: object) => {
      const a = (await stub.moneyOp(store, name as never, encodeRpc(args))) as Answer;
      if (!a.ok) throw new Error(`${name} refused: ${a.code}`);
      return decodeRpc<Record<string, unknown>>(a.json);
    };
    const { returnId } = await op('returnCreate', {
      orderId: 'o1',
      customerId: 'cust',
      type: 'return',
      reason: 'x',
      items: ids.map(i => ({
        orderItemId: i,
        productId: i === 'i1' ? 'p1' : 'p2',
        quantity: 1,
        productName: i,
      })),
    });
    await op('returnStatus', { returnId, status: 'approved', userId: 'u1' });
    await op('returnStatus', { returnId, status: 'received', userId: 'u1' });
    await op('returnClaim', { returnId, refundMethod, walletFeature });
    await op('returnFinish', { returnId, refundMethod, userId: 'u1', walletFeature });
  }

  const cases = [
    { method: 'cash', wallet: true, walletPaid: 0 },
    { method: 'bank_transfer', wallet: false, walletPaid: 0 },
    { method: 'store_credit', wallet: true, walletPaid: 0 },
    { method: 'store_credit', wallet: false, walletPaid: 0 },
    { method: 'cash', wallet: true, walletPaid: 4000 },
    { method: 'store_credit', wallet: true, walletPaid: 4000 },
  ];
  for (const c of cases)
    for (const parts of [[['i1', 'i2']], [['i1'], ['i2']]])
      it(`${c.method}, wallet feature ${c.wallet ? 'on' : 'off'}, ${c.walletPaid} paid from the wallet, ${parts.length} return(s)`, async () => {
        const store = `rs-ok-${c.method}-${c.wallet}-${c.walletPaid}-${parts.length}`;
        const stub = await paidOrder(store, c.walletPaid);
        for (const ids of parts) await completeReturn(stub, store, ids, c.method, c.wallet);
        const done = await sql<{ n: number }>(
          stub,
          "SELECT COUNT(*) AS n FROM returns WHERE status = 'completed' AND refund_amount > 0"
        );
        expect(done[0].n).toBe(parts.length);
        expect(await sweep(stub, store)).toMatchObject({
          scanned: 1,
          found: 0,
          changed: [],
          errors: [],
        });
      });
});
