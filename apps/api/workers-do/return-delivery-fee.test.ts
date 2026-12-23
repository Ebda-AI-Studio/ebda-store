import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, doSyncSql, encodeRpc } from '@ebda-src/repo';
import { issueSaleDocument } from '../../../packages/repo/src/do/fiscal';
import { renderFiscalDocumentHtml } from '../src/services/fiscal-document-render';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Register row 3238 (AHMAD-LIST-D1-D10 D8, "Yes to D1 to D10"): on a refund of the whole order the merchant chooses whether the delivery
// fee goes back or stays with the shop. Real StoreDO on workerd, the same money operations the return routes call.
// Order: 2 tees at 5000 = 10000 + 6000 delivery = 16000, paid. Every figure is integer piastres, worked out by the server:
//   - no choice made keeps what each method did before: credit in the customer wallet gives the delivery back (16000), cash /
//     bank transfer / record only leave it with the shop (10000);
//   - 'returned' pays 16000 and the books reverse the shipping income (4010) too; 'kept' pays 10000 and 4010 stands;
//   - the refund screen's preview and the completion are the same figure; a partial return and a bad word are not a choice.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, any>;
const now = Date.now();

async function shop(
  o: {
    tax?: number;
    taxIncluded?: boolean;
    provider?: 'cod' | 'paymob';
    /** a COD fee on the order (piastres): charged, never refunded with the goods or the delivery */
    codFee?: number;
    /** part of the order paid from the customer wallet (piastres), with its ledger rows */
    wallet?: number;
  } = {}
) {
  const store = `rd-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const call = async (name: string, args: object): Promise<Answer> =>
    (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
  const val = async (name: string, args: object): Promise<Row> => {
    const a = await call(name, args);
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<Row>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  const n = async (sql: string, ...p: unknown[]) => Number((await q(sql, ...p))[0]?.n ?? 0);
  await call('cancel', { orderId: 'nope' }); // binds the store
  const tax = o.tax ?? 0;
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
    store
  );
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', ?, 'Tee', 'tee', 5000, 3, 'active', 2000)`,
    store
  );
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', ?, 'A', 'B', 'cust')`,
    store
  );
  await q(
    `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, tax_included_in_price, shipping, cod_fee, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
     VALUES ('o1', ?, 'cust', 'ORD-1', 'delivered', 'paid', 10000, 0, ?, ?, 6000, ?, ?, ?, '{}', '{}', ?, ?, ?)`,
    store,
    tax,
    o.taxIncluded ? 1 : 0,
    o.codFee ?? 0,
    (o.taxIncluded ? 16000 : 16000 + tax) + (o.codFee ?? 0),
    o.wallet ?? 0,
    now - 1000,
    now - 1000,
    now - 5000
  );
  await q(
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'Tee', 2, 5000, 10000, 2000)`
  );
  await q(
    `INSERT INTO payments (id, order_id, provider, status, amount, transaction_id, paid_at, created_at, updated_at) VALUES ('pay1', 'o1', ?, 'completed', ?, 'tx1', ?, ?, ?)`,
    o.provider ?? 'cod',
    Math.max(0, (o.taxIncluded ? 16000 : 16000 + tax) + (o.codFee ?? 0) - (o.wallet ?? 0)),
    now - 3_600_000,
    now,
    now
  );
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o1')`,
    store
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
    await q(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a' || ?, ?, ?, ?, ?, 1)`,
      c,
      store,
      c,
      c,
      t
    );
  if ((o.wallet ?? 0) > 0) {
    // the customer's wallet held the spend: a gift in, the order's payment out (the ledger the refund reads)
    await val('walletEntry', {
      customerId: 'cust',
      amount: o.wallet,
      type: 'admin_adjust',
      idempotencyKey: 'gift',
    });
    await val('walletEntry', {
      customerId: 'cust',
      amount: -(o.wallet as number),
      type: 'order_payment',
      idempotencyKey: 'order-payment:o1',
      orderId: 'o1',
    });
  }
  // (the sale journal does not book a COD fee line, so an order with one is left unjournaled here: the credit note does not read it)
  // (a wallet spend above the order total cannot balance a sale entry either: left unjournaled, the refund plan does not read it)
  if (!o.codFee && (o.wallet ?? 0) <= 16000)
    expect((await val('journalSale', { orderId: 'o1' })).posted).toBe(true);
  const walletBalance = async () =>
    n(`SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE store_id = ?`, store);
  // the sale document the credit note adjusts
  await runInDurableObject(stub, (_i, st) => {
    const sync = doSyncSql(st.storage);
    sync.transactionSync(() => issueSaleDocument(sync, { storeId: store, orderId: 'o1', now }));
  });
  /** the credit note / refund receipt of the whole-order refund: payload and the printed page */
  const creditNote = async () => {
    await val('fiscalRefund', { orderId: 'o1', refundRef: 'order:o1:full', amount: 'refunded' });
    const d = (
      await q(
        `SELECT * FROM fiscal_documents WHERE doc_type IN ('credit_note', 'refund_receipt') ORDER BY serial DESC`
      )
    )[0];
    const html = renderFiscalDocumentHtml(
      {
        docType: d.doc_type,
        number: d.number,
        status: 'issued',
        issuedAt: new Date(d.issued_at),
        currency: d.currency,
        netAmount: d.net_amount,
        vatAmount: d.vat_amount,
        totalAmount: d.total_amount,
        vatRateBps: d.vat_rate_bps,
        sellerTrn: d.seller_trn,
        payload: JSON.parse(d.payload),
      },
      'ar'
    );
    return { doc: d, payload: JSON.parse(d.payload) as Row, html };
  };

  /** a return of `qty` units, received, ready to complete */
  const makeReturn = async (qty: number): Promise<string> => {
    const { returnId } = await val('returnCreate', {
      orderId: 'o1',
      customerId: 'cust',
      type: 'return',
      reason: 'x',
      items: [{ orderItemId: 'i1', productId: 'p1', productName: 'Tee', quantity: qty }],
    });
    for (const status of ['approved', 'received'])
      await val('returnStatus', { returnId, status, userId: 'u' });
    return returnId as string;
  };
  /** complete it with `method` and the delivery fee choice; what the completion recorded */
  const complete = async (
    returnId: string,
    method: string,
    deliveryFee?: string,
    walletFeature = false
  ) => {
    const args = {
      returnId,
      refundMethod: method,
      walletFeature,
      ...(deliveryFee ? { deliveryFee } : {}),
    };
    await val('returnClaim', args);
    return val('returnFinish', { ...args, userId: 'u' });
  };
  const net = (code: string) =>
    n(
      `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = ?`,
      code
    );
  const balanced = async () =>
    expect(await n(`SELECT SUM(debit) - SUM(credit) AS n FROM journal_lines`)).toBe(0);
  return { call, val, q, n, makeReturn, complete, net, balanced, creditNote, walletBalance };
}

