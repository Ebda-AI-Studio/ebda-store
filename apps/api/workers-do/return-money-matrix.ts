// What a return gives back, over the whole matrix (real StoreDO on workerd, orders placed by the real checkout operation):
//   discount (none, percentage, fixed, free shipping, promotion, some products only) x VAT inside / on top of the price
//   x payment and way of paying back x all at once / line by line / two steps x shipping kept / refunded afterwards / none.
// The expected figures are computed here from the rules, never read from the code under test:
//   goods' share = the lines at their price less their OWN discount (+ the goods' part of a VAT on top);
//   outside the card the goods' share goes back, the wallet first; every line at once by card, or as credit in the customer
//   wallet, gives back all that was paid. For each case: the figure the screen shows before, the amount and where it goes,
//   the receipts, and the ledger account by account.
import { afterEach, describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, doSyncSql, encodeRpc } from '@ebda-src/repo';
import { issueSaleDocument } from '../../../packages/repo/src/do/fiscal';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string };
type Row = Record<string, any>;
type Figures = Record<'original' | 'outside' | 'storeCredit', { outside: number; wallet: number }>;
/** the answer fields this test reads, over every operation it calls */
interface OpAnswer extends Figures {
  orderId: string;
  returnId: string;
  returns: Record<string, { outside: number; wallet: number; completed: boolean }>;
  figures: Figures;
  isGatewayRefund: boolean;
  isFullReturn: boolean;
  skipProvider: boolean;
  partial: { gatewayShare: number; allLinesNowReturned: boolean } | null;
  claimId: string;
  amount: number;
  refundAmount: number;
}

const PRODUCTS = [
  { id: 'p1', price: 2503, qty: 2 },
  { id: 'p2', price: 7001, qty: 1 },
  { id: 'p3', price: 3337, qty: 1 },
];
const SUBTOTAL = 15344;
const SHIPPING = 6000;

