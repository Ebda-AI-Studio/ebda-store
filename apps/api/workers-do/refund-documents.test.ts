// @runtime: workers
// Refund documents and books = the money or credit that really went back (real StoreDO on workerd, real uuid order ids).
// One order: 5000 + 7000 + shipping 6000 = 18000, VAT included. Every case drives the operations the API calls, in the order
// the API calls them, then delivers the queued events (twice, or late) and checks the receipts and the ledger.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, doSyncSql, encodeRpc } from '@ebda-src/repo';
import { issueSaleDocument } from '../../../packages/repo/src/do/fiscal';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const SALE = 18000;
const VAT = 2520;
const now = Date.now();

interface Opts {
  provider?: 'cod' | 'paymob';
  /** part of the order paid from the customer wallet */
  wallet?: number;
  shipping?: number;
  discount?: number;
  /** leave the sale journal unposted (the post-payment job was lost) */
  noSale?: boolean;
  skipAccounts?: string[];
}

async function seed(o: Opts = {}) {
  const store = `rd-${crypto.randomUUID()}`;
  const oid = crypto.randomUUID();
  const i1 = crypto.randomUUID();
  const i2 = crypto.randomUUID();
  const provider = o.provider ?? 'cod';
  const wallet = o.wallet ?? 0;
  const shipping = o.shipping ?? 6000;
  const discount = o.discount ?? 0;
  const total = 12000 - discount + shipping;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const raw = async (name: string, args: object, key?: string) =>
    (await stub.moneyOp(store, name, encodeRpc(args), key)) as Answer;
  const op = async (name: string, args: object, key?: string): Promise<any> => {
    const a = await raw(name, args, key);
    if (!a.ok) throw new Error(`refused ${a.code}`);
    return decodeRpc<any>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(
      stub,
      (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Array<Record<string, any>>
    );
  await raw('cancel', { orderId: 'nope' }); // binds the store (a refusal, nothing written)
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
    store
  );
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o1')`,
    store
  );
  for (const [id, price] of [
    ['p1', 5000],
    ['p2', 7000],
  ] as const)
    await q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES (?, ?, ?, ?, ?, 5, 'active', 1000)`,
      id,
      store,
      id,
      id,
      price
    );
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm', ?, 'A', 'B', 'cust')`,
    store
  );
  await q(
    `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, tax_rate_bps, tax_included_in_price, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
     VALUES (?, ?, 'cust', 'ORD-1', 'delivered', 'paid', 12000, ?, ?, 1400, 1, ?, ?, ?, '{}', '{}', ?, ?, ?)`,
    oid,
    store,
    discount,
    VAT,
    shipping,
    total,
    wallet,
    now - 1000,
    now - 1000,
    now - 5000
  );
  await q(
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price)
     VALUES (?1, ?3, 'p1', 'p1', 1, 5000, 5000, 1000), (?2, ?3, 'p2', 'p2', 1, 7000, 7000, 1000)`,
    i1,
    i2,
    oid
  );
  await q(
    `INSERT INTO payments (id, order_id, provider, status, amount, transaction_id, paid_at, created_at, updated_at) VALUES ('pay1', ?, ?, 'completed', ?, 'tx1', ?, ?, ?)`,
    oid,
    provider,
    total - wallet,
    now - 3_600_000,
    now,
    now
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
    if (!o.skipAccounts?.includes(c))
      await q(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, ?, 1)`,
        `a${c}`,
        store,
        c,
        c,
        t
      );
  if (wallet > 0) {
    await op('walletEntry', {
      customerId: 'cust',
      amount: wallet,
      type: 'admin_adjust',
      idempotencyKey: 'gift',
    });
    await op('walletEntry', {
      customerId: 'cust',
      amount: -wallet,
      type: 'order_payment',
      idempotencyKey: `order-payment:${oid}`,
      orderId: oid,
    });
    // the gift is booked on its own accounts; only this order's entries are measured below
  }
  await runInDurableObject(stub, (_i, s) => {
    const db = doSyncSql(s.storage);
    db.transactionSync(() => issueSaleDocument(db, { storeId: store, orderId: oid, now }));
  });
  if (!o.noSale) await op('journalSale', { orderId: oid });

  const docs = () =>
    q(
      `SELECT total_amount AS total, vat_amount AS vat, refund_ref AS ref FROM fiscal_documents
        WHERE doc_type IN ('credit_note', 'refund_receipt') ORDER BY serial`
    );
  const credited = async () => (await docs()).reduce((n, d) => n + d.total, 0);
  /** credit minus debit of an account over this order's own entries */
  const net = async (code: string) =>
    (
      await q(
        `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id
           JOIN accounts a ON a.id = l.account_id WHERE j.source = 'order' AND a.code = ?`,
        code
      )
    )[0].n as number;
  // a refund leaves the account of its refund method (cash 1020, bank 1030, the sale's card clearing 1000): money still held = the sum
  const cash = async () => 0 - (await net('1000')) - (await net('1020')) - (await net('1030'));
  const refunded = async () =>
    (await op('analyticsRefundQuote', { orderId: oid })).refunded as number;
  const balanced = async () =>
    expect((await q('SELECT SUM(debit) - SUM(credit) AS n FROM journal_lines'))[0].n).toBe(0);

  const lineOf = { a: i1, b: i2 } as const;
  const items = (which: Array<'a' | 'b'>) =>
    which.map(w => ({ orderItemId: lineOf[w], quantity: 1 }));
  /** what ReturnService.completeOnDo does up to and including returnFinish; the events are delivered by the caller */
  const finishReturn = async (which: Array<'a' | 'b'>, method: string, walletFeature = false) => {
    const { returnId } = await op('returnCreate', {
      orderId: oid,
      customerId: 'cust',
      type: 'return',
      reason: 'x',
      items: items(which).map((i, n) => ({
        ...i,
        productId: which[n] === 'a' ? 'p1' : 'p2',
        productName: which[n],
      })),
    });
    for (const status of ['approved', 'received'])
      await op('returnStatus', { returnId, status, userId: 'u1' });
    /** the figure the server gives the refund dialog for a refund outside the card (no delivery choice), read before paying */
    const { outside } = await op('analyticsReturnFigures', { returnId });
    const args = { returnId, refundMethod: method, walletFeature };
    await op('returnClaim', args);
    const done = await op('returnFinish', { ...args, userId: 'u1' });
    return {
      returnId: returnId as string,
      amount: done.refundAmount as number,
      dialog: (outside.outside + outside.wallet) as number,
      which,
    };
  };
  type Ret = Awaited<ReturnType<typeof finishReturn>>;
  const wholeEvent = async () => {
    await op('fiscalRefund', { orderId: oid, refundRef: `order:${oid}:full`, amount: 'refunded' });
    await op('journalRefund', { orderId: oid });
  };
  const returnEvent = async (r: Ret) => {
    if (r.which.length === 2) return wholeEvent();
    await op('fiscalRefund', { orderId: oid, refundRef: r.returnId, amount: r.amount });
    await op('journalPartialReturn', {
      orderId: oid,
      refundKey: r.returnId,
      items: items(r.which),
    });
  };
  const amountEvent = async (refundId: string, amount: number) => {
    await op('fiscalRefund', { orderId: oid, refundRef: `refund:${refundId}`, amount });
    await op('journalAmountOnlyRefund', { orderId: oid, refundKey: `refund:${refundId}`, amount });
  };
  return {
    store,
    oid,
    raw,
    op,
    q,
    docs,
    credited,
    net,
    cash,
    refunded,
    balanced,
    finishReturn,
    wholeEvent,
    returnEvent,
    amountEvent,
    total,
    wallet,
  };
}