describe('delivery fee on a refund of every line (row 3238, D8)', () => {
  it('no choice made: cash leaves the delivery with the shop, as before (10000, 4010 stands)', async () => {
    const s = await shop();
    const done = await s.complete(await s.makeReturn(2), 'cash');
    expect(done.refundAmount).toBe(10000);
    await s.val('journalRefund', { orderId: 'o1' });
    expect(await s.net('4010')).toBe(6000);
    expect(await s.net('4000')).toBe(0);
  });

  it("cash, 'returned': 16000 goes back and the books reverse the shipping income too", async () => {
    const s = await shop();
    const done = await s.complete(await s.makeReturn(2), 'cash', 'returned');
    expect(done.refundAmount).toBe(16000);
    await s.val('journalRefund', { orderId: 'o1' });
    expect(await s.net('4010')).toBe(0);
    expect(await s.net('4000')).toBe(0);
    expect(await s.net('1020')).toBe(0); // the whole sale is out of the cash account
    await s.balanced();
  });

  it("bank transfer: 'returned' is 16000, 'kept' is 10000", async () => {
    const a = await shop();
    expect(
      (await a.complete(await a.makeReturn(2), 'bank_transfer', 'returned')).refundAmount
    ).toBe(16000);
    const b = await shop();
    expect((await b.complete(await b.makeReturn(2), 'bank_transfer', 'kept')).refundAmount).toBe(
      10000
    );
    await b.val('journalRefund', { orderId: 'o1' });
    expect(await b.net('4010')).toBe(6000);
  });

  it('credit in the customer wallet: no choice gives the delivery back (as before), kept holds it back', async () => {
    const dflt = await shop();
    const d = await dflt.complete(await dflt.makeReturn(2), 'store_credit', undefined, true);
    expect(d.walletCredited).toBe(16000);
    const kept = await shop();
    const k = await kept.complete(await kept.makeReturn(2), 'store_credit', 'kept', true);
    expect(k.walletCredited).toBe(10000);
    expect(k.refundAmount).toBe(10000);
    const back = await shop();
    const r = await back.complete(await back.makeReturn(2), 'store_credit', 'returned', true);
    expect(r.walletCredited).toBe(16000);
  });

  it('VAT added on top: returning the delivery returns its VAT too, keeping it keeps that VAT', async () => {
    // VAT 14% on the goods and the delivery: 1400 + 840 = 2240 on 10000 + 6000
    const returned = await shop({ tax: 2240 });
    await returned.q(`UPDATE orders SET taxable_amount = 16000 WHERE id = 'o1'`);
    const r = await returned.complete(await returned.makeReturn(2), 'cash', 'returned');
    expect(r.refundAmount).toBe(18240);
    const kept = await shop({ tax: 2240 });
    await kept.q(`UPDATE orders SET taxable_amount = 16000 WHERE id = 'o1'`);
    const k = await kept.complete(await kept.makeReturn(2), 'cash', 'kept');
    expect(k.refundAmount).toBe(11400); // 10000 + the 1400 VAT of the goods only
  });

  // AI review of #1479: the taxable amount also holds the COD fee, whose VAT the shop keeps
  // review of 9aafd3a4ef: no choice made = what the method did before, also on an order with a COD fee
  it('credit in the wallet with NO choice on a COD-fee order keeps its old default (the whole order tax with the shipping: 18520)', async () => {
    const s = await shop({ tax: 2520, codFee: 2000 });
    await s.q(`UPDATE orders SET taxable_amount = 18000 WHERE id = 'o1'`);
    const done = await s.complete(await s.makeReturn(2), 'store_credit', undefined, true);
    expect(done.walletCredited).toBe(10000 + 2520 + 6000); // as before the choice existed
    // an explicit 'returned' is the new, narrower figure: the COD fee's VAT (280) stays with the shop
    const explicit = await shop({ tax: 2520, codFee: 2000 });
    await explicit.q(`UPDATE orders SET taxable_amount = 18000 WHERE id = 'o1'`);
    expect(
      (await explicit.complete(await explicit.makeReturn(2), 'store_credit', 'returned', true))
        .walletCredited
    ).toBe(18240);
  });

  it("VAT on a COD fee stays with the shop when the delivery fee is 'returned'", async () => {
    // goods 10000 + shipping 6000 + COD fee 2000 = taxable 18000, VAT 14% on top = 2520: goods 1400, shipping 840, COD fee 280
    const s = await shop({ tax: 2520 });
    await s.q(`UPDATE orders SET taxable_amount = 18000 WHERE id = 'o1'`);
    const back = await s.complete(await s.makeReturn(2), 'cash', 'returned');
    expect(back.refundAmount).toBe(10000 + 1400 + 6000 + 840); // not the 280 of the COD fee's VAT
    const wallet = await shop({ tax: 2520 });
    await wallet.q(`UPDATE orders SET taxable_amount = 18000 WHERE id = 'o1'`);
    const credit = await wallet.complete(
      await wallet.makeReturn(2),
      'store_credit',
      'returned',
      true
    );
    expect(credit.walletCredited).toBe(18240);
  });

  // BLOCK 1 of the review of 56ae740eda: 'kept' was ignored when the checkout wallet spend was more than the goods
  it("credit in the wallet with 'kept' when the wallet spend (12000) is more than the goods (10000): the customer ends with the goods only, and the screen says the same", async () => {
    const kept = await shop({ wallet: 12000 });
    const keptReturn = await kept.makeReturn(2);
    const asked = await kept.val('analyticsReturnFigures', {
      returnId: keptReturn,
      deliveryFee: 'kept',
      walletFeature: true,
    });
    expect(asked.storeCredit.outside + asked.storeCredit.wallet).toBe(10000);
    const done = await kept.complete(keptReturn, 'store_credit', 'kept', true);
    expect(done.walletCredited).toBe(0); // the spend (12000) already covers the goods
    expect(await kept.walletBalance()).toBe(10000); // 12000 in, 12000 out at checkout, 10000 back: not 12000

    const back = await shop({ wallet: 12000 });
    const backReturn = await back.makeReturn(2);
    const askedBack = await back.val('analyticsReturnFigures', {
      returnId: backReturn,
      deliveryFee: 'returned',
      walletFeature: true,
    });
    expect(askedBack.storeCredit.outside + askedBack.storeCredit.wallet).toBe(16000);
    await back.complete(backReturn, 'store_credit', 'returned', true);
    expect(await back.walletBalance()).toBe(16000);
  });

  // review of 0c1e88ffd0: an explicit choice ALWAYS caps the wallet give-back, also 'returned' when the wallet spend is above the order
  it("wallet spend 20000 on a 10000 + 6000 order: 'returned' gives back 16000 and 'kept' 10000, never the whole spend", async () => {
    const back = await shop({ wallet: 20000 });
    const backReturn = await back.makeReturn(2);
    const asked = await back.val('analyticsReturnFigures', {
      returnId: backReturn,
      deliveryFee: 'returned',
      walletFeature: true,
    });
    expect(asked.storeCredit.outside + asked.storeCredit.wallet).toBe(16000); // the screen
    await back.complete(backReturn, 'store_credit', 'returned', true);
    expect(await back.walletBalance()).toBe(16000); // 20000 in, 20000 out at checkout, 16000 back

    const kept = await shop({ wallet: 20000 });
    const keptReturn = await kept.makeReturn(2);
    const askedKept = await kept.val('analyticsReturnFigures', {
      returnId: keptReturn,
      deliveryFee: 'kept',
      walletFeature: true,
    });
    expect(askedKept.storeCredit.outside + askedKept.storeCredit.wallet).toBe(10000);
    await kept.complete(keptReturn, 'store_credit', 'kept', true);
    expect(await kept.walletBalance()).toBe(10000);
  });

  it("with a COD fee the order total (18000) is above goods + delivery (16000): 'returned' with a wallet spend of 18000 still gives back 16000, the COD fee stays", async () => {
    const s = await shop({ codFee: 2000, wallet: 18000 });
    const returnId = await s.makeReturn(2);
    const asked = await s.val('analyticsReturnFigures', {
      returnId,
      deliveryFee: 'returned',
      walletFeature: true,
    });
    expect(asked.storeCredit.outside + asked.storeCredit.wallet).toBe(16000);
    await s.complete(returnId, 'store_credit', 'returned', true);
    expect(await s.walletBalance()).toBe(16000); // not the 18000 spend: the COD fee is not given back
  });

  // BLOCK 2: the sale total also holds the COD fee, which a refund never returns
  it('an order with a COD fee (goods 10000 + delivery 6000 + COD fee 2000): the credit note line is right for kept and for returned', async () => {
    const kept = await shop({ codFee: 2000 });
    expect((await kept.complete(await kept.makeReturn(2), 'cash', 'kept')).refundAmount).toBe(
      10000
    );
    const k = await kept.creditNote();
    expect(k.payload.deliveryFee).toEqual({ total: 6000, refunded: 0, kept: 6000 });
    expect(k.html).toContain('data-delivery-fee="kept"');

    const back = await shop({ codFee: 2000 });
    expect((await back.complete(await back.makeReturn(2), 'cash', 'returned')).refundAmount).toBe(
      16000
    );
    const r = await back.creditNote();
    expect(r.payload.deliveryFee).toEqual({ total: 6000, refunded: 6000, kept: 0 });
    expect(r.html).toContain('data-delivery-fee="refunded"');
    expect(r.html).not.toContain('data-delivery-fee="kept"');
  });

  // review of dfcfe1ce5b: an earlier AMOUNT-ONLY refund (goodwill, provider dashboard, InstaPay) must not move the split
  it("an amount-only refund of 2000 before a full return: the credit note split is still the return's own, kept and returned", async () => {
    const kept = await shop();
    await kept.val('fiscalRefund', { orderId: 'o1', refundRef: 'refund:goodwill', amount: 2000 });
    const keptReturn = await kept.complete(await kept.makeReturn(2), 'cash', 'kept');
    expect(keptReturn.refundAmount).toBe(10000);
    const returnId = (await kept.q(`SELECT id FROM returns`))[0].id;
    await kept.val('fiscalRefund', { orderId: 'o1', refundRef: returnId, amount: 10000 });
    const kdoc = (
      await kept.q(`SELECT payload FROM fiscal_documents WHERE refund_ref = ?`, returnId)
    )[0];
    expect(JSON.parse(kdoc.payload).deliveryFee).toEqual({ total: 6000, refunded: 0, kept: 6000 });

    const back = await shop();
    await back.val('fiscalRefund', { orderId: 'o1', refundRef: 'refund:goodwill', amount: 2000 });
    const backReturn = await back.complete(await back.makeReturn(2), 'cash', 'returned');
    expect(backReturn.refundAmount).toBe(16000);
    const backId = (await back.q(`SELECT id FROM returns`))[0].id;
    await back.val('fiscalRefund', { orderId: 'o1', refundRef: backId, amount: 16000 });
    const bdoc = (
      await back.q(`SELECT payload FROM fiscal_documents WHERE refund_ref = ?`, backId)
    )[0];
    expect(JSON.parse(bdoc.payload).deliveryFee).toEqual({ total: 6000, refunded: 6000, kept: 0 });
  });

  // review of e05bc7fa3a: a whole-order cancel after an amount-only refund is not a decision about the delivery fee
  it('an earlier amount-only refund, then a full cancel: the credit note prints no delivery line at all (never a false "kept")', async () => {
    const s = await shop();
    await s.val('fiscalRefund', { orderId: 'o1', refundRef: 'refund:goodwill', amount: 2000 });
    await s.q(`UPDATE orders SET status = 'cancelled' WHERE id = 'o1'`);
    const { doc, payload, html } = await s.creditNote();
    expect(doc.total_amount).toBe(14000); // what the sale document had left
    expect(payload.deliveryFee).toBeUndefined();
    expect(html).not.toContain('data-delivery-fee');
  });

  it('a return completed with no explicit choice prints no delivery line either', async () => {
    const s = await shop();
    await s.complete(await s.makeReturn(2), 'cash'); // the method's default, nothing chosen
    const { payload, html } = await s.creditNote();
    expect(payload.deliveryFee).toBeUndefined();
    expect(html).not.toContain('data-delivery-fee');
  });

  it('an amount-only refund is never printed on the credit note as a decision about the delivery fee', async () => {
    const s = await shop();
    // a provider-dashboard style refund of 12000 (more than the goods): not a return, not the whole-order event
    await s.val('fiscalRefund', { orderId: 'o1', refundRef: 'refund:dash-1', amount: 12000 });
    const doc = (
      await s.q(`SELECT payload FROM fiscal_documents WHERE refund_ref = 'refund:dash-1'`)
    )[0];
    expect(JSON.parse(doc.payload).deliveryFee).toBeUndefined();
  });

  it('the refund screen and the completion are one figure, whichever way the fee goes', async () => {
    const s = await shop();
    const returnId = await s.makeReturn(2);
    const returned = await s.val('analyticsReturnFigures', { returnId, deliveryFee: 'returned' });
    const kept = await s.val('analyticsReturnFigures', { returnId, deliveryFee: 'kept' });
    expect(returned.outside.outside + returned.outside.wallet).toBe(16000);
    expect(kept.outside.outside + kept.outside.wallet).toBe(10000);
    const done = await s.complete(returnId, 'cash', 'returned');
    expect(done.refundAmount).toBe(16000);
  });

  it('a partial return has no delivery fee to choose: one unit is 5000 whatever is sent', async () => {
    const s = await shop();
    const done = await s.complete(await s.makeReturn(1), 'cash', 'returned');
    expect(done.refundAmount).toBe(5000);
  });

  // REFUND-DELIVERY-FEE-1216 (1): a card refund stays FULL, delivery included; the choice is not for it
  it('a refund to the original card stays full, whatever choice is sent', async () => {
    const s = await shop({ provider: 'paymob' });
    const returnId = await s.makeReturn(2);
    const asked = async (deliveryFee?: string) =>
      (await s.val('analyticsReturnFigures', { returnId, ...(deliveryFee ? { deliveryFee } : {}) }))
        .original;
    const none = await asked();
    expect(none.outside + none.wallet).toBe(16000);
    for (const choice of ['returned', 'kept']) {
      const f = await asked(choice);
      expect(f.outside + f.wallet, choice).toBe(16000);
    }
  });

  // REFUND-DELIVERY-FEE-1216 (3): the credit note states the delivery fee as its own line
  it("the credit note of a 'returned' fee shows the delivery fee refunded, as its own line", async () => {
    const s = await shop();
    await s.complete(await s.makeReturn(2), 'cash', 'returned');
    const { doc, payload, html } = await s.creditNote();
    expect(doc.total_amount).toBe(16000);
    expect(payload.deliveryFee).toEqual({ total: 6000, refunded: 6000, kept: 0 });
    expect(html).toContain('data-delivery-fee="refunded"');
    expect(html).not.toContain('data-delivery-fee="kept"');
    expect(html).toContain('منها مصاريف التوصيل المردودة');
  });

  it("the credit note of a 'kept' fee says the shop kept it and that it is not in the note", async () => {
    const s = await shop();
    await s.complete(await s.makeReturn(2), 'cash', 'kept');
    const { doc, payload, html } = await s.creditNote();
    expect(doc.total_amount).toBe(10000);
    expect(payload.deliveryFee).toEqual({ total: 6000, refunded: 0, kept: 6000 });
    expect(html).toContain('data-delivery-fee="kept"');
    expect(html).not.toContain('data-delivery-fee="refunded"');
    expect(html).toContain('مصاريف التوصيل المحتفظ بها لدى المتجر');
  });

  it('a credit note for part of the goods says nothing about the delivery fee', async () => {
    const s = await shop();
    await s.complete(await s.makeReturn(1), 'cash');
    await s.val('fiscalRefund', { orderId: 'o1', refundRef: 'partial-1', amount: 5000 });
    const doc = (
      await s.q(`SELECT payload FROM fiscal_documents WHERE refund_ref = 'partial-1'`)
    )[0];
    expect(JSON.parse(doc.payload).deliveryFee).toBeUndefined();
  });

  it('a word other than returned or kept is refused, and nothing moves', async () => {
    const s = await shop();
    const returnId = await s.makeReturn(2);
    const facts = () =>
      s.q('SELECT status, refunded_at, refund_amount FROM returns WHERE id = ?', returnId);
    const before = await facts();
    expect(before).toMatchObject([{ status: 'received', refunded_at: null }]);
    const a = await s.call('returnClaim', { returnId, refundMethod: 'cash', deliveryFee: 'maybe' });
    expect(a).toMatchObject({ ok: false, code: 'BAD_ARGS', status: 400 });
    expect(await facts()).toEqual(before);
    // the claim was rolled back: the return can still be completed
    expect((await s.complete(returnId, 'cash', 'returned')).refundAmount).toBe(16000);
  });
});
