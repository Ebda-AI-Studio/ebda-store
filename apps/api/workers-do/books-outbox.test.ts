// @runtime: workers
// Self-correcting books, step 1 (BOOKS-SELF-CORRECT-1; BOOKS-REPAIR-STEP1-1222: built, switched OFF). Real StoreDO on workerd, uuid ids.
// The same money paths run twice: with the switch off (the default) nothing may be written; with it on, each leaves one row beside the
// money and the store's own alarm posts the entry. No queued job runs unless a case says so.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  abortAllDurableObjects,
  env,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import { STORE_MIGRATIONS } from '@ebda-src/cf-schema';
import { BACKORDER_CANCEL_MARKER } from '../../../packages/repo/src/do/backorder-cancel';
import { runMigrations } from '../src/cf/store-do/migrations';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { ensurePlatformIndex } from './platform-index';

const e = env as unknown as {
  STORE_DO: DurableObjectNamespace<StoreDO>;
  TEST_BOOKS_RUNBOOK: { undo: string; oldKeys: string; notInBooks: string };
};
const runbook = e.TEST_BOOKS_RUNBOOK;
type Answer = { ok: true; json: string } | { ok: false; code: string };
type Row = Record<string, any>;
const now = Date.now();
const MIN = 60_000;

/** A shop with books on. Orders are 2 x 5000 + 6000 delivery = 16000. */
async function shop(o: { on?: boolean; accounting?: boolean } = {}) {
  const id = crypto.randomUUID();
  // a fresh stub each time: an old one is dead after a kill
  const stub = () => e.STORE_DO.get(e.STORE_DO.idFromName(id));
  const sql = (q: string, ...a: unknown[]) =>
    runInDurableObject(stub(), (_i, s) => s.storage.sql.exec(q, ...a).toArray() as Row[]);
  const op = async (name: string, args: object): Promise<any> => {
    const r = (await stub().moneyOp(id, name, encodeRpc(args))) as Answer;
    if (!r.ok) throw new Error(`refused ${r.code}`);
    return decodeRpc<any>(r.json);
  };
  await stub().seed({
    store: { id, slug: id, name: 'Shop', currency: 'EGP', createdAt: now, updatedAt: now },
    products: [],
  });
  await sql(
    `INSERT OR IGNORE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')`,
    id,
    id
  );
  await sql(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, ?)`,
    id,
    o.accounting === false ? 0 : 1
  );
  await sql(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', ?, 'Tee', 'tee', 5000, 30, 'active', 2000)`,
    id
  );
  await sql(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm', ?, 'A', 'B', 'cust')`,
    id
  );
  for (const [c, t] of [
    ['1000', 'asset'],
    ['1020', 'asset'],
    ['1200', 'asset'],
    ['2100', 'liability'],
    ['2150', 'liability'],
    ['2160', 'liability'],
    ['4000', 'revenue'],
    ['4010', 'revenue'],
    ['4090', 'revenue'],
    ['5000', 'expense'],
  ])
    await sql(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, ?, 1)`,
      `a${c}`,
      id,
      c,
      c,
      t
    );
  if (o.on) await op('booksSelfCorrect', { on: true });

  let n = 0;
  const order = async (status = 'delivered', pay: 'unpaid' | 'paid' = 'unpaid', by = 'cod') => {
    n++;
    const orderId = crypto.randomUUID();
    await sql(
      `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
       VALUES (?, ?, 'cust', ?, ?, ?, 10000, 0, 0, 6000, 16000, 0, '{}', '{}', ?, ?, ?)`,
      orderId,
      id,
      `ORD-${n}`,
      status,
      pay,
      now - 1000,
      now - 1000,
      now - 5000
    );
    await sql(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES (?, ?, 'p1', 'Tee', 2, 5000, 10000, 2000)`,
      `item-${n}`,
      orderId
    );
    await sql(
      `INSERT INTO payments (id, order_id, provider, status, amount, transaction_id, paid_at, created_at, updated_at) VALUES (?, ?, ?, ?, 16000, ?, ?, ?, ?)`,
      `pay-${n}`,
      orderId,
      by,
      pay === 'paid' ? 'completed' : 'cod_pending',
      `tx-${n}`,
      pay === 'paid' ? now : null,
      now,
      now
    );
    return { orderId, item: `item-${n}`, payment: `pay-${n}` };
  };
  const rows = () =>
    sql(
      'SELECT order_id, kind, attempts, last_code, due_at FROM books_outbox ORDER BY created_at, kind'
    );
  const alarmAt = () => runInDurableObject(stub(), (_i, s) => s.storage.getAlarm());
  /** Run the store's alarm now; `wait` false = every waiting row is due. */
  const alarm = async (wait = false) => {
    if (!wait) await sql('UPDATE books_outbox SET due_at = 0');
    await runInDurableObject(stub(), (_i, s) => s.storage.setAlarm(Date.now() + MIN));
    await runDurableObjectAlarm(stub());
  };
  const entries = async () =>
    (await sql('SELECT COUNT(*) AS n FROM journal_entries'))[0]!.n as number;
  /** money the books say the shop holds for one order (cash + card clearing) */
  const cash = async (orderId: string) =>
    (
      await sql(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS n FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id
           JOIN accounts a ON a.id = l.account_id WHERE a.code IN ('1000', '1020') AND substr(j.source_id, 1, 36) = ?`,
        orderId
      )
    )[0]!.n as number;
  const paid = async (orderId: string) =>
    (await sql('SELECT payment_status AS p FROM orders WHERE id = ?', orderId))[0]!.p as string;
  return { id, stub, sql, op, order, rows, alarm, alarmAt, entries, cash, paid };
}
type Shop = Awaited<ReturnType<typeof shop>>;

const giveBack = async (
  s: Shop,
  o: { orderId: string; item: string; payment: string },
  how: string
) => {
  const { returnId } = await s.op('returnCreate', {
    orderId: o.orderId,
    customerId: 'cust',
    type: 'return',
    reason: 'wrong size',
    items: [{ orderItemId: o.item, productId: 'p1', productName: 'Tee', quantity: 1 }],
  });
  for (const status of ['approved', 'received'])
    await s.op('returnStatus', { returnId, status, userId: 'u1' });
  const plan = await s.op('returnClaim', { returnId, refundMethod: how });
  // back to the card: what ReturnService does between the claim and the end
  if (plan.isGatewayRefund) {
    const claim = await s.op('refundBegin', {
      paymentId: o.payment,
      amount: plan.partial.gatewayShare,
      refundKey: `return:${returnId}`,
      itemLevel: true,
    });
    await s.op('refundComplete', { claimId: claim.claimId, refundId: `re-${returnId}` });
  }
  await s.op('returnFinish', { returnId, refundMethod: how, userId: 'u1' });
};

/** `amount` of a card order goes back from the admin, outside a return: the provider answers with `refundId`. */
const refundCard = async (s: Shop, payment: string, amount: number, refundId: string) => {
  const claim = await s.op('refundBegin', { paymentId: payment, amount });
  await s.op('refundComplete', { claimId: claim.claimId, refundId });
};
/** What the hourly job reads (a window without orders: the repair itself finds nothing). */
const hourly = (s: Shop) => s.op('journalRepairSales', { paidAfterMs: 0, paidBeforeMs: 1 });

/** Every way money moves: what it leaves waiting, and what the books hold for the order afterwards. */
const PATHS: Array<{
  name: string;
  run: (s: Shop) => Promise<string>;
  kinds: string[];
  cash: number;
}> = [
  {
    name: 'a cash order is marked paid',
    run: async s => {
      const { orderId } = await s.order();
      await s.op('codMarkPaid', { orderIds: [orderId] });
      return orderId;
    },
    kinds: ['sale'],
    cash: 16000,
  },
  {
    name: 'a cash order is delivered, which marks it paid',
    run: async s => {
      const { orderId } = await s.order('shipped');
      await s.op('orderStatus', { orderId, status: 'delivered' });
      return orderId;
    },
    kinds: ['sale'],
    cash: 16000,
  },
  {
    // the generic `mutate` path refuses orders (mutate.test.ts), so such a writer is a statement inside the store
    name: 'a bare statement sets the order paid (a writer that knows nothing of the books)',
    run: async s => {
      const { orderId } = await s.order('confirmed');
      await s.sql(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, orderId);
      return orderId;
    },
    kinds: ['sale'],
    cash: 16000,
  },
  {
    name: 'an order is created already paid',
    run: async s => (await s.order('confirmed', 'paid')).orderId,
    kinds: ['sale'],
    cash: 16000,
  },
  {
    name: '5000 of a paid order goes back in cash',
    run: async s => {
      const o = await s.order();
      await s.op('codMarkPaid', { orderIds: [o.orderId] });
      await giveBack(s, o, 'cash');
      return o.orderId;
    },
    kinds: ['refund', 'sale'],
    cash: 11000,
  },
  {
    name: '5000 of a paid order goes back as store credit: the cash stays',
    run: async s => {
      const o = await s.order();
      await s.op('codMarkPaid', { orderIds: [o.orderId] });
      await giveBack(s, o, 'store_credit');
      return o.orderId;
    },
    kinds: ['refund', 'sale'],
    cash: 16000,
  },
  {
    name: '3000 of a card order goes back to the card',
    run: async s => {
      const o = await s.order('delivered', 'paid', 'paymob');
      await refundCard(s, o.payment, 3000, 're-1');
      return o.orderId;
    },
    kinds: ['refund', 'sale'],
    cash: 13000,
  },
  {
    name: '5000 of a card order goes back to the card inside a return: booked for the return, not again for the card refund',
    run: async s => {
      const o = await s.order('delivered', 'paid', 'paymob');
      await giveBack(s, o, 'original_payment');
      const [p] = await s.sql('SELECT refunded_amount AS n FROM payments WHERE id = ?', o.payment);
      expect(p!.n).toBe(5000);
      return o.orderId;
    },
    kinds: ['refund', 'sale'],
    cash: 11000,
  },
  {
    name: 'a booked paid order is cancelled: the sale is taken back',
    run: async s => {
      const { orderId } = await s.order('confirmed', 'paid');
      await s.alarm();
      await s.op('cancel', { orderId });
      return orderId;
    },
    kinds: ['refund'],
    cash: 0,
  },
];

beforeAll(ensurePlatformIndex);

describe('switched off (every store, by default)', () => {
  it('a new store has no switch row', async () => {
    const s = await shop();
    expect(await s.sql(`SELECT * FROM do_flags WHERE name LIKE 'books%'`)).toEqual([]);
  });

  for (const p of PATHS)
    it(`${p.name}: no waiting row, no earlier alarm, no entry, also after the alarm runs`, async () => {
      const s = await shop();
      const before = await s.alarmAt();
      const orderId = await p.run(s);
      expect(await s.rows()).toEqual([]);
      // the cancel case runs the alarm itself, which re-arms the nightly backup
      if (!p.name.includes('cancelled')) expect(await s.alarmAt()).toBe(before);
      await s.alarm();
      expect(await s.rows()).toEqual([]);
      expect(await s.entries()).toBe(0);
      expect(await s.cash(orderId)).toBe(0);
    });

  it('turned on and off again: what waited is dropped, nothing new is written, the queued job still books', async () => {
    const s = await shop({ on: true });
    const first = await PATHS[0]!.run(s);
    expect(await s.rows()).toHaveLength(1);
    expect(await s.op('booksSelfCorrect', { on: false })).toEqual({ on: false });
    expect(await s.rows()).toEqual([]);
    await PATHS[0]!.run(s);
    expect(await s.rows()).toEqual([]);
    await s.alarm();
    expect(await s.entries()).toBe(0);
    await s.op('journalSale', { orderId: first });
    expect(await s.cash(first)).toBe(16000);
  });

  it('a store whose books are off cannot be switched on', async () => {
    const s = await shop({ accounting: false });
    await expect(s.op('booksSelfCorrect', { on: true })).rejects.toThrow('ACCOUNTING_OFF');
    await PATHS[0]!.run(s);
    expect(await s.rows()).toEqual([]);
  });
});

describe('switched on', () => {
  for (const p of PATHS)
    it(`${p.name}: a row beside the money, the entry after the alarm, once`, async () => {
      const s = await shop({ on: true });
      const orderId = await p.run(s);
      const rows = await s.rows();
      expect([...new Set(rows.map(r => r.kind))].sort()).toEqual(p.kinds);
      expect(rows.every(r => r.order_id === orderId)).toBe(true);
      await s.alarm();
      expect(await s.rows()).toEqual([]);
      expect(await s.cash(orderId)).toBe(p.cash);
      const count = await s.entries();
      // the queued jobs arrive later, and another alarm runs: nothing is booked twice
      await s.op('journalSale', { orderId });
      await s.alarm();
      expect(await s.entries()).toBe(count);
      expect(await s.cash(orderId)).toBe(p.cash);
      expect((await s.sql('SELECT SUM(debit) - SUM(credit) AS n FROM journal_lines'))[0]!.n).toBe(
        0
      );
    });

  it('the queued job was first: the alarm finds the entry and adds nothing', async () => {
    const s = await shop({ on: true });
    const orderId = await PATHS[0]!.run(s);
    await s.op('journalSale', { orderId });
    const count = await s.entries();
    await s.alarm();
    expect(await s.entries()).toBe(count);
    expect(await s.rows()).toEqual([]);
  });

  it('the alarm is brought forward to the row, and an alarm that is too early posts nothing', async () => {
    const s = await shop({ on: true });
    await PATHS[0]!.run(s);
    expect(await s.alarmAt()).toBeLessThanOrEqual(Date.now() + MIN);
    await s.alarm(true);
    expect(await s.entries()).toBe(0);
    expect((await s.rows()).map(r => r.attempts)).toEqual([0]);
    expect(await s.alarmAt()).toBeLessThanOrEqual(Date.now() + MIN);
  });

  it('nothing waits: the alarm goes back to the nightly backup', async () => {
    const s = await shop({ on: true });
    await PATHS[0]!.run(s);
    await s.alarm();
    expect(await s.alarmAt()).toBeGreaterThan(Date.now() + 60 * MIN);
  });

  it('the store is killed right after the payment: the row and the alarm were saved with it', async () => {
    const s = await shop({ on: true });
    const orderId = await PATHS[0]!.run(s);
    await abortAllDurableObjects();
    expect(await s.rows()).toHaveLength(1);
    expect(await s.alarmAt()).not.toBeNull();
    await s.alarm();
    expect(await s.cash(orderId)).toBe(16000);
  });

  it('a sale from before the switch: its refund does not book the old sale (step 2)', async () => {
    const s = await shop();
    const o = await s.order('delivered', 'paid');
    await s.op('booksSelfCorrect', { on: true });
    await giveBack(s, o, 'cash');
    expect((await s.rows()).length).toBeGreaterThan(0);
    await s.alarm();
    expect(await s.rows()).toEqual([]);
    expect(await s.entries()).toBe(0);
  });

  it('a refund booked under the old key (no `refund:`) is not booked again by the next refund, nor by its late job', async () => {
    const s = await shop();
    const o = await s.order('delivered', 'paid', 'paymob');
    await s.op('journalSale', { orderId: o.orderId });
    await refundCard(s, o.payment, 3000, 're-old');
    // how the replay of 2026-11-23 to 2026-12-08 booked it
    await s.op('journalAmountOnlyRefund', {
      orderId: o.orderId,
      refundKey: 're-old',
      amount: 3000,
    });
    expect(await s.sql(runbook.oldKeys)).toEqual([{ store_id: s.id, old_key_entries: 1 }]);
    expect(await s.sql(runbook.notInBooks)).toEqual([]);
    await s.op('booksSelfCorrect', { on: true });
    await refundCard(s, o.payment, 2000, 're-new');
    await s.alarm();
    const refunds = () =>
      s
        .sql(
          `SELECT source_id AS k FROM journal_entries WHERE instr(source_id, ':partial:') > 0 ORDER BY source_id`
        )
        .then(r => r.map(x => x.k));
    const want = [`${o.orderId}:partial:re-old`, `${o.orderId}:partial:refund:re-new`];
    expect(await refunds()).toEqual(want);
    expect(await s.cash(o.orderId)).toBe(11000);
    await s.op('journalAmountOnlyRefund', {
      orderId: o.orderId,
      refundKey: 'refund:re-old',
      amount: 3000,
    });
    expect(await refunds()).toEqual(want);
    expect(await s.cash(o.orderId)).toBe(11000);
  });

  it('the read-only check before the switch: it lists a refund the books do not show, with a manual entry of that amount', async () => {
    const s = await shop();
    const o = await s.order('delivered', 'paid', 'paymob');
    await s.op('journalSale', { orderId: o.orderId });
    await refundCard(s, o.payment, 3000, 're-1');
    const row = { store_id: s.id, order_number: 'ORD-1', refund_key: 're-1', amount: 3000 };
    expect(await s.sql(runbook.notInBooks)).toEqual([
      { ...row, refunded_at: expect.any(Number), manual_same_amount: 0 },
    ]);
    expect(await s.sql(runbook.oldKeys)).toEqual([]);
    const later = Date.now() + 1000;
    await s.sql(
      `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, status, created_at) VALUES ('m1', ?, 'JE-M', ?, 'manual', 'posted', ?)`,
      s.id,
      later,
      later
    );
    await s.sql(
      `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit) VALUES ('l1', 'm1', 'a4090', 3000, 0), ('l2', 'm1', 'a1000', 0, 3000)`
    );
    expect(await s.sql(runbook.notInBooks)).toEqual([
      { ...row, refunded_at: expect.any(Number), manual_same_amount: 1 },
    ]);
  });

  it('the plan loses the books, a sale inside the repair window: the store does not post it, the hourly repair does, once', async () => {
    const s = await shop({ on: true });
    const repair = () =>
      s.op('journalRepairSales', { paidAfterMs: now - MIN, paidBeforeMs: Date.now() + MIN });
    await s.op('booksPlan', { allowed: false });
    const first = await PATHS.find(p =>
      p.name.startsWith('5000 of a paid order goes back in cash')
    )!.run(s);
    await s.alarm();
    expect(await s.rows()).toEqual([]);
    expect(await s.entries()).toBe(0);
    // the repair does not ask the plan: the sale and the refund made before it was booked
    expect((await repair()).repaired).toMatchObject([{ orderId: first }]);
    expect(await s.cash(first)).toBe(11000);
    const booked = await s.entries();
    expect((await repair()).repaired).toEqual([]);
    expect(await s.entries()).toBe(booked);

    // a refund after its sale was booked is not posted while the plan is off; the daily count names it
    const o = await s.order();
    await s.op('codMarkPaid', { orderIds: [o.orderId] });
    await repair();
    await giveBack(s, o, 'cash');
    await s.alarm();
    await repair();
    expect(await s.cash(o.orderId)).toBe(16000);
    await s.sql(
      'UPDATE returns SET updated_at = updated_at - 7200000 WHERE order_id = ?',
      o.orderId
    );
    expect((await s.op('booksRefundNotBooked', {})).returns).toBe(1);
    // the plan has the books again: the order's next refund books both
    await s.op('booksPlan', { allowed: true });
    await giveBack(s, o, 'cash');
    await s.alarm();
    expect(await s.cash(o.orderId)).toBe(6000);
  });

  it("the store's own posting stops while the plan has no books and goes on when it has them again", async () => {
    const s = await shop({ on: true });
    expect((await hourly(s)).booksPlanOff).toBe(false);
    await s.op('booksPlan', { allowed: false });
    expect((await hourly(s)).booksPlanOff).toBe(true);
    const without = await PATHS[0]!.run(s);
    await s.alarm();
    expect(await s.rows()).toEqual([]);
    expect(await s.entries()).toBe(0);
    await s.op('booksPlan', { allowed: true });
    const withBooks = await PATHS[0]!.run(s);
    await s.alarm();
    expect(await s.cash(withBooks)).toBe(16000);
    expect(await s.cash(without)).toBe(0);
  });

  it('an unpaid order is cancelled: no money moved, so no row', async () => {
    const s = await shop({ on: true });
    const { orderId } = await s.order('confirmed');
    await s.op('cancel', { orderId });
    expect(await s.rows()).toEqual([]);
  });

  it('two stores: money in one writes nothing in the other', async () => {
    const a = await shop({ on: true });
    const b = await shop({ on: true });
    await PATHS[0]!.run(a);
    await a.alarm();
    expect(await b.rows()).toEqual([]);
    expect(await b.entries()).toBe(0);
  });
});

describe('a books fault never stops the money', () => {
  it('the row cannot be written: the payment is recorded all the same', async () => {
    const s = await shop({ on: true });
    const { orderId } = await s.order();
    // due in an hour: a row that is due now is settled by the store's own alarm before it can be read here
    await s.sql(
      `INSERT INTO books_outbox (id, kind, order_id, created_at, due_at) VALUES ('x', 'refund', ?, 1, ?)`,
      orderId,
      Date.now() + 60 * MIN
    );
    await s.sql('CREATE UNIQUE INDEX test_refuses_the_row ON books_outbox (order_id)');
    await s.op('codMarkPaid', { orderIds: [orderId] });
    expect(await s.paid(orderId)).toBe('paid');
    expect((await s.rows()).map(r => r.kind)).toEqual(['refund']);
  });

  it('the entry cannot be posted: paid stays paid, the row waits longer each time, others go on, one alert a day, then it books once', async () => {
    const s = await shop({ on: true });
    const orderId = await PATHS[0]!.run(s);
    await s.sql(`UPDATE accounts SET code = 'gone' WHERE code = '4000'`);
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      await s.alarm();
      const [r] = await s.rows();
      expect(r).toMatchObject({ order_id: orderId, attempts: i + 1 });
      expect(r!.last_code).toBeTruthy();
      waits.push(r!.due_at - Date.now());
    }
    expect(waits[0]!).toBeLessThan(waits[1]!);
    expect(waits[1]!).toBeLessThan(waits[2]!);
    expect(await s.paid(orderId)).toBe('paid');
    expect(await s.entries()).toBe(0);
    // the hourly job names it until its alert was delivered, then not for a day
    const stuck = [{ orderId, attempts: 3, code: expect.any(String) }];
    expect((await hourly(s)).booksStuck).toEqual(stuck);
    expect((await hourly(s)).booksStuck).toEqual(stuck);
    await s.op('booksAlertsSent', { stuckOrderIds: [orderId], trimmedIds: [] });
    expect((await hourly(s)).booksStuck).toBeUndefined();
    await s.sql('UPDATE books_outbox SET alerted_at = alerted_at - 25 * 3600000');
    expect((await hourly(s)).booksStuck).toEqual(stuck);
    await s.sql(`UPDATE accounts SET code = '4000' WHERE code = 'gone'`);
    await s.alarm();
    expect(await s.rows()).toEqual([]);
    expect(await s.cash(orderId)).toBe(16000);
  });

  it('an unexpected error reaches the log with its text, not only the code UNKNOWN', async () => {
    const s = await shop({ on: true });
    const orderId = await PATHS[0]!.run(s);
    await s.sql('ALTER TABLE journal_entries RENAME TO journal_entries_gone');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await s.alarm();
      expect(log.mock.calls.flat().map(String).join(' ')).toContain('journal_entries');
    } finally {
      log.mockRestore();
    }
    expect((await s.rows())[0]).toMatchObject({ order_id: orderId, last_code: 'UNKNOWN' });
  });

  it('one order that cannot be booked does not hold the next one', async () => {
    const s = await shop({ on: true });
    // a sale with a wallet part needs account 2150; the other order does not
    const bad = await s.order();
    await s.sql('UPDATE orders SET wallet_amount = 1000 WHERE id = ?', bad.orderId);
    await s.sql(`UPDATE accounts SET code = 'gone' WHERE code = '2150'`);
    await s.op('codMarkPaid', { orderIds: [bad.orderId] });
    const good = await PATHS[0]!.run(s);
    await s.alarm();
    expect((await s.rows()).map(r => r.order_id)).toEqual([bad.orderId]);
    expect(await s.cash(good)).toBe(16000);
  });

  it('the books are switched off while a row waits: it is dropped, never booked', async () => {
    const s = await shop({ on: true });
    await PATHS[0]!.run(s);
    await s.sql('UPDATE store_config SET accounting_enabled = 0');
    await s.alarm();
    expect(await s.rows()).toEqual([]);
    expect(await s.entries()).toBe(0);
  });
});

describe('what the alarm trims is still told to a person', () => {
  it('a refund above what the sale still holds: posted trimmed, and the hourly job is told until its alert was delivered', async () => {
    const s = await shop({ on: true });
    const o = await s.order('delivered', 'paid', 'paymob');
    await s.op('journalSale', { orderId: o.orderId });
    // an earlier refund entry already took 14000 of the 16000 booked
    await s.op('journalAmountOnlyRefund', {
      orderId: o.orderId,
      refundKey: 'refund:earlier',
      amount: 14000,
    });
    await refundCard(s, o.payment, 3000, 're-2');
    await s.alarm();
    expect(await s.cash(o.orderId)).toBe(0);
    const told = [
      {
        id: expect.any(String),
        kind: expect.any(String),
        orderId: o.orderId,
        body: expect.any(String),
      },
    ];
    const first = (await hourly(s)).booksTrimmed;
    expect(first).toMatchObject(told);
    expect((await hourly(s)).booksTrimmed).toEqual(first);
    await s.op('booksAlertsSent', { stuckOrderIds: [], trimmedIds: [first[0].id] });
    expect((await hourly(s)).booksTrimmed).toBeUndefined();
    expect(await s.rows()).toEqual([]);
  });
});

describe('a live store gets the table and the triggers by migration', () => {
  it('a store that ran everything up to 0015: 0017 and 0018 run, and a sale and a cancel work with the switch off', async () => {
    const s = await shop();
    await s.order('confirmed', 'paid');
    await runInDurableObject(s.stub(), (_i, st) => {
      const sql = st.storage.sql;
      for (const t of sql
        .exec(
          `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'books_outbox_%'`
        )
        .toArray())
        sql.exec(`DROP TRIGGER "${String(t.name)}"`);
      sql.exec('DROP TABLE books_outbox');
      sql.exec(
        `DELETE FROM _migrations WHERE id IN ('cf-0017_books_outbox', 'cf-0018_books_outbox_triggers')`
      );
      expect(runMigrations(st.storage)).toEqual([
        'cf-0017_books_outbox',
        'cf-0018_books_outbox_triggers',
      ]);
      expect(runMigrations(st.storage)).toEqual([]);
    });
    await PATHS[0]!.run(s);
    const { orderId } = await s.order('confirmed', 'paid');
    await s.op('cancel', { orderId });
    expect(await s.rows()).toEqual([]);
    // the same store, switched on
    await s.op('booksSelfCorrect', { on: true });
    await PATHS[0]!.run(s);
    expect(await s.rows()).toHaveLength(1);
  });

  it('the undo of the runbook: a trigger that cannot run refuses the money write, the undo frees it and the triggers stay gone', async () => {
    const s = await shop({ on: true });
    const { orderId } = await s.order('confirmed');
    const triggers = `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'books_outbox_%'`;
    expect(await s.sql(triggers)).toHaveLength(5);
    const refused = await runInDurableObject(s.stub(), (_i, st) => {
      st.storage.sql.exec('DROP TABLE books_outbox');
      try {
        st.storage.sql.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, orderId);
        return '';
      } catch (err) {
        return String(err);
      }
    });
    expect(refused).toContain('books_outbox');
    await s.sql(runbook.undo);
    await s.sql(runbook.undo); // idempotent
    expect(await s.sql(triggers)).toEqual([]);
    await s.sql(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, orderId);
    expect(await s.paid(orderId)).toBe('paid');
    // 0018 stays recorded: a restart does not bring them back
    await runInDurableObject(s.stub(), (_i, st) => expect(runMigrations(st.storage)).toEqual([]));
    expect(await s.sql(triggers)).toEqual([]);
  });

  it('the undo on a healthy store that is switched on: money and the queued job go on, no row is written', async () => {
    const s = await shop({ on: true });
    await s.sql(runbook.undo);
    const orderId = await PATHS[0]!.run(s);
    expect(await s.paid(orderId)).toBe('paid');
    expect(await s.rows()).toEqual([]);
    await s.op('journalSale', { orderId });
    expect(await s.cash(orderId)).toBe(16000);
  });

  it('the triggers name the backorder marker the code writes', () => {
    const sql = STORE_MIGRATIONS.find(m => m.id === 'cf-0018_books_outbox_triggers')!.sql;
    expect(sql).toContain(`'${BACKORDER_CANCEL_MARKER}'`);
  });
});

describe('restore', () => {
  it('a backup with paid orders and one waiting row comes back exactly: restored orders leave no new rows', async () => {
    const s = await shop({ on: true });
    await PATHS[0]!.run(s);
    await s.alarm();
    const waiting = await PATHS[0]!.run(s);
    const day = (await s.stub().backupNow(s.id)).takenAt.slice(0, 10);
    const copy = e.STORE_DO.get(e.STORE_DO.idFromName(`restore-${s.id}`));
    const r = (await copy.restoreFrom(s.id, day)) as {
      ok: boolean;
      data: Record<string, { ok: boolean }>;
    };
    expect(r.ok).toBe(true);
    expect(Object.entries(r.data).filter(([, t]) => !t.ok)).toEqual([]);
    const read = (q: string) =>
      runInDurableObject(copy, (_i, st) => st.storage.sql.exec(q).toArray() as Row[]);
    expect((await read('SELECT order_id FROM books_outbox')).map(x => x.order_id)).toEqual([
      waiting,
    ]);
    expect(await read(`SELECT name FROM do_flags WHERE name LIKE 'books%'`)).toEqual([
      { name: 'books_self_correct' },
    ]);
  });
});