describe('a full return: the receipt is written with the refund itself', () => {
  for (const c of [
    { name: 'cash', method: 'cash', feature: false, amount: 12000, code: null },
    {
      name: 'store credit, wallet off',
      method: 'store_credit',
      feature: false,
      amount: 12000,
      code: '2160',
    },
    {
      name: 'store credit, wallet on',
      method: 'store_credit',
      feature: true,
      amount: 18000,
      code: '2150',
    },
  ])
    it(`${c.name}: one receipt of ${c.amount} before any queued job runs; events twice add nothing; books follow`, async () => {
      const f = await seed();
      const r = await f.finishReturn(['a', 'b'], c.method, c.feature);
      expect(r.amount).toBe(c.amount);
      // the queued event is never delivered: the receipt must already be there
      const first = await f.docs();
      expect(first.map(d => d.total)).toEqual([c.amount]);
      expect(first[0].vat).toBe(Math.round((c.amount * VAT) / SALE));
      expect(await f.refunded()).toBe(c.amount);
      await f.returnEvent(r);
      await f.returnEvent(r);
      expect(await f.docs()).toEqual(first);
      expect(await f.net('2150')).toBe(c.code === '2150' ? c.amount : 0);
      expect(await f.net('2160')).toBe(c.code === '2160' ? c.amount : 0);
      expect(await f.cash()).toBe(SALE - (c.code ? 0 : c.amount));
      expect((await f.net('4000')) + (await f.net('2100')) + (await f.net('4010'))).toBe(
        SALE - c.amount
      );
      expect(await f.net('5000')).toBe(0);
      await f.balanced();
    });

  it('no shipping: full return as store credit (wallet off and on) is all liability, the cash stays', async () => {
    for (const feature of [false, true]) {
      const f = await seed({ shipping: 0 });
      const r = await f.finishReturn(['a', 'b'], 'store_credit', feature);
      await f.returnEvent(r);
      await f.returnEvent(r);
      expect(await f.credited()).toBe(12000);
      expect(await f.net(feature ? '2150' : '2160')).toBe(12000);
      expect(await f.cash()).toBe(12000);
      await f.balanced();
    }
  });

  it('a chart without the credit accounts still books the refund', async () => {
    for (const feature of [false, true]) {
      const f = await seed({ skipAccounts: ['2150', '2160'] });
      const r = await f.finishReturn(['a', 'b'], 'store_credit', feature);
      await f.returnEvent(r);
      expect(await f.net(feature ? '2150' : '2160')).toBe(r.amount);
      await f.balanced();
    }
  });

  it('paid partly from the wallet: the give-back is on the receipt and on 2150', async () => {
    // The goods cost 12000, so 12000 goes back: 3000 to the wallet and 9000 outside it. This test used to expect 12000 + 3000,
    // which paid the customer's own wallet money back twice. Credit in the wallet also gives the shipping back (18000).
    for (const [method, feature, back] of [
      ['cash', false, 9000 + 3000],
      ['store_credit', false, 9000 + 3000],
      ['store_credit', true, 18000],
    ] as const) {
      const f = await seed({ wallet: 3000 });
      const r = await f.finishReturn(['a', 'b'], method, feature);
      expect(await f.credited()).toBe(back);
      await f.returnEvent(r);
      await f.returnEvent(r);
      expect(await f.credited()).toBe(back);
      expect(await f.refunded()).toBe(back);
      expect(await f.net('2150')).toBe(feature ? 15000 : 0); // -3000 spent, +3000 given back, +15000 new credit
      expect(await f.net('2160')).toBe(method === 'store_credit' && !feature ? 9000 : 0);
      expect(await f.cash()).toBe(method === 'cash' ? 6000 : 15000);
      // the item revenue comes off; the kept shipping keeps its VAT on 2100, as on the receipt (it used to lose all VAT)
      const vatKept = VAT - (await f.docs())[0].vat;
      expect(vatKept).toBe(back === SALE ? 0 : 840);
      expect(await f.net('4000')).toBe(0);
      expect(await f.net('2100')).toBe(vatKept);
      expect(await f.net('4010')).toBe(SALE - back - vatKept);
      await f.balanced();
    }
  });

  it('store credit with the wallet off uses up the refundable balance: it cannot be refunded a second time', async () => {
    const f = await seed({ provider: 'paymob' });
    await f.finishReturn(['a', 'b'], 'store_credit');
    const over = await f.raw('refundBegin', { paymentId: 'pay1', amount: 6001 });
    expect(over).toMatchObject({ ok: false, code: 'REFUND_EXCEEDS_REMAINING' });
    expect((await f.op('refundBegin', { paymentId: 'pay1', amount: 6000 })).amount).toBe(6000);
  });

  it('a discounted order can still be returned in full as store credit with the wallet off', async () => {
    const f = await seed({ shipping: 0, discount: 2000 });
    const r = await f.finishReturn(['a', 'b'], 'store_credit');
    expect(r.amount).toBe(10000);
    expect(await f.credited()).toBe(10000);
  });
});

