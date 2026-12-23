import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Row 3727: an order the merchant types in (phone, chat) has no payment row, so "mark paid" refused it every time. Marking it paid
// now records one cash row for everything due. An order that holds any payment row keeps the old rules. Real StoreDO on workerd.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };

async function phoneOrder(
  store: string,
  o: { wallet?: number; status?: string; pay?: [provider: string, status: string] } = {}
) {
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    const x = (sql: string, ...p: unknown[]) => s.storage.sql.exec(sql, ...p);
    x(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o')`,
      store
    );
    x(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, wallet_amount, shipping_address, billing_address)
       VALUES ('o1', ?, 'ORD-3727', ?, 'unpaid', 10000, 10000, ?, '{}', '{}')`,
      store,
      o.status ?? 'pending',
      o.wallet ?? 0
    );
    if (o.pay)
      x(
        `INSERT INTO payments (id, order_id, provider, status, amount, currency, metadata, created_at, updated_at) VALUES ('p1', 'o1', ?, ?, 10000, 'EGP', '{}', 1, 1)`,
        o.pay[0],
        o.pay[1]
      );
  });
  const read = <T>(sql: string) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql).toArray() as T[]);
  const rows = () =>
    read<{ provider: string; status: string; amount: number }>(
      `SELECT provider, status, amount FROM payments`
    );
  const order = async () =>
    (
      await read<{ payment_status: string; status: string }>(
        `SELECT payment_status, status FROM orders`
      )
    )[0];
  const markPaid = async (method?: string) => {
    const a = (await stub.moneyOp(
      store,
      'codMarkPaid',
      encodeRpc({ orderIds: ['o1'], ...(method ? { method } : {}) })
    )) as { ok: true; json: string } | { ok: false; code: string };
    if (!a.ok) throw new Error(`refused ${a.code}`);
    return decodeRpc<{ updated: unknown[] }>(a.json);
  };
  /** books on, then the order's sale entry: the account codes its money went into */
  const saleDebits = async () => {
    await runInDurableObject(stub, (_i, s) => {
      const x = (sql: string, ...p: unknown[]) => s.storage.sql.exec(sql, ...p);
      x(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`, store);
      for (const code of ['1000', '1020', '1030', '1200', '2100', '2150', '4000', '4010', '5000'])
        x(
          `INSERT OR IGNORE INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, 'asset', 1)`,
          `a${code}`,
          store,
          code,
          code
        );
    });
    await stub.moneyOp(store, 'journalSale', encodeRpc({ orderId: 'o1' }));
    return (
      await read<{ code: string }>(
        `SELECT a.code FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.debit > 0`
      )
    ).map(r => r.code);
  };
  return { rows, order, markPaid, saleDebits };
}

describe('row 3727: mark-paid on an order with no payment row', () => {
  for (const [method, provider, account] of [
    ['cash', 'cod', '1020'],
    ['instapay', 'instapay', '1000'],
    ['bank_transfer', 'cod', '1030'],
  ] as const)
    it(`records one ${method} row for the total, once`, async () => {
      const t = await phoneOrder(`row3727-${method}`);
      expect((await t.markPaid(method)).updated).toHaveLength(1);
      expect((await t.markPaid(method)).updated).toHaveLength(0);
      expect(await t.rows()).toEqual([{ provider, status: 'completed', amount: 10000 }]);
      expect(await t.order()).toEqual({ payment_status: 'paid', status: 'confirmed' });
      expect(await t.saleDebits()).toEqual([account]);
    });

  // a page opened before the order got its cash row: the answer must not be dropped and the money booked as cash
  it('refuses a bank transfer answer for an order that already holds a cash row', async () => {
    const t = await phoneOrder('row3727-stale', { pay: ['cod', 'cod_pending'] });
    const before = await t.rows();
    expect((await t.markPaid('bank_transfer')).updated).toHaveLength(0);
    expect(await t.rows()).toEqual(before);
    expect((await t.order()).payment_status).toBe('unpaid');
  });

  it('writes nothing when nobody said how the money came in', async () => {
    const t = await phoneOrder('row3727-unsaid');
    expect((await t.markPaid()).updated).toHaveLength(0);
    expect(await t.rows()).toEqual([]);
    expect((await t.order()).payment_status).toBe('unpaid');
  });

  it('records what is due after the wallet share', async () => {
    const t = await phoneOrder('row3727-b', { wallet: 3000 });
    await t.markPaid('cash');
    expect(await t.rows()).toEqual([{ provider: 'cod', status: 'completed', amount: 7000 }]);
  });

  for (const [name, o] of [
    ['a cancelled order', { status: 'cancelled' }],
    ['an order with an online attempt', { pay: ['paymob', 'failed'] as [string, string] }],
    ['nothing left to collect', { wallet: 10000 }],
  ] as const)
    it(`leaves ${name} alone`, async () => {
      const t = await phoneOrder(`row3727-${name.replaceAll(' ', '-')}`, o);
      const before = await t.rows();
      expect((await t.markPaid('cash')).updated).toHaveLength(0);
      expect(await t.rows()).toEqual(before);
      expect((await t.order()).payment_status).toBe('unpaid');
    });
});
