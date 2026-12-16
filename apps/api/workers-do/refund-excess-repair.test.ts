import { describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

vi.mock('../src/services/alerts.service', () => ({
  sendAlert: vi.fn(async () => ({ sent: false })),
}));

import '../src/lib/store-scope-resolver'; // installs the real D1 store directory, as the Worker does
import { runRefundExcessRepair } from '../src/lib/accounting/refund-excess-repair';

// LIVE CASE (Amelia, order ORD-TPBNXA-IKWM3): the sale of 160 reversed whole by a refund of 100. The repair re-books the 60 as
// `<orderId>:correction`, never edits a ledger row, and the daily excess check subtracts it. Real workerd + real StoreDO + D1
// store directory, uuid store / order ids.
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const STORE = '6e2d1f6b-8c2f-4d63-9b64-1b2c3d4e5f60';
const ORDER = 'dcaf9d9c-9d49-4946-bde4-ca0b1a5e3555';
const stub = e.STORE_DO.get(e.STORE_DO.idFromName(STORE));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (name: string, args: object, key?: string) =>
  (await stub.moneyOp(STORE, name, encodeRpc(args), key)) as Answer;
const val = <T = any>(a: Answer): T => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<T>(a.json);
};
const sql = <T>(q: string, ...a: unknown[]) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(q, ...a).toArray() as T[]);
const run = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
const now = Date.now();
const entries = () =>
  sql<{ source_id: string; status: string }>(
    `SELECT source_id, status FROM journal_entries ORDER BY rowid`
  );
const net = async (code: string) =>
  (
    await sql<{ n: number }>(
      `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = ?`,
      code
    )
  )[0]!.n;