describe('partial returns, and a full refund after them', () => {
  const methods = [
    ['cash', false, null],
    ['store_credit', false, '2160'],
    ['store_credit', true, '2150'],
  ] as const;
  for (const [method, feature, code] of methods)
    it(`${method}${feature ? ' (wallet)' : ''}: 5000, then 7000, then the order is refunded: each step exact, credit stays a liability`, async () => {
      const f = await seed();
      const a = await f.finishReturn(['a'], method, feature);
      await f.returnEvent(a);
      expect(await f.credited()).toBe(5000);
      const b = await f.finishReturn(['b'], method, feature);
      await f.returnEvent(b);
      await f.returnEvent(a);
      expect((await f.docs()).map(d => d.total)).toEqual([5000, 7000]);
      const liability = code ? 12000 : 0;
      const expectLiability = async () =>
        expect([await f.net('2150'), await f.net('2160')]).toEqual([
          code === '2150' ? liability : 0,
          code === '2160' ? liability : 0,
        ]);
      await expectLiability();
      expect(await f.cash()).toBe(SALE - (code ? 0 : 12000));
      // the kept shipping goes back last, in cash, as a refund of the whole order
      await f.op('refundBook', { orderId: f.oid });
      await f.wholeEvent();
      await f.wholeEvent();
      expect(await f.credited()).toBe(SALE);
      expect((await f.docs()).reduce((n, d) => n + d.vat, 0)).toBe(VAT);
      await expectLiability();
      expect(await f.cash()).toBe(liability); // the cash that became store credit was never paid out
      for (const c of ['4000', '4010', '2100', '4090', '5000']) expect(await f.net(c)).toBe(0);
      await f.balanced();
    });

  it('one line back as wallet credit, then the card refunds the rest', async () => {
    const f = await seed({ provider: 'paymob' });
    const a = await f.finishReturn(['a'], 'store_credit', true);
    await f.returnEvent(a);
    const claim = await f.op('refundBegin', { paymentId: 'pay1', amount: 13000 });
    expect(claim.flipsOrder).toBe(false);
    await f.op('refundComplete', { claimId: claim.claimId, refundId: 're_1' });
    await f.amountEvent('re_1', 13000);
    await f.amountEvent('re_1', 13000);
    expect(await f.credited()).toBe(SALE);
    expect(await f.net('2150')).toBe(5000);
    expect(await f.cash()).toBe(5000);
    await f.balanced();
  });

  it('paid partly from the wallet: a cash return and a card amount come off the cash account, not the wallet', async () => {
    const f = await seed({ provider: 'paymob', wallet: 3000 });
    const a = await f.finishReturn(['a'], 'cash');
    await f.returnEvent(a);
    const claim = await f.op('refundBegin', { paymentId: 'pay1', amount: 1000 });
    await f.op('refundComplete', { claimId: claim.claimId, refundId: 're_2' });
    await f.amountEvent('re_2', 1000);
    expect(await f.credited()).toBe(6000);
    expect(await f.net('2150')).toBe(-3000);
    expect(await f.cash()).toBe(15000 - 6000);
    await f.balanced();
  });

  it('a paid order cancelled after nothing was returned credits the sale once and leaves no liability', async () => {
    const f = await seed({ wallet: 3000 });
    await f.q(`UPDATE orders SET status = 'processing', delivered_at = NULL`);
    await f.op('cancel', { orderId: f.oid });
    await f.wholeEvent();
    await f.wholeEvent();
    expect((await f.docs()).map(d => [d.total, d.vat])).toEqual([[SALE, VAT]]);
    for (const c of ['1020', '2150', '2160', '4000', '4010']) expect(await f.net(c)).toBe(0);
    await f.balanced();
  });
});