const DISCOUNTS = {
  none: { amount: 0, on: ['p1', 'p2', 'p3'] },
  percentage: { amount: 1534, on: ['p1', 'p2', 'p3'] }, // 10% of 15344
  fixed: { amount: 2000, on: ['p1', 'p2', 'p3'] },
  'free shipping': { amount: 0, on: ['p1', 'p2', 'p3'] },
  promotion: { amount: 2302, on: ['p1', 'p2', 'p3'] }, // 15%
  'some products': { amount: 2000, on: ['p1'] },
} as const;
const PAYMENTS = {
  'cash on delivery, cash back': { provider: 'cod', method: 'cash', wallet: 0, on: false },
  'card, back to the card': { provider: 'paymob', method: 'original', wallet: 0, on: false },
  'instapay, bank transfer': {
    provider: 'instapay',
    method: 'bank_transfer',
    wallet: 0,
    on: false,
  },
  'store credit in the wallet': { provider: 'cod', method: 'store_credit', wallet: 0, on: true },
  'store credit the shop keeps': { provider: 'cod', method: 'store_credit', wallet: 0, on: false },
  'part wallet, cash back': { provider: 'cod', method: 'cash', wallet: 3000, on: false },
  'part wallet, card back': { provider: 'paymob', method: 'original', wallet: 3000, on: false },
  'wallet paid more than the goods': { provider: 'cod', method: 'cash', wallet: 17000, on: false },
} as const;
/** units of p1, p2, p3 per return */
const STEPS: Record<string, number[][]> = {
  'all at once': [[2, 1, 1]],
  'line by line': [
    [2, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  'two steps': [
    [1, 1, 0],
    [1, 0, 1],
  ],
};
const SHIPPINGS = ['kept', 'refunded', 'none'] as const;
/**
 * VAT on top: what each step gives back, worked out by hand (goods after their own discount + their part of the VAT on the goods;
 * the parts of a whole piastre go to the later steps). The goods' VAT: 2148 / 1933 / 1868 / 1826 / 1868, with or without shipping.
 */
const ON_TOP: Record<keyof typeof DISCOUNTS, Record<string, number[]>> = {
  none: { 'line by line': [5706, 7981, 3805], 'two steps': [10834, 6658] },
  percentage: { 'line by line': [5136, 7183, 3424], 'two steps': [9751, 5992] },
  fixed: { 'line by line': [4963, 6940, 3309], 'two steps': [9423, 5789] },
  'free shipping': { 'line by line': [5706, 7981, 3805], 'two steps': [10834, 6658] },
  promotion: { 'line by line': [4850, 6784, 3234], 'two steps': [9210, 5658] },
  // 3006 + 421, 7001 + 980, 3337 + 467; 1503 + 7001 + 1190, 1503 + 3337 + 678
  'some products': { 'line by line': [3427, 7981, 3804], 'two steps': [9694, 5518] },
};

/** the stores of the case that is running, to be put to rest when it ends */
const stores: DurableObjectStub<StoreDO>[] = [];

async function run(
  discount: keyof typeof DISCOUNTS,
  inclusive: boolean,
  payment: keyof typeof PAYMENTS,
  stepName: string,
  shippingCase: (typeof SHIPPINGS)[number]
) {
  const pay = PAYMENTS[payment];
  const d = DISCOUNTS[discount];
  const store = `rm-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  stores.push(stub);
  const op = async (name: string, args: object): Promise<OpAnswer> => {
    const a = (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<OpAnswer>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled, tax_enabled, tax_included_in_price) VALUES (?, 1, 1, ?)`,
    store,
    inclusive ? 1 : 0
  );
  await q(`INSERT INTO tax_rates (id, store_id, name, rate) VALUES ('t', ?, 'VAT', 1400)`, store);
  await q(
    `INSERT INTO store_tax_profiles (id, store_id, status, tax_registration_number, legal_name) VALUES ('tp', ?, 'verified', '123456789', 'Shop')`,
    store
  );
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o1')`,
    store
  );
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm', ?, 'A', 'B', 'cust')`,
    store
  );
  if (shippingCase !== 'none')
    await q(
      `INSERT INTO shipping_zones (id, store_id, name, areas, delivery_fee) VALUES ('z', ?, 'All', '[]', ?)`,
      store,
      SHIPPING
    );
  for (const p of PRODUCTS)
    await q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES (?, ?, ?, ?, ?, 50, 'active', 1000)`,
      p.id,
      store,
      p.id,
      p.id,
      p.price
    );
  for (const [c, t] of Object.entries({
    1000: 'asset',
    1020: 'asset',
    1200: 'asset',
    2100: 'liability',
    2150: 'liability',
    2160: 'liability',
    4000: 'revenue',
    4010: 'revenue',
    4090: 'revenue',
    5000: 'expense',
  }))
    await q(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, ?, 1)`,
      `a${c}`,
      store,
      c,
      c,
      t
    );
  const coupon = {
    percentage: ['percentage', 10, '[]'],
    fixed: ['fixed', 2000, '[]'],
    'free shipping': ['free_shipping', 0, '[]'],
    'some products': ['fixed', 2000, '["p1"]'],
  }[discount as string];
  if (coupon)
    await q(
      `INSERT INTO coupons (id, store_id, code, name, type, value, scope_product_ids, scope_category_ids) VALUES ('c', ?, 'C', 'C', ?, ?, ?, '[]')`,
      store,
      ...coupon
    );
  if (discount === 'promotion')
    await q(
      `INSERT INTO promotions (id, store_id, name, type, value, scope_product_ids, scope_category_ids) VALUES ('pr', ?, 'P', 'percentage', 15, '[]', '[]')`,
      store
    );
  if (pay.wallet > 0)
    await op('walletEntry', {
      customerId: 'cust',
      amount: pay.wallet,
      type: 'admin_adjust',
      idempotencyKey: 'gift',
    });
  const { orderId } = await op('createOrder', {
    lines: PRODUCTS.map(p => ({ productId: p.id, quantity: p.qty })),
    customerId: 'cust',
    couponCode: coupon ? 'C' : undefined,
    walletAmount: pay.wallet || undefined,
    paymentMethod: pay.provider,
    shippingAddress: { name: 'A', phone: '+201001234567', area: 'Cairo', city: 'Cairo' },
  });
  // the coupon is edited after the sale: the return must follow the sale
  await q(`UPDATE coupons SET scope_product_ids = '["p2"]'`);

  // ---- the sale, by the rules
  const shipping = shippingCase === 'none' || discount === 'free shipping' ? 0 : SHIPPING;
  const goodsNet = SUBTOTAL - d.amount;
  const tax = inclusive
    ? Math.round(((goodsNet + shipping) * 1400) / 11400)
    : Math.round(((goodsNet + shipping) * 1400) / 10000);
  const total = goodsNet + shipping + (inclusive ? 0 : tax);
  const wallet = Math.min(pay.wallet, total);
  const order = (await q('SELECT * FROM orders WHERE id = ?', orderId))[0];
  expect([order.discount, order.shipping, order.tax, order.total, order.wallet_amount]).toEqual([
    d.amount,
    shipping,
    tax,
    total,
    wallet,
  ]);
  const ts = Date.now() - 1000;
  await q(
    `UPDATE orders SET status = 'delivered', payment_status = 'paid', delivered_at = ? WHERE id = ?`,
    ts,
    orderId
  );
  await q('DELETE FROM payments WHERE order_id = ?', orderId);
  if (total > wallet)
    await q(
      `INSERT INTO payments (id, order_id, provider, status, amount, transaction_id, paid_at, created_at, updated_at) VALUES ('pay1', ?, ?, 'completed', ?, ?, ?, ?, ?)`,
      orderId,
      pay.provider,
      total - wallet,
      pay.provider === 'paymob' ? 'tx1' : null,
      ts,
      ts,
      ts
    );
  await runInDurableObject(stub, (_i, s) => {
    const db = doSyncSql(s.storage);
    db.transactionSync(() => issueSaleDocument(db, { storeId: store, orderId, now: ts }));
  });
  await op('journalSale', { orderId });
  const items = await q('SELECT id, product_id FROM order_items WHERE order_id = ?', orderId);
  const itemOf = (p: string) => items.find(i => i.product_id === p)!.id as string;

  // ---- what the rules say
  const goodsShare =
    goodsNet + (inclusive ? 0 : Math.round((tax * goodsNet) / (goodsNet + shipping)));
  const atOnce = stepName === 'all at once';
  // every line at once to the card, or into the customer wallet, gives back all that was paid
  const everything = atOnce && (pay.method === 'original' || pay.on);
  const back = everything ? total : goodsShare;
  const toWallet = pay.on
    ? back
    : everything
      ? wallet
      : pay.method === 'original'
        ? Math.floor((goodsShare * wallet) / total)
        : atOnce
          ? Math.min(wallet, goodsShare)
          : 0;

  // ---- the returns
  const walletIn = async () =>
    (
      await q(
        `SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE order_id = ? AND amount > 0`,
        orderId
      )
    )[0].n as number;
  const docs = () =>
    q(
      `SELECT total_amount AS total, vat_amount AS vat FROM fiscal_documents WHERE doc_type IN ('credit_note', 'refund_receipt') ORDER BY serial`
    );
  const net = async (code: string) =>
    (
      await q(
        `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id
           JOIN accounts a ON a.id = l.account_id WHERE j.source = 'order' AND a.code = ?`,
        code
      )
    )[0].n as number;
  const figureKey =
    pay.method === 'original'
      ? 'original'
      : pay.method === 'store_credit'
        ? 'storeCredit'
        : 'outside';
  let outside = 0;
  const perStep: number[] = [];
  for (const step of STEPS[stepName]) {
    const lines = PRODUCTS.flatMap((p, i) =>
      step[i] > 0
        ? [{ orderItemId: itemOf(p.id), productId: p.id, productName: p.id, quantity: step[i] }]
        : []
    );
    // the order page's dialog, before anything exists
    const quote = await op('analyticsRefundQuote', {
      orderId,
      walletFeature: pay.on,
      items: lines.map(l => ({ orderItemId: l.orderItemId, quantity: l.quantity })),
    });
    const { returnId } = await op('returnCreate', {
      orderId,
      customerId: 'cust',
      type: 'return',
      reason: 'x',
      items: lines,
    });
    for (const status of ['approved', 'received'])
      await op('returnStatus', { returnId, status, userId: 'u1' });
    // the Returns screen
    const figures = await op('analyticsReturnFigures', { returnId, walletFeature: pay.on });
    expect(figures).toEqual(quote.figures);
    // the Returns list and drawer: while it is open, what it pays back outside the card
    const shown = async () =>
      (await op('analyticsReturnMoney', { returnIds: [returnId] })).returns[returnId];
    expect(await shown()).toMatchObject({ ...figures.outside, completed: false });

    // what ReturnService.completeOnDo does
    const walletBefore = await walletIn();
    const args = { returnId, refundMethod: pay.method, walletFeature: pay.on };
    const plan = await op('returnClaim', args);
    let sent = 0;
    let ranFull = false;
    if (plan.isGatewayRefund && !plan.skipProvider) {
      const claim = await op('refundBegin', {
        paymentId: 'pay1',
        amount: plan.partial?.gatewayShare,
        refundKey: `return:${returnId}`,
        itemLevel: plan.partial !== null && !plan.partial.allLinesNowReturned,
      });
      sent = claim.amount;
      await op('refundComplete', { claimId: claim.claimId, refundId: `re-${returnId}` });
      ranFull =
        (await q('SELECT status FROM orders WHERE id = ?', orderId))[0].status === 'refunded';
    }
    const done = await op('returnFinish', {
      ...args,
      userId: 'u1',
      gatewayRanFullEffects: ranFull,
    });
    const walletGot = (await walletIn()) - walletBefore;
    const paidOutside = plan.isGatewayRefund ? sent : pay.on ? 0 : done.refundAmount;
    // the screen said exactly this
    expect({ outside: paidOutside, wallet: walletGot }).toEqual(figures[figureKey]);
    // and the list says it afterwards, both places
    expect(await shown()).toMatchObject({ outside: paidOutside, wallet: walletGot });
    outside += paidOutside;
    perStep.push(paidOutside + walletGot);
    // the queued events, twice
    for (let i = 0; i < 2; i++)
      if (plan.isFullReturn || ranFull) {
        await op('fiscalRefund', {
          orderId,
          refundRef: `order:${orderId}:full`,
          amount: 'refunded',
        });
        await op('journalRefund', { orderId });
      } else {
        await op('fiscalRefund', { orderId, refundRef: returnId, amount: done.refundAmount });
        await op('journalPartialReturn', {
          orderId,
          refundKey: returnId,
          items: lines.map(l => ({ orderItemId: l.orderItemId, quantity: l.quantity })),
        });
      }
  }
  expect({ outside, wallet: await walletIn() }).toEqual({
    outside: back - toWallet,
    wallet: toWallet,
  });
  if (stepName === 'line by line' && inclusive && discount === 'some products')
    expect(perStep).toEqual([5006 - 2000, 7001, 3337]);
  if (!atOnce && !inclusive) expect(perStep).toEqual(ON_TOP[discount][stepName]);

  // ---- receipts and ledger after the goods
  const check = async (refunded: number) => {
    const receipts = await docs();
    const credited = receipts.reduce((s, r) => s + r.total, 0);
    const vat = receipts.reduce((s, r) => s + r.vat, 0);
    expect(credited).toBe(refunded);
    expect(await net('2100')).toBe(tax - vat); // the books and the receipts took back the same VAT
    expect(Math.abs(vat - (tax * refunded) / total)).toBeLessThan(STEPS[stepName].length + 1);
    const income = (await net('4000')) + (await net('4010')) + (await net('4090'));
    expect(income + tax - vat).toBe(total - refunded);
    expect(await net('2150')).toBe(toWallet - wallet);
    expect(await net('2160')).toBe(pay.method === 'store_credit' && !pay.on ? back : 0);
    // a refund leaves the account of its refund method (cash 1020, bank 1030, card clearing 1000), so the money still held is the sum
    const cash = 0 - (await net('1000')) - (await net('1020')) - (await net('1030'));
    const cashOut = refunded - toWallet - (pay.method === 'store_credit' && !pay.on ? back : 0);
    expect(cash).toBe(total - wallet - cashOut);
    expect([await net('5000'), await net('1200')]).toEqual([0, 0]);
    expect((await q('SELECT SUM(debit) - SUM(credit) AS n FROM journal_lines'))[0].n).toBe(0);
    const uneven = await q(
      'SELECT entry_id FROM journal_lines GROUP BY entry_id HAVING SUM(debit) <> SUM(credit)'
    );
    expect(uneven).toEqual([]);
    if (refunded === total) expect([income, await net('2100')]).toEqual([0, 0]);
  };
  await check(back);

  // ---- the shipping goes back afterwards, as an amount of its own
  const rest = total - back;
  if (shippingCase === 'refunded' && rest > 0) {
    let ref = `book-${orderId}`;
    if (pay.provider === 'paymob' && wallet === 0) {
      const claim = await op('refundBegin', { paymentId: 'pay1', amount: rest });
      ref = 're-ship';
      await op('refundComplete', { claimId: claim.claimId, refundId: ref });
      // the card is now refunded in full, so the whole order is
      await op('fiscalRefund', { orderId, refundRef: `order:${orderId}:full`, amount: 'refunded' });
      await op('journalRefund', { orderId });
    } else {
      await op('refundBook', { orderId, amount: rest, refundKey: ref });
      for (let i = 0; i < 2; i++) {
        await op('fiscalRefund', { orderId, refundRef: `refund:${ref}`, amount: rest });
        await op('journalAmountOnlyRefund', { orderId, refundKey: `refund:${ref}`, amount: rest });
      }
    }
    await check(total);
  }
}

/** One discount per test file: every case has its own store, and one worker cannot hold the whole matrix. */
// pq-allow(unused-export): test module, imported by the six return-money-*.test.ts files
export const returnMoneyMatrix = (discount: keyof typeof DISCOUNTS) =>
  describe(`discount: ${discount}`, () => {
    // These files give D1 no tables, so a store's index rows are never delivered and its alarm retries them for as long as the
    // file runs. With 144 stores the retries piled up until one case passed the time limit. A finished case is never read again.
    afterEach(async () => {
      for (const stub of stores.splice(0))
        await runInDurableObject(stub, (_i, s) => s.storage.deleteAlarm());
    });
    for (const payment of Object.keys(PAYMENTS) as Array<keyof typeof PAYMENTS>)
      for (const inclusive of [true, false])
        for (const step of Object.keys(STEPS))
          for (const shipping of SHIPPINGS)
            it(`${payment}; ${step}; shipping ${shipping}; VAT ${inclusive ? 'inside' : 'on top'}`, () =>
              run(discount, inclusive, payment, step, shipping));
  });