describe('refund excess repair (workerd + StoreDO)', () => {
  it('fixture: the sale of 160 reversed whole, 100 refunded', async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    await e.PLATFORM_DB.prepare(
      "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'rx', 'rx', 'owner', 'do', 'active', ?2, ?2)"
    )
      .bind(STORE, now)
      .run();
    await stub.seed({
      store: { id: STORE, slug: 'rx', name: 'rx', currency: 'EGP', createdAt: now, updatedAt: now },
      products: [],
    });
    await sql(
      `INSERT OR IGNORE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'rx', 'owner')`,
      STORE
    );
    await sql(
      `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
      STORE
    );
    await sql(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', ?, 'Ring', 'ring', 10000, 30, 'active', 0)`,
      STORE
    );
    await sql(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', ?, 'A', 'B', 'cust')`,
      STORE
    );
    for (const [c, t] of [
      ['1020', 'asset'],
      ['1200', 'asset'],
      ['2100', 'liability'],
      ['4000', 'revenue'],
      ['4010', 'revenue'],
      ['4090', 'revenue'],
      ['5000', 'expense'],
    ])
      await sql(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a' || ?, ?, ?, ?, ?, 1)`,
        c,
        STORE,
        c,
        c,
        t
      );
    await sql(
      `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
       VALUES (?, ?, 'cust', 'ORD-TPBNXA-IKWM3', 'delivered', 'paid', 10000, 0, 0, 6000, 16000, 0, '{}', '{}', ?, ?, ?)`,
      ORDER,
      STORE,
      now - 1000,
      now - 1000,
      now - 5000
    );
    await sql(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', ?, 'p1', 'Ring', 1, 10000, 10000, 0)`,
      ORDER
    );
    await sql(
      `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay1', ?, 'cod', 'completed', 16000, ?, ?)`,
      ORDER,
      now,
      now
    );
    // the refund of 100 as the books' record of it (a refund recorded by amount): no entry took it back
    await sql(
      `INSERT INTO order_events (id, store_id, order_id, from_status, to_status, actor_id, metadata, created_at) VALUES ('ev1', ?, ?, NULL, 'partial_refund_recorded', NULL, ?, ?)`,
      STORE,
      ORDER,
      JSON.stringify({ refundKey: 'k1', amount: 10000 }),
      now - 3000
    );
    expect(val(await op('journalSale', { orderId: ORDER })).posted).toBe(true);
    // the defect: the whole sale entry reversed for a refund of 10000. The whole-order op does exactly that for a cancelled
    // order; the order then stands again with the 10000 refund recorded, which is the state Amelia's books were left in.
    await sql(`UPDATE orders SET status = 'cancelled' WHERE id = ?`, ORDER);
    val(await op('journalRefund', { orderId: ORDER, reason: 'refund applied' }));
    await sql(`UPDATE orders SET status = 'delivered' WHERE id = ?`, ORDER);
    expect((await entries()).find(x => x.source_id === ORDER)?.status).toBe('reversed');
  });

  it('a write without a store is refused, an unknown store is a 404', async () => {
    await expect(run(() => runRefundExcessRepair({ dryRun: false }))).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(
      run(() =>
        runRefundExcessRepair({ dryRun: true, storeId: '00000000-0000-4000-8000-000000000000' })
      )
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  let digest = '';
  it('dry run shows the sale restored and the refund booked its ordinary way, and writes nothing', async () => {
    const before = await entries();
    const r = await run(() => runRefundExcessRepair({ dryRun: true, storeId: STORE }));
    expect(r.totals).toMatchObject({ orders: 1, posted: 0, errors: 0 });
    const c = r.stores[0]!.corrections[0]!;
    expect(c).toMatchObject({ orderId: ORDER, excess: 6000, posted: false });
    expect(c.lines).toEqual(
      expect.arrayContaining([
        { code: '1020', debit: 16000, credit: 0 },
        { code: '4000', debit: 0, credit: 10000 },
        { code: '4010', debit: 0, credit: 6000 },
      ])
    );
    expect(c.rebooked).toEqual([
      {
        sourceId: `${ORDER}:partial:refund:k1`,
        lines: [
          { code: '4090', debit: 10000, credit: 0 },
          { code: '1020', debit: 0, credit: 10000 },
        ],
      },
    ]);
    digest = c.digest;
    expect(await entries()).toEqual(before);
  });

  it('a real run without the dry run digests is refused; with a stale digest it posts nothing', async () => {
    await expect(
      run(() => runRefundExcessRepair({ dryRun: false, storeId: STORE }))
    ).rejects.toMatchObject({ statusCode: 400 });
    const before = await entries();
    const stale = await run(() =>
      runRefundExcessRepair({
        dryRun: false,
        storeId: STORE,
        digests: { [ORDER]: '0000000000000000' },
      })
    );
    expect(stale.stores[0]!.corrections[0]).toMatchObject({ skipped: 'changed_since_dry_run' });
    expect(await entries()).toEqual(before);
  });

  it('a real run restores the sale, books the refund its ordinary way, edits nothing, and the second run finds nothing', async () => {
    const before = await entries();
    const r = await run(() =>
      runRefundExcessRepair({
        dryRun: false,
        storeId: STORE,
        orderId: ORDER,
        digests: { [ORDER]: digest },
      })
    );
    expect(r.totals).toMatchObject({ orders: 1, posted: 1 });
    const after = await entries();
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length)).toEqual([
      { source_id: `${ORDER}:correction`, status: 'posted' },
      { source_id: `${ORDER}:partial:refund:k1`, status: 'posted' },
    ]);
    // what a refund of 100 on a sale of 160 leaves: shipping income 60 stands, cash 60 in
    expect(await net('4010')).toBe(6000);
    expect(await net('4000')).toBe(10000);
    expect(await net('4090')).toBe(-10000);
    expect(await net('1020')).toBe(-6000);
    const tb = (
      await sql<{ d: number; c: number }>(
        `SELECT COALESCE(SUM(debit), 0) AS d, COALESCE(SUM(credit), 0) AS c FROM journal_lines`
      )
    )[0]!;
    expect(tb.d).toBe(tb.c);
    const again = await run(() => runRefundExcessRepair({ dryRun: true, storeId: STORE }));
    expect(again.totals.orders).toBe(0);
    expect((await entries()).length).toBe(after.length);
    // the daily check no longer lists it
    const stale = val(await op('journalStaleCount', { day: '2026-12-16', maxAgeHours: 24 }));
    expect(stale.refundExcess.orders).toBe(0);
  });
});