describe('the hourly repair of a lost sale entry', () => {
  const repair = (f: Awaited<ReturnType<typeof seed>>) =>
    f.op('journalRepairSales', { paidAfterMs: now - 7_200_000, paidBeforeMs: now + 1 });
  /** the courier statement arrived before the sale was booked: its 18000 waits on 2170 */
  const park = async (f: Awaited<ReturnType<typeof seed>>, amount: number) => {
    await f.q(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a2170', ?1, '2170', '2170', 'liability', 1), ('a1030', ?1, '1030', '1030', 'asset', 1)`,
      f.store
    );
    await f.q(
      `INSERT INTO shipments (id, order_id, store_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES ('sh1', ?, ?, 'bosta', 'T1', 'delivered', ?, '{}', '{}')`,
      f.oid,
      f.store,
      amount
    );
    await f.q(
      `INSERT INTO cod_remittances (id, store_id, shipment_id, carrier, tracking_number, line_ref, gross_amount, fee_amount, net_amount, remitted_at, source, created_at) VALUES ('rem1', ?1, 'sh1', 'bosta', 'T1', 'L1', ?2, 0, ?2, 1, 'csv', 1)`,
      f.store,
      amount
    );
    await f.q(
      `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, memo, status, created_at) VALUES ('je-park', ?, 'JE-PARK', 1, 'cod_remittance', 'park', 'park', 'posted', 1)`,
      f.store
    );
    await f.q(
      `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, ref_table, ref_id, created_at)
       VALUES ('jl1', 'je-park', 'a1030', ?1, 0, 'cod_remittances', 'rem1', 1), ('jl2', 'je-park', 'a2170', 0, ?1, 'cod_remittances', 'rem1', 1)`,
      amount
    );
  };
  const acct = async (f: Awaited<ReturnType<typeof seed>>, code: string) =>
    (
      await f.q(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = ?`,
        code
      )
    )[0].n as number;

  for (const which of [['a'], ['a', 'b']] as Array<Array<'a' | 'b'>>)
    it(`books the refund made before the sale (${which.length} line(s)), then applies the courier receipt to what is left`, async () => {
      const f = await seed({ noSale: true });
      const r = await f.finishReturn(which, 'cash');
      await f.returnEvent(r); // delivered too early: no sale to book against
      await park(f, SALE);
      const out = await repair(f);
      expect(out.repaired).toHaveLength(1);
      expect(out.failed).toEqual([]);
      // 1020: +18000 sale, -refund, -(what was still open); the rest of the statement stays visible on 2170
      expect(await acct(f, '1020')).toBe(0);
      expect(await acct(f, '2170')).toBe(0 - r.amount);
      await f.returnEvent(r);
      expect((await repair(f)).repaired).toEqual([]);
      expect(await acct(f, '1020')).toBe(0);
      await f.balanced();
    });

  it('a card amount refunded before the sale is booked once, also when its own job arrives afterwards', async () => {
    const f = await seed({ noSale: true, provider: 'paymob' });
    const claim = await f.op('refundBegin', { paymentId: 'pay1', amount: 3000 });
    await f.op('refundComplete', { claimId: claim.claimId, refundId: 're_5' });
    await repair(f);
    expect(await f.cash()).toBe(15000);
    await f.amountEvent('re_5', 3000);
    expect(await f.cash()).toBe(15000);
    await f.balanced();
  });

  it('a refund that cannot be booked keeps the order a candidate: nothing half-booked, retried next time', async () => {
    const f = await seed({ noSale: true, skipAccounts: ['4090'], provider: 'paymob' });
    const claim = await f.op('refundBegin', { paymentId: 'pay1', amount: 3000 });
    await f.op('refundComplete', { claimId: claim.claimId, refundId: 're_6' });
    const out = await repair(f);
    expect(out.repaired).toEqual([]);
    expect(out.failed).toHaveLength(1);
    expect(await f.q('SELECT id FROM journal_entries')).toEqual([]);
    await f.q(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a4090', ?, '4090', '4090', 'revenue', 1)`,
      f.store
    );
    expect((await repair(f)).repaired).toHaveLength(1);
    expect(await f.cash()).toBe(15000);
  });
});

