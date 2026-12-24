import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Ruling WALLET-GL-1 on real workerd (ported from tests/integration/accounting/wallet-gl.test.ts, a Postgres test): every store-credit
// movement is journaled on 2150 "Customer Wallet Liability", and after any mix of them the trial-balance figure for 2150 equals the sum
// of the customers' wallet balances. A store on its own Durable Object; each case is its own store.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Row = Record<string, any>;
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };

async function world() {
  const store = crypto.randomUUID();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const raw = async (name: string, args: object) =>
    (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
  const op = async (name: string, args: object): Promise<Row> => {
    const a = await raw(name, args);
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<Row>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await raw('cancel', { orderId: 'nope' }); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
    store
  );
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'owner')`,
    store
  );
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 8000, 100, 'active')`,
    store
  );
  const chart: Array<[string, string]> = [
    ['1000', 'asset'],
    ['1010', 'asset'],
    ['1020', 'asset'],
    ['1030', 'asset'],
    ['1200', 'asset'],
    ['2100', 'liability'],
    ['2150', 'liability'],
    ['2160', 'liability'],
    ['4000', 'revenue'],
    ['4010', 'revenue'],
    ['4090', 'revenue'],
    ['4100', 'revenue'],
    ['5000', 'expense'],
    ['5950', 'expense'],
  ];
  for (const [code, type] of chart)
    await q(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a' || ?, ?, ?, ?, ?, 1)`,
      code,
      store,
      code,
      code,
      type
    );
  let n = 0;
  const customer = async () => {
    const user = `c${++n}-${crypto.randomUUID()}`;
    await q(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id, email) VALUES (?, ?, 'C', 'D', ?, ?)`,
      `crm-${user}`,
      store,
      user,
      `${user}@example.test`
    );
    return user;
  };
  /** the store's trial balance for one account code: credits minus debits across every journal line */
  const creditBalance = async (code: string) =>
    Number(
      (
        await q(
          `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = ?`,
          code
        )
      )[0]!.n
    );
  const walletSum = async () =>
    Number((await q('SELECT COALESCE(SUM(balance), 0) AS n FROM customer_wallets'))[0]!.n);
  const adjust = (customerId: string, amount: number, key = `adj-${crypto.randomUUID()}`) =>
    raw('walletEntry', {
      customerId,
      amount,
      type: 'admin_adjust',
      idempotencyKey: key,
      note: 'goodwill',
      actorId: 'owner',
    });
  /** a paid order of `total`, of which `walletAmount` came out of the shopper's wallet, booked through the sale journal */
  const walletOrder = async (customerId: string, total: number, walletAmount: number) => {
    const placed = await op('createOrder', {
      lines: [{ productId: 'p1', quantity: 1 }],
      customerId,
      walletAmount,
      paymentMethod: 'card',
      shippingAddress: { name: 'A', phone: '+201001234567' },
    });
    const orderId = placed.orderId as string;
    await q(
      `UPDATE orders SET status = 'confirmed', payment_status = 'paid', subtotal = ?1, total = ?1 WHERE id = ?2`,
      total,
      orderId
    );
    if (total - walletAmount > 0)
      await q(
        `INSERT INTO payments (id, order_id, provider, status, amount, transaction_id, created_at, updated_at) VALUES (?, ?, 'kashier', 'completed', ?, ?, ?, ?)`,
        `pay-${orderId}`,
        orderId,
        total - walletAmount,
        `tx-${orderId}`,
        Date.now(),
        Date.now()
      );
    await op('journalSale', { orderId });
    return { id: orderId };
  };
  return { store, stub, raw, op, q, customer, creditBalance, walletSum, adjust, walletOrder };
}

describe('wallet GL (Ruling WALLET-GL-1)', () => {
  it('issue, admin reversal, redemption, whole-order refund and a forfeit all keep 2150 == sum(wallets)', async () => {
    const w = await world();
    const a = await w.customer();
    const b = await w.customer();

    await w.adjust(a, 10_000);
    await w.adjust(b, 4_000);
    await w.adjust(a, -1_500); // admin reverses part of a credit
    expect(await w.creditBalance('2150')).toBe(await w.walletSum());
    expect(await w.creditBalance('5950')).toBe(-12_500); // goodwill expense, net debit

    // a spends 3 000 of the wallet on a 8 000 order (the cash part 5 000 is journaled normally)
    const order = await w.walletOrder(a, 8_000, 3_000);
    expect(await w.walletSum()).toBe(5_500 + 4_000);
    expect(await w.creditBalance('2150')).toBe(await w.walletSum());
    const cash = await w.q(
      `SELECT COALESCE(SUM(l.debit), 0) AS n FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id JOIN accounts ac ON ac.id = l.account_id
        WHERE j.source = 'order' AND j.source_id = ? AND ac.code LIKE '10%'`,
      order.id
    );
    expect(Number(cash[0]!.n)).toBe(5_000);

    // the whole order is refunded: the sale is reversed (2150 credited back) and the spend returns
    await w.op('refundBook', { orderId: order.id, keepPaymentStatus: true });
    await w.op('journalRefund', { orderId: order.id });
    expect(await w.walletSum()).toBe(8_500 + 4_000);
    expect(await w.creditBalance('2150')).toBe(await w.walletSum());

    // b is erased: the remaining balance is written off to "unused store credit"
    await w.op('eraseShopper', {
      userId: b,
      role: 'customer',
      email: `${b}@example.test`,
      emailVerified: true,
      phone: null,
      smsPhoneKey: null,
      provenBuyerKey: null,
      actorId: 'system',
      capWindowMs: 86_400_000,
    });
    expect(await w.creditBalance('4100')).toBe(4_000);
    expect(await w.creditBalance('2150')).toBe(await w.walletSum());
    expect(await w.walletSum()).toBe(8_500);
  });

  it('a replayed movement journals exactly once', async () => {
    const w = await world();
    const c = await w.customer();
    const key = `replay-${crypto.randomUUID()}`;
    const before = await w.creditBalance('2150');
    await w.adjust(c, 700, key);
    await w.adjust(c, 700, key);
    expect(await w.creditBalance('2150')).toBe(before + 700);
  });

  it('a wallet-only order journals the WHOLE order (no more unjournaled orders)', async () => {
    const w = await world();
    const c = await w.customer();
    await w.adjust(c, 2_000);
    const order = await w.walletOrder(c, 2_000, 2_000);
    const lines = await w.q(
      `SELECT ac.code AS code, l.debit AS debit FROM journal_entries j JOIN journal_lines l ON l.entry_id = j.id JOIN accounts ac ON ac.id = l.account_id
        WHERE j.source = 'order' AND j.source_id = ?`,
      order.id
    );
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some(l => l.code === '2150' && l.debit === 2_000)).toBe(true);
    expect(lines.some(l => String(l.code).startsWith('10') && l.debit > 0)).toBe(false);
  });
});
