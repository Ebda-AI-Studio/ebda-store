import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { doSyncSql, encodeRpc } from '@ebda-src/repo';
import { issueSaleDocument } from '../../../packages/repo/src/do/fiscal';
import type { StoreDO } from '../src/cf/store-do/store-do';

// PROOF-TESTS-1217 row 619: a sale document issued by a Durable Object store is payload v2 (the ETA Receipt v1.2 shape): per-line
// VAT that adds up to the order's VAT, the item codes, the ETA seller fields when the store has a connection, the totals, and the
// PDPL rule that a plain receipt does not name the buyer. Real StoreDO on workerd; the issuer is called the way the order and
// payment sections call it (inside the DO's own transaction).
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const NOW = Date.now() - 5000;

/** 2 tees (10000, sku TEE-1) + 1 cap (5000), discount 2500, 14% VAT on the 22500 after discount = 3150, total 25650. */
async function seed(store: string, o: { taxInvoice?: boolean; eta?: boolean }) {
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    const x = (sql: string, ...p: unknown[]) => s.storage.sql.exec(sql, ...p);
    x(
      `INSERT INTO store_profile (store_id, name, slug, owner_id, phone) VALUES (?, 'Proof Shop', 'proof', 'owner', '+201000000000')`,
      store
    );
    for (const [id, price] of [
      ['p1', 10000],
      ['p2', 5000],
    ] as const)
      x(
        `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, ?, 5, 'active')`,
        id,
        store,
        id,
        id,
        price
      );
    x(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, discount, tax, tax_rate_bps, shipping, total, shipping_address, billing_address, seller_tax_registration_number, seller_tax_legal_name, created_at, updated_at)
       VALUES ('o1', ?, 'ORD-619', 'confirmed', 'paid', 25000, 2500, 3150, 1400, 0, 25650, ?, '{}', ?, ?, ?, ?)`,
      store,
      JSON.stringify({
        firstName: 'Buyer',
        lastName: 'Name',
        address1: '1 Test St',
        city: 'Cairo',
      }),
      o.taxInvoice ? '123456789' : null,
      o.taxInvoice ? 'Proof Shop LLC' : null,
      NOW,
      NOW
    );
    x(
      `INSERT INTO order_items (id, order_id, product_id, product_name, sku, quantity, price, total) VALUES ('i1', 'o1', 'p1', 'Tee', 'TEE-1', 2, 10000, 20000)`
    );
    x(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total) VALUES ('i2', 'o1', 'p2', 'Cap', 1, 5000, 5000)`
    );
    if (o.eta)
      x(
        `INSERT INTO eta_connections (id, store_id, credentials_enc, pos_serial, branch_code, activity_code, default_item_code, address)
         VALUES ('eta', ?, 'x', 'POS-9', '0', '4791', 'EG-999999999-1', '{"city":"Cairo"}')`,
        store
      );
  });
  const issue = () =>
    runInDurableObject(stub, (_i, s) => {
      const db = doSyncSql(s.storage);
      return db.transactionSync(() =>
        issueSaleDocument(db, { storeId: store, orderId: 'o1', now: NOW })
      );
    });
  const doc = () =>
    runInDurableObject(stub, (_i, s) => {
      const r = s.storage.sql
        .exec(
          `SELECT doc_type, number, net_amount, vat_amount, total_amount, payload FROM fiscal_documents`
        )
        .toArray();
      return r.map(x => ({ ...x, payload: JSON.parse(x.payload as string) }));
    });
  return { issue, doc };
}

describe('PROOF-TESTS-1217 row 619: DO-issued receipts are payload v2', () => {
  it('a receipt: v2, per-line VAT adding up to the order VAT, item codes, ETA seller fields, totals, no buyer name', async () => {
    const s = await seed('proof619-receipt', { eta: true });
    const issued = await s.issue();
    expect(issued).toMatchObject({ docType: 'receipt' });
    const [d] = await s.doc();
    expect(d).toMatchObject({
      doc_type: 'receipt',
      net_amount: 22500,
      vat_amount: 3150,
      total_amount: 25650,
    });
    const p = d!.payload;
    expect(p.version).toBe(2);
    expect(p.totals).toMatchObject({
      subtotal: 25000,
      discount: 2500,
      taxable: 22500,
      vat: 3150,
      vatRateBps: 1400,
      total: 25650,
    });
    const goods = p.lines.filter((l: any) => l.kind === 'item');
    expect(goods).toHaveLength(2);
    // every line carries its rate and its share; the shares add up to the order VAT to the piaster
    expect(goods.every((l: any) => l.vatRateBps === 1400)).toBe(true);
    expect(p.lines.reduce((n: number, l: any) => n + (l.vatAmount ?? 0), 0)).toBe(3150);
    // item codes: the seller's SKU as the internal code, the connection's code as the ETA item code
    expect(goods[0]).toMatchObject({
      internalCode: 'TEE-1',
      etaItemType: 'EGS',
      etaItemCode: 'EG-999999999-1',
    });
    expect(p.seller).toMatchObject({
      name: 'Proof Shop',
      posSerial: 'POS-9',
      branchCode: '0',
      activityCode: '4791',
    });
    // PDPL: a plain receipt does not name the buyer
    expect(p.isTaxInvoice).toBe(false);
    expect(p.buyer).toEqual({ name: '', addressAr: [], addressEn: [] });
  });

  it('without an ETA connection the lines still carry VAT but no ETA fields; a tax invoice names the buyer; a second issue returns the same document', async () => {
    const s = await seed('proof619-invoice', { taxInvoice: true });
    const first = await s.issue();
    expect(first).toMatchObject({ docType: 'tax_invoice' });
    expect(await s.issue()).toEqual(first); // idempotent: never a second number
    const docs = await s.doc();
    expect(docs).toHaveLength(1);
    const p = docs[0]!.payload;
    expect(p.version).toBe(2);
    expect(p.seller.branchCode).toBeUndefined();
    expect(p.lines.every((l: any) => l.etaItemCode == null)).toBe(true);
    expect(p.lines.reduce((n: number, l: any) => n + (l.vatAmount ?? 0), 0)).toBe(3150);
    expect(p.isTaxInvoice).toBe(true);
    expect(p.seller).toMatchObject({ trn: '123456789', legalName: 'Proof Shop LLC' });
    expect(p.buyer.name).toBe('Buyer Name');
  });
});