describe('a card refund in flight while every line is returned', () => {
  for (const order of ['amount first', 'return first', 'return between claim and answer'] as const)
    it(`${order}: 3000 + 12000 gives receipts and books of 15000`, async () => {
      const f = await seed({ provider: 'paymob' });
      const claim = await f.op('refundBegin', { paymentId: 'pay1', amount: 3000 });
      const complete = () => f.op('refundComplete', { claimId: claim.claimId, refundId: 're_9' });
      let r: Awaited<ReturnType<typeof f.finishReturn>>;
      if (order === 'return between claim and answer') {
        r = await f.finishReturn(['a', 'b'], 'cash');
        await f.returnEvent(r);
        await complete();
        await f.amountEvent('re_9', 3000);
      } else {
        await complete();
        if (order === 'amount first') await f.amountEvent('re_9', 3000);
        r = await f.finishReturn(['a', 'b'], 'cash');
        await f.returnEvent(r);
        if (order === 'return first') await f.amountEvent('re_9', 3000);
      }
      await f.returnEvent(r);
      await f.amountEvent('re_9', 3000);
      expect(await f.refunded()).toBe(15000);
      expect((await f.docs()).map(d => d.total).sort((x, y) => x - y)).toEqual([3000, 12000]);
      expect(await f.cash()).toBe(3000);
      await f.balanced();
    });

  it('the provider refuses the 3000 after the return: receipts and books stay at 12000', async () => {
    for (const shipping of [6000, 3000]) {
      const f = await seed({ provider: 'paymob', shipping });
      const claim = await f.op('refundBegin', { paymentId: 'pay1', amount: 3000 });
      const r = await f.finishReturn(['a', 'b'], 'cash');
      await f.returnEvent(r);
      await f.op('refundRelease', { claimId: claim.claimId, reason: 'provider_rejected' });
      await f.returnEvent(r);
      expect(await f.refunded()).toBe(12000);
      expect(await f.credited()).toBe(12000);
      expect(await f.cash()).toBe(shipping);
      await f.balanced();
    }
  });
});

describe('every line returned outside the card, on an order paid partly from the wallet', () => {
  // goods 12000 + shipping 6000 = 18000, 3000 of it from the wallet; the shipping is kept, so 12000 goes back in all
  for (const method of ['cash', 'bank_transfer', 'manual', 'store_credit'])
    it(`${method}: 3000 to the wallet and 9000 outside it, not 12000 on top of the wallet`, async () => {
      const f = await seed({ wallet: 3000 });
      const r = await f.finishReturn(['a', 'b'], method);
      const toWallet = (
        await f.q(
          `SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE order_id = ? AND amount > 0`,
          f.oid
        )
      )[0].n as number;
      expect({ toWallet, outside: r.amount, total: toWallet + r.amount }).toEqual({
        toWallet: 3000,
        outside: 9000,
        total: 12000,
      });
    });

  for (const wallet of [15000, 18000])
    it(`the wallet paid ${wallet}, more than the goods: 12000 to the wallet, no cash; the shipping part only with a full refund`, async () => {
      const f = await seed({ wallet });
      const r = await f.finishReturn(['a', 'b'], 'cash');
      const balance = async () =>
        (await f.q(`SELECT balance FROM customer_wallets WHERE customer_id = 'cust'`))[0].balance;
      expect([r.amount, await balance(), await f.credited()]).toEqual([0, 12000, 12000]);
      await f.returnEvent(r);
      await f.returnEvent(r);
      expect(await f.net('2150')).toBe(12000 - wallet);
      expect(await f.cash()).toBe(18000 - wallet);
      await f.balanced();
      // later the merchant refunds the whole order: the wallet gets the rest of what it paid, once
      await f.op('refundBook', { orderId: f.oid });
      await f.op('refundBook', { orderId: f.oid });
      expect(await balance()).toBe(wallet);
      await f.balanced();
    });
});

describe('a return of every line of an order with a coupon', () => {
  // 12000 of goods - 2000 coupon + 6000 shipping = 16000 paid: the goods cost the shopper 10000
  for (const method of ['cash', 'bank_transfer', 'manual', 'store_credit'])
    it(`${method}: records what the goods cost after the coupon, on the return, the receipt and the books`, async () => {
      const f = await seed({ discount: 2000 });
      const r = await f.finishReturn(['a', 'b'], method);
      await f.returnEvent(r);
      await f.returnEvent(r);
      expect(r.amount).toBe(10000);
      expect((await f.docs()).map(d => d.total)).toEqual([10000]);
      expect(await f.refunded()).toBe(10000);
      expect(await f.cash()).toBe(method === 'store_credit' ? 16000 : 6000);
      await f.balanced();
    });

  // Row 3299: "the dialog says 180 while 120 is recorded" (18000 paid = 12000 of goods + 6000 delivery) and "a full cash return
  // books the goods before the coupon". The dialog, the return, the receipt and the cash that left the books are one amount.
  for (const [discount, back] of [
    [0, 12000],
    [2000, 10000],
  ] as const)
    it(`every line back in cash, coupon ${discount}: the figure given to the dialog, the record and the books all say ${back}`, async () => {
      const f = await seed({ discount });
      const r = await f.finishReturn(['a', 'b'], 'cash');
      await f.returnEvent(r);
      expect([r.dialog, r.amount]).toEqual([back, back]);
      expect((await f.docs()).map(d => d.total)).toEqual([back]);
      expect(f.total - (await f.cash())).toBe(back);
      await f.balanced();
    });

  it('cash, no shipping: the order can be returned at all', async () => {
    const f = await seed({ discount: 2000, shipping: 0 });
    expect((await f.finishReturn(['a', 'b'], 'cash')).amount).toBe(10000);
  });

  it('line by line gives the same total as all at once', async () => {
    const f = await seed({ discount: 2000 });
    const a = await f.finishReturn(['a'], 'cash');
    const b = await f.finishReturn(['b'], 'cash');
    expect(a.amount + b.amount).toBe(10000);
  });
});

describe('a refund that comes from the provider', () => {
  // As before this change, a partial refund made in the provider's dashboard is recorded on the payment only. The merchant
  // records it on the order page ("Already refunded - record only"), and THAT writes its one receipt and one entry.
  for (const first of ['dashboard', 'record only'] as const)
    for (const noSale of [false, true])
      it(`5000 refunded in the dashboard and recorded on the order page (${first} first${noSale ? ', sale booked later by the hourly repair' : ''}): one receipt, one entry`, async () => {
        const f = await seed({ provider: 'paymob', noSale });
        const webhook = () =>
          f.op('paymentWebhook', {
            input: {
              provider: 'paymob',
              eventId: 'ev-1',
              providerRef: 'tx1',
              kind: 'refund',
              status: 'completed',
              amount: 5000,
              refund: { refundId: 'dash_1', status: 'completed', amount: 5000 },
              rawPayload: {},
            },
            confirmed: { kind: 'refund', status: 'SUCCESS' },
          });
        if (first === 'dashboard') {
          await webhook();
          expect(await f.docs()).toEqual([]);
        }
        const r = await f.finishReturn(['a'], 'manual');
        await f.returnEvent(r);
        if (first === 'record only') await webhook();
        expect((await f.q('SELECT refunded_amount AS n FROM payments'))[0].n).toBe(5000);
        if (noSale) {
          const window = { paidAfterMs: now - 7_200_000, paidBeforeMs: now + 1 };
          expect((await f.op('journalRepairSales', window)).repaired).toHaveLength(1);
        }
        await webhook();
        await f.returnEvent(r);
        expect((await f.docs()).map(d => [d.ref, d.total])).toEqual([[r.returnId, 5000]]);
        expect(
          await f.q(
            `SELECT source_id AS id FROM journal_entries WHERE source_id LIKE '%:partial:%' AND source_id NOT LIKE '%:cogs'`
          )
        ).toEqual([{ id: `${f.oid}:partial:${r.returnId}` }]);
        expect(await f.cash()).toBe(SALE - 5000);
        await f.balanced();
      });

  for (const confirmed of ['after the answer', 'before the answer'] as const)
    it(`lost sale entry, two refunds of 3000: the one sent from the admin (webhook ${confirmed}) is replayed once, the dashboard one is not`, async () => {
      const f = await seed({ provider: 'paymob', noSale: true });
      const webhook = (refundId: string) =>
        f.op('paymentWebhook', {
          input: {
            provider: 'paymob',
            eventId: `ev-${refundId}`,
            providerRef: 'tx1',
            kind: 'refund',
            status: 'completed',
            amount: 3000,
            refund: { refundId, status: 'completed', amount: 3000 },
            rawPayload: {},
          },
          confirmed: { kind: 'refund', status: 'SUCCESS' },
        });
      const claim = await f.op('refundBegin', { paymentId: 'pay1', amount: 3000 });
      if (confirmed === 'before the answer') await webhook('re_7');
      await f.op('refundComplete', { claimId: claim.claimId, refundId: 're_7' });
      if (confirmed === 'after the answer') await webhook('re_7');
      await webhook('dash_7');
      // both are recorded on the order with the same amount: only where they came from tells them apart
      expect(
        await f.q(
          `SELECT json_extract(metadata, '$.refundKey') AS k, json_extract(metadata, '$.amount') AS n FROM order_events
            WHERE to_status = 'partial_refund_recorded' ORDER BY k`
        )
      ).toEqual([
        { k: 'dash_7', n: 3000 },
        { k: 're_7', n: 3000 },
      ]);
      const repair = () =>
        f.op('journalRepairSales', { paidAfterMs: now - 7_200_000, paidBeforeMs: now + 1 });
      expect((await repair()).repaired).toHaveLength(1);
      await repair();
      const onlyTheAdminRefund = async () => {
        expect(
          await f.q(
            `SELECT source_id AS id FROM journal_entries WHERE source_id LIKE '%:partial:%'`
          )
        ).toEqual([{ id: `${f.oid}:partial:refund:re_7` }]);
        expect(await f.cash()).toBe(SALE - 3000);
      };
      await onlyTheAdminRefund(); // booked by the repair itself, before its own job is delivered
      await f.amountEvent('re_7', 3000);
      await onlyTheAdminRefund();
      await f.balanced();
    });

  for (const booked of [0, 2000])
    it(`every line returned to the card (${booked} already booked by hand): the return and its receipt state what the card got`, async () => {
      const f = await seed({ provider: 'paymob' });
      if (booked) {
        await f.op('refundBook', { orderId: f.oid, amount: booked, refundKey: 'hand_1' });
        await f.amountEvent('hand_1', booked);
      }
      const { returnId } = await f.op('returnCreate', {
        orderId: f.oid,
        customerId: 'cust',
        type: 'return',
        reason: 'x',
        items: (await f.q('SELECT id, product_id AS p FROM order_items')).map(i => ({
          orderItemId: i.id,
          productId: i.p,
          productName: i.p,
          quantity: 1,
        })),
      });
      for (const status of ['approved', 'received'])
        await f.op('returnStatus', { returnId, status, userId: 'u1' });
      const args = { returnId, refundMethod: 'original_payment' };
      await f.op('returnClaim', args);
      const claim = await f.op('refundBegin', {
        paymentId: 'pay1',
        refundKey: `return:${returnId}`,
        itemLevel: false,
      });
      expect([claim.amount, claim.flipsOrder]).toEqual([SALE - booked, booked === 0]);
      await f.op('refundComplete', { claimId: claim.claimId, refundId: 're_full' });
      const done = await f.op('returnFinish', {
        ...args,
        userId: 'u1',
        gatewayRanFullEffects: claim.flipsOrder,
      });
      expect(done.refundAmount).toBe(SALE - booked);
      await f.wholeEvent();
      await f.wholeEvent();
      expect((await f.docs()).map(d => d.total)).toEqual(booked ? [booked, SALE - booked] : [SALE]);
      expect(await f.cash()).toBe(0);
      await f.balanced();
    });
});
