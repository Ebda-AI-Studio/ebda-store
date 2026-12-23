/**
 * Tax archive: full receipt + richer lists (Ahmad 2026-11-15).
 *
 *  - the receipt renders EVERY field a full v2 payload carries (seller branch/activity/POS, TRN, per-line VAT,
 *    item codes, payment, totals, currency, ETA uuid + QR link) in Arabic and English;
 *  - an old v1 payload degrades with "not recorded at issue" instead of blank cells or a crash;
 *  - per-line VAT shares always sum to the order VAT;
 *  - the super-admin list endpoints return the new fields, filters and a keyset cursor, and never a full phone/email.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const h = vi.hoisted(() => {
  const db = {
    fiscalDocument: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), aggregate: vi.fn() },
    order: { findMany: vi.fn() },
    etaReceipt: { findMany: vi.fn() },
    storeTaxProfile: { findFirst: vi.fn() },
    etaConnection: { findFirst: vi.fn() },
  };
  return {
    db,
    eta: vi.fn(),
    alert: vi.fn(async () => 'sent'),
    hubStores: vi.fn(
      async (ids: string[] = []) => ids.map(id => ({ id, name: 'Pecan Bee' })) as unknown[]
    ),
    bucket: vi.fn(() => null as unknown),
    load: vi.fn(),
    hubRows: vi.fn(),
    archived: vi.fn(() => [] as unknown[]),
    storePage: vi.fn(
      async (_cursor?: string): Promise<{ ids: string[]; nextCursor: string | null }> => ({
        ids: ['11111111-1111-4111-8111-111111111111'],
        nextCursor: null,
      })
    ),
  };
});

vi.mock('@api/middleware/auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'admin-1', role: 'super_admin' };
    next();
  },
  authorize: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/lib/repo-factory', () => ({ storeDb: async () => h.db }));
vi.mock('@api/lib/platform-hub', () => ({
  hubOnD1: async () => true,
  hubStoreIdsAfter: async (_owner: unknown, cursor?: string) => h.storePage(cursor),
  hubStoresById: async (ids: string[]) => h.hubStores(ids),
  hubFanout: async (
    ids: string[],
    fn: (id: string) => Promise<unknown>,
    onError?: (id: string, err: unknown) => void
  ) => {
    const out: Array<{ storeId: string; value: unknown }> = [];
    for (const id of ids)
      try {
        out.push({ storeId: id, value: await fn(id) });
      } catch (err) {
        if (!onError) throw err;
        onError(id, err);
      }
    return out;
  },
}));
vi.mock('@api/lib/fiscal-archive-do', () => ({
  archiveBucket: () => h.bucket(),
  backfillOne: vi.fn(),
}));
vi.mock('@api/lib/fiscal-archive-store', async orig => ({
  ...(await orig<typeof import('@api/lib/fiscal-archive-store')>()),
  loadArchive: (...a: unknown[]) => h.load(...a),
  listArchivedStores: async () => ({ stores: h.archived(), nextCursor: null }),
}));
vi.mock('@api/lib/fiscal-archive-hub', async orig => ({
  ...(await orig<typeof import('@api/lib/fiscal-archive-hub')>()),
  fiscalArchiveHub: (...a: unknown[]) => h.hubRows(...a),
}));
vi.mock('@api/lib/definer', () => ({ fiscalArchive: vi.fn(), fiscalArchiveStores: vi.fn() }));
vi.mock('@api/services/eta-receipt.service', () => ({
  EtaReceiptService: { listForOrder: h.eta },
}));
vi.mock('@ebda/database', () => ({
  prisma: {},
  withUser: (_u: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.alert }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { renderFiscalDocumentHtml } from '@api/services/fiscal-document-render';
import { allocateLineVat } from '@api/services/fiscal-document-lines';
import {
  defaultPeriod,
  listFiscalDocuments,
  maskContact,
  pageFiscalRows,
  pickEtaReceipt,
} from '@api/services/fiscal-document-list';
import { fiscalArchive, fiscalArchiveStores } from '@api/lib/definer';
import { fiscalArchiveRoutes } from '@api/routes/fiscal-document.routes';

const STORE = '11111111-1111-4111-8111-111111111111';
const ORDER = '22222222-2222-4222-8222-222222222222';
const PHONE = '+201012345678';

const V2_PAYLOAD = {
  version: 2,
  orderNumber: 'ORD-9001',
  orderDate: '2026-11-01T10:00:00.000Z',
  currency: 'EGP',
  isTaxInvoice: true,
  seller: {
    name: 'Pecan Bee',
    legalName: 'Pecan Bee LLC',
    trn: '123456789',
    address: '5 Nile St, Cairo',
    phone: '+20233334444',
    email: 'hello@pecanbee.example',
    branchCode: 'BR-0',
    activityCode: '4719',
    posSerial: 'POS-77',
    branchAddress: { governate: 'Cairo', street: 'Nile St' },
  },
  buyer: { name: 'Mona Adel', addressAr: ['مدينة نصر'], addressEn: ['Nasr City'] },
  lines: [
    {
      kind: 'item',
      description: 'Honey jar',
      descriptionAr: 'برطمان عسل',
      sku: 'HNY-1',
      quantity: 2,
      unitPrice: 5000,
      amount: 10000,
      vatRateBps: 1400,
      vatAmount: 1228,
      internalCode: 'HNY-1',
      etaItemType: 'EGS',
      etaItemCode: 'EG-123456789-HONEY',
    },
    {
      kind: 'shipping',
      description: 'Shipping',
      descriptionAr: 'الشحن',
      quantity: 1,
      unitPrice: 2000,
      amount: 2000,
      vatRateBps: 1400,
      vatAmount: 246,
    },
  ],
  discounts: [{ kind: 'coupon', label: 'SAVE10', amount: 1000 }],
  totals: {
    subtotal: 10000,
    discount: 1000,
    shipping: 2000,
    codFee: 500,
    extra: 0,
    taxable: 9649,
    vat: 1351,
    vatRateBps: 1400,
    taxIncludedInPrice: false,
    total: 11000,
  },
  paymentMethod: 'cod',
  paymentStatus: 'unpaid',
};

const doc = (payload: unknown, over: Record<string, unknown> = {}) => ({
  docType: 'tax_invoice',
  number: 'INV-000042',
  status: 'issued',
  issuedAt: '2026-11-01T10:30:00.000Z',
  currency: 'EGP',
  netAmount: 9649,
  vatAmount: 1351,
  totalAmount: 11000,
  vatRateBps: 1400,
  sellerTrn: '123456789',
  payload,
  ...over,
});

const ETA = {
  status: 'accepted',
  uuid: 'abc123uuid',
  longId: 'LONG-ID-9',
  receiptNumber: 'ORD-9001',
  environment: 'prod',
  qr: 'https://invoicing.eta.gov.eg/receipts/search/abc123uuid/share/2026-11-01T10:30:00Z#Total:110,IssuerRIN:123456789',
  qrSvg: '<svg data-qr="1"></svg>',
};

describe('allocateLineVat (post-discount bases, order VAT is law)', () => {
  const run = (...a: Parameters<typeof allocateLineVat>) => {
    const r = allocateLineVat(...a);
    const v = r.shares!.map(x => x.vatAmount);
    expect(v.every(n => n >= 0)).toBe(true);
    expect(v.reduce((n, x) => n + x, 0)).toBe(a[2]);
    return { v, fallback: r.fallback };
  };
  const goods = (amount: number) => ({ kind: 'item' as const, amount });
  const ship = (amount: number) => ({ kind: 'shipping' as const, amount });
  const cod = (amount: number) => ({ kind: 'cod_fee' as const, amount });
  const extra = (amount: number) => ({ kind: 'extra' as const, amount });

  it('an extra line outside the VAT base prints 0%, never the order rate (also when the order has no VAT)', () => {
    const r = allocateLineVat([goods(10000), extra(500)], 0, 1400, 1400, false);
    expect(r.shares!.map(x => x.vatRateBps)).toEqual([1400, 0]);
    const none = allocateLineVat([goods(10000), extra(500)], 0, 0, 1400, false);
    expect(none.shares!.map(x => x.vatRateBps)).toEqual([1400, 0]);
  });

  it('product-only discount: the discount lowers goods VAT, shipping VAT stays its own', () => {
    expect(run([goods(10000), ship(1000)], 2000, 1260, 1400, false)).toEqual({
      v: [1120, 140],
      fallback: false,
    });
  });

  it('free shipping (stored as 0) has no VAT and no discount to allocate', () => {
    expect(run([goods(10000), ship(0)], 0, 1400, 1400, false).v).toEqual([1400, 0]);
  });

  it('mixed discount across goods lines, fee lines untouched', () => {
    expect(run([goods(6000), goods(4000), ship(500)], 1000, 1330, 1400, false).v).toEqual([
      756, 504, 70,
    ]);
  });

  it('tax-included: inside-price share of each post-discount base', () => {
    expect(run([goods(11400), ship(1140)], 1140, 1400, 1400, true).v).toEqual([1260, 140]);
  });

  it('an EXTRA charge carries 0 VAT (it is outside the order VAT base) and nothing shifts onto other lines', () => {
    // goods 10000, ship 500, cod 500, extra 3000; order VAT on 11000 = 1540
    const r = run([goods(10000), ship(500), cod(500), extra(3000)], 0, 1540, 1400, false);
    expect(r.v).toEqual([1400, 70, 70, 0]);
    expect(r.fallback).toBe(false);
  });

  it('fees OUTSIDE the order VAT (legacy: goods-only base) fall back to a proportional, non-negative split', () => {
    // order VAT only on goods 10000 = 1400, but shipping 500 + cod 500 are billed too
    const r = run([goods(10000), ship(500), cod(500)], 0, 1400, 1400, false);
    expect(r.fallback).toBe(true);
    expect(r.v).toEqual([1273, 63, 64]);
  });

  it('legacy order without a stored taxable amount (VAT lower than line figures) never goes negative', () => {
    const r = run([goods(10000), extra(2000), ship(500)], 0, 1000, 1400, false);
    expect(r.fallback).toBe(true);
    expect(Math.min(...r.v)).toBeGreaterThanOrEqual(0);
  });

  it('rounding remainder lands on the last taxed line within tolerance', () => {
    const r = run([goods(3333), goods(3333), goods(3334), ship(0)], 0, 1400, 1400, false);
    expect(r.fallback).toBe(false);
    expect(r.v[3]).toBe(0);
  });

  it('a discount larger than a line cannot push its base below zero', () => {
    expect(run([goods(100), goods(9000)], 9100, 0, 1400, false).v).toEqual([0, 0]);
  });

  it('VAT > 0 with every base 0 is a breach: no per-line split (never [0, 10]); strict mode throws', () => {
    const lines = [extra(500), goods(0)];
    expect(allocateLineVat(lines, 0, 70, 1400, false)).toEqual({ shares: null, fallback: true });
    expect(() => allocateLineVat(lines, 0, 70, 1400, false, true)).toThrow(/invariant/);
  });

  it('no VAT: all zero, no fallback', () => {
    expect(allocateLineVat([goods(100)], 0, 0, null, false)).toEqual({
      shares: [{ vatRateBps: null, vatAmount: 0 }],
      fallback: false,
    });
  });
});

describe('receipt rendering', () => {
  const needles = [
    'Pecan Bee LLC',
    '123456789',
    'BR-0',
    '4719',
    'POS-77',
    '5 Nile St, Cairo',
    'Nile St',
    'hello@pecanbee.example',
    'INV-000042',
    'ORD-9001',
    'EGP',
    'Mona Adel',
    'Nasr City',
    'Honey jar',
    'HNY-1',
    'EG-123456789-HONEY',
    '14%',
    'SAVE10',
    'Cash on delivery',
    'Unpaid',
    'abc123uuid',
    'LONG-ID-9',
    'data-qr="1"',
    'invoicing.eta.gov.eg/receipts/search',
  ].filter(Boolean);

  it('renders every field of a full v2 payload (English)', () => {
    const html = renderFiscalDocumentHtml(
      doc(V2_PAYLOAD) as any,
      'en',
      'Africa/Cairo',
      undefined,
      ETA
    );
    for (const n of needles) expect(html, n).toContain(n);
    // line VAT amounts, shipping + COD fee in the totals block
    expect(html).toContain('12.28');
    expect(html).toContain('2.46');
    expect(html).toContain('Cash on delivery fee'); // totals block: COD fee row
    expect(html).toContain('Shipping');
    expect(html).not.toContain('data-not-recorded');
    expect(html).toContain('lang="en"');
  });

  it('renders the Arabic receipt RTL with Arabic labels', () => {
    const html = renderFiscalDocumentHtml(
      doc(V2_PAYLOAD) as any,
      'ar',
      'Africa/Cairo',
      undefined,
      ETA
    );
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('برطمان عسل');
    expect(html).toContain('الدفع عند الاستلام');
    expect(html).toContain('كود الفرع');
    expect(html).toContain('مقبول من المصلحة');
    expect(html).toContain('abc123uuid');
  });

  it('degrades an old v1 payload: "not recorded at issue", never a crash', () => {
    const v1 = {
      version: 1,
      orderNumber: 'ORD-1',
      currency: 'EGP',
      isTaxInvoice: true,
      seller: {
        name: 'Old Shop',
        legalName: null,
        trn: '5',
        address: null,
        phone: null,
        email: null,
      },
      buyer: { name: '', addressAr: [], addressEn: [] },
      lines: [{ kind: 'item', description: 'Thing', quantity: 1, unitPrice: 100, amount: 100 }],
      discounts: [],
      totals: {
        subtotal: 100,
        discount: 0,
        shipping: 0,
        codFee: 0,
        extra: 0,
        taxable: 100,
        vat: 0,
        vatRateBps: null,
        taxIncludedInPrice: false,
        total: 100,
      },
      paymentMethod: 'instapay',
    };
    const html = renderFiscalDocumentHtml(
      doc(v1, { sellerTrn: '5' }) as any,
      'en',
      'Africa/Cairo',
      undefined,
      null
    );
    expect(html).toContain('Not recorded at issue');
    // branch, activity, line rate, line vat, payment status
    expect((html.match(/data-not-recorded/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect(html).toContain('InstaPay');
    expect(html).toContain('No e-receipt was submitted');
  });

  it('prints each charge exactly once and the totals stay the same (shipping + COD fee + extra)', () => {
    const p = {
      ...V2_PAYLOAD,
      lines: [
        V2_PAYLOAD.lines[0],
        V2_PAYLOAD.lines[1],
        { kind: 'cod_fee', description: 'Cash on delivery fee', amount: 500 },
        { kind: 'extra', description: 'Gift wrap', amount: 300 },
      ],
      totals: { ...V2_PAYLOAD.totals, codFee: 500, extra: 300 },
    };
    const html = renderFiscalDocumentHtml(doc(p) as any, 'en', 'Africa/Cairo', undefined, null);
    const count = (s: string) => html.split(s).length - 1;
    expect(count('>Shipping<')).toBe(1);
    expect(count('>Cash on delivery fee<')).toBe(1);
    expect(count('>Gift wrap<')).toBe(1);
    expect(count('>Additional charge<')).toBe(0);
    // totals rows are unchanged: net, VAT and total come from the document, not the breakdown
    expect(html).toContain('<bdi dir="ltr">96.49</bdi>');
    expect(html).toContain('<bdi dir="ltr">13.51</bdi>');
    expect(html).toContain('<bdi dir="ltr">110</bdi>');
    expect(html).toContain('>Subtotal<');
  });

  it('a total-only charge (no charge line) still prints once in the breakdown', () => {
    const p = { ...V2_PAYLOAD, totals: { ...V2_PAYLOAD.totals, codFee: 500 } };
    const html = renderFiscalDocumentHtml(doc(p) as any, 'en', 'Africa/Cairo', undefined, null);
    expect(html.split('Cash on delivery fee').length - 1).toBe(1);
  });

  it('ETA line: only for a proven-not-submitted record, silent when the state is unknown', () => {
    const none = renderFiscalDocumentHtml(
      doc(V2_PAYLOAD) as any,
      'en',
      'Africa/Cairo',
      undefined,
      null
    );
    expect(none).toContain('data-eta-none');
    const unknown = renderFiscalDocumentHtml(doc(V2_PAYLOAD) as any, 'en');
    expect(unknown).not.toContain('data-eta-none');
    expect(unknown).not.toContain('No e-receipt was submitted');
    const unknownAr = renderFiscalDocumentHtml(doc(V2_PAYLOAD) as any, 'ar');
    expect(unknownAr).not.toContain('data-eta-none');
  });

  it('etaForDocument: null when proven none, undefined when the read fails', async () => {
    const { etaForDocument } = await import('@api/services/fiscal-document-eta');
    h.eta.mockResolvedValueOnce([]);
    expect(await etaForDocument(STORE, { orderId: ORDER, docType: 'receipt' })).toBeNull();
    h.eta.mockRejectedValueOnce(new Error('db down'));
    expect(await etaForDocument(STORE, { orderId: ORDER, docType: 'receipt' })).toBeUndefined();
  });

  it('escapes user text', () => {
    const p = {
      ...V2_PAYLOAD,
      buyer: { name: '<script>x</script>', addressAr: [], addressEn: [] },
    };
    expect(renderFiscalDocumentHtml(doc(p) as any, 'en')).not.toContain('<script>x');
  });

  it('never prints a non-https verification link', () => {
    const html = renderFiscalDocumentHtml(doc(V2_PAYLOAD) as any, 'en', 'Africa/Cairo', undefined, {
      ...ETA,
      qr: 'javascript:alert(1)',
    });
    expect(html).not.toContain('javascript:');
  });
});

describe('list helpers', () => {
  it('This month starts at the Cairo month boundary, not the UTC one', () => {
    // 2026-11-30 22:30 UTC is already 2026-12-01 00:30 in Cairo (UTC+2): the month is December
    expect(defaultPeriod(new Date('2026-11-30T22:30:00Z')).from.toISOString()).toBe(
      '2026-11-30T22:00:00.000Z'
    );
    // summer time (UTC+3): 2026-07-31 21:30 UTC is 2026-08-01 00:30 in Cairo
    expect(defaultPeriod(new Date('2026-07-31T21:30:00Z')).from.toISOString()).toBe(
      '2026-07-31T21:00:00.000Z'
    );
    // an ordinary mid-month day
    expect(defaultPeriod(new Date('2026-03-15T12:00:00Z')).from.toISOString()).toBe(
      '2026-02-28T22:00:00.000Z'
    );
  });

  it('when the order / ETA lookup fails the rows say the status is not known', async () => {
    h.db.fiscalDocument.findMany.mockResolvedValueOnce([
      {
        id: 'd1',
        storeId: STORE,
        orderId: 'o1',
        docType: 'receipt',
        number: 'R-1',
        status: 'issued',
        issuedAt: new Date('2026-12-01T10:00:00Z'),
        currency: 'EGP',
        netAmount: 1,
        vatAmount: 0,
        totalAmount: 1,
        vatRateBps: null,
        payload: null,
        refundRef: null,
      },
    ]);
    h.db.order.findMany.mockRejectedValueOnce(new Error('store has no live database'));
    h.db.etaReceipt.findMany.mockResolvedValueOnce([]);
    const r = await listFiscalDocuments(STORE);
    expect(r.documents[0]).toMatchObject({ etaStatus: null, etaKnown: false });
  });

  it('the list gives the `full` ETA receipt of a return of every unit to the credit note that finished the order', async () => {
    const doc = (id: string, refundRef: string, at: string) => ({
      id,
      storeId: STORE,
      orderId: 'o1',
      docType: 'credit_note',
      number: id,
      status: 'issued',
      issuedAt: new Date(at),
      currency: 'EGP',
      netAmount: 1,
      vatAmount: 0,
      totalAmount: 1,
      vatRateBps: null,
      payload: null,
      refundRef,
    });
    const early = doc('d1', 'ret-1', '2026-12-01T10:00:00Z');
    const last = doc('d2', 'ret-2', '2026-12-02T10:00:00Z');
    h.db.fiscalDocument.findMany.mockResolvedValueOnce([last, early]); // the page
    h.db.fiscalDocument.findMany.mockResolvedValueOnce([last, early]); // the order's refund documents
    h.db.order.findMany.mockResolvedValueOnce([]);
    h.db.etaReceipt.findMany.mockResolvedValueOnce([
      {
        orderId: 'o1',
        kind: 'return',
        seq: 1,
        refundKey: 'ret-1',
        status: 'accepted',
        uuid: 'u-1',
      },
      {
        orderId: 'o1',
        kind: 'return',
        seq: 2,
        refundKey: 'full',
        status: 'accepted',
        uuid: 'u-full',
      },
    ]);
    const r = await listFiscalDocuments(STORE);
    const by = Object.fromEntries(r.documents.map(d => [d.id, d]));
    expect(by.d2).toMatchObject({ etaStatus: 'accepted', etaUuid: 'u-full' });
    expect(by.d1).toMatchObject({ etaUuid: 'u-1' });
  });

  it('masks contacts', () => {
    expect(maskContact(PHONE)).toBe('•••••678');
    expect(maskContact('mona@example.test')).toBe('m•••@example.test');
    expect(maskContact(undefined)).toBeNull();
  });

  it('matches refund documents to their return receipt only', () => {
    const rs = [
      { kind: 'sale', seq: 1, refundKey: null },
      { kind: 'return', seq: 1, refundKey: 'full' },
      { kind: 'return', seq: 1, refundKey: 'ret-1' },
    ];
    expect(pickEtaReceipt({ docType: 'tax_invoice' }, rs)).toBe(rs[0]);
    expect(pickEtaReceipt({ docType: 'credit_note', refundRef: 'ret-1' }, rs)).toBe(rs[2]);
    expect(pickEtaReceipt({ docType: 'credit_note', refundRef: 'order:o:full' }, rs)).toBe(rs[1]);
    expect(pickEtaReceipt({ docType: 'refund_receipt', refundRef: 'zzz' }, rs)).toBeNull();
  });

  it('a return of every unit (cash, store credit, manual): its document carries the return id, the ETA receipt is keyed `full`', () => {
    const rs = [
      { kind: 'sale', seq: 1, refundKey: null },
      { kind: 'return', seq: 1, refundKey: 'ret-1' },
      { kind: 'return', seq: 2, refundKey: 'full' },
    ];
    // the document that finished the order takes the `full` receipt; an earlier partial return keeps its own
    const last = { docType: 'credit_note', refundRef: 'ret-2' };
    expect(pickEtaReceipt(last, rs, { latestRefundDoc: true })).toBe(rs[2]);
    expect(pickEtaReceipt(last, rs, { latestRefundDoc: false })).toBeNull();
    expect(pickEtaReceipt(last, rs)).toBeNull();
    expect(
      pickEtaReceipt({ docType: 'credit_note', refundRef: 'ret-1' }, rs, { latestRefundDoc: true })
    ).toBe(rs[1]);
    // no `full` receipt exists: nothing to fall back to
    expect(pickEtaReceipt(last, rs.slice(0, 2), { latestRefundDoc: true })).toBeNull();
  });

  it('pages in memory with a keyset cursor and filters', async () => {
    h.db.order.findMany.mockResolvedValue([]);
    h.db.etaReceipt.findMany.mockResolvedValue([]);
    const mk = (i: number, docType = 'receipt') => ({
      id: `00000000-0000-4000-8000-00000000000${i}`,
      orderId: null,
      docType,
      number: `RCT-00000${i}`,
      status: 'issued',
      issuedAt: new Date(Date.UTC(2026, 10, i)),
      cancelledAt: null,
      originalNumber: null,
      netAmount: 1,
      vatAmount: 0,
      totalAmount: 1,
      currency: 'EGP',
      payload: { orderNumber: `ORD-${i}` },
    });
    const all = [mk(1), mk(2), mk(3, 'credit_note'), mk(4), mk(5)];
    const p1 = await pageFiscalRows(STORE, all, { limit: 2 });
    expect(p1.documents.map(d => d.id)).toEqual([
      '00000000-0000-4000-8000-000000000005',
      '00000000-0000-4000-8000-000000000004',
    ]);
    const p2 = await pageFiscalRows(STORE, all, { limit: 2, cursor: p1.nextCursor! });
    expect(p2.documents.map(d => d.id)).toEqual([
      '00000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000002',
    ]);
    // the row the cursor points at is gone (e.g. retention purge): the list continues from its POSITION, not page one
    const without = all.filter(r => r.id !== p1.documents[1].id);
    const p2b = await pageFiscalRows(STORE, without, { limit: 2, cursor: p1.nextCursor! });
    expect(p2b.documents.map(d => d.id)).toEqual(p2.documents.map(d => d.id));
    expect(p2b.documents.map(d => d.id)).not.toContain(p1.documents[0].id);
    const only = await pageFiscalRows(STORE, all, { docType: 'credit_note' });
    expect(only.documents.map(d => d.id)).toEqual(['00000000-0000-4000-8000-000000000003']);
    const range = await pageFiscalRows(STORE, all, {
      from: new Date(Date.UTC(2026, 10, 2)),
      to: new Date(Date.UTC(2026, 10, 4)),
    });
    expect(range.documents.map(d => d.id)).toEqual([
      '00000000-0000-4000-8000-000000000004',
      '00000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000002',
    ]);
    const byOrder = await pageFiscalRows(STORE, all, { q: 'ord-4' });
    expect(byOrder.documents.map(d => d.id)).toEqual(['00000000-0000-4000-8000-000000000004']);
  });
});

describe('super-admin archive endpoints', () => {
  const app = express();
  app.use('/admin', fiscalArchiveRoutes);
  app.use((err: any, _req: any, res: any, _next: any) =>
    res.status(err.statusCode ?? err.status ?? 500).json({ error: String(err.message) })
  );

  const row = {
    id: '33333333-3333-4333-8333-333333333333',
    orderId: ORDER,
    docType: 'receipt',
    number: 'RCT-000007',
    status: 'issued',
    issuedAt: new Date('2026-11-02T09:00:00Z'),
    cancelledAt: null,
    originalNumber: null,
    netAmount: 1000,
    vatAmount: 140,
    totalAmount: 1140,
    currency: 'EGP',
    refundRef: null,
    payload: { orderNumber: 'ORD-9001', paymentMethod: 'cod', paymentStatus: null },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    h.db.order.findMany.mockResolvedValue([
      {
        id: ORDER,
        paymentStatus: 'paid',
        shippingAddress: {
          firstName: 'Mona',
          lastName: 'Adel',
          phone: PHONE,
          email: 'mona@example.test',
        },
      },
    ]);
    h.db.etaReceipt.findMany.mockResolvedValue([
      {
        orderId: ORDER,
        kind: 'sale',
        seq: 1,
        refundKey: null,
        status: 'accepted',
        uuid: 'uuid-xyz',
      },
    ]);
  });

  it('lists documents with customer, payment, ETA, filters passed to the DB and a keyset cursor', async () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({
      ...row,
      id: `00000000-0000-4000-8000-00000000000${i}`,
    }));
    h.db.fiscalDocument.findMany.mockResolvedValue(rows);
    const res = await request(app).get(
      `/admin/fiscal-archive/${STORE}?limit=2&docType=receipt&q=rct-7&from=2026-11-01T00:00:00.000Z&to=2026-11-30T23:59:59.999Z&cursor=2026-11-02T09:00:00.000Z_44444444-4444-4444-8444-444444444444`
    );
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.documents).toHaveLength(2);
    expect(d.nextCursor).toBe(`2026-11-02T09:00:00.000Z_${rows[1].id}`);
    expect(d.documents[0]).toMatchObject({
      customerName: 'Mona Adel',
      contactMasked: '•••••678',
      paymentMethod: 'cod',
      paymentStatus: 'paid',
      etaStatus: 'accepted',
      etaUuid: 'uuid-xyz',
      currency: 'EGP',
      orderNumber: 'ORD-9001',
    });
    const body = JSON.stringify(res.body);
    expect(body).not.toContain(PHONE);
    expect(body).not.toContain('mona@example.test');
    const args = h.db.fiscalDocument.findMany.mock.calls[0][0];
    expect(args.take).toBe(3);
    // keyset position, not a row reference: no Prisma cursor, no skip
    expect('cursor' in args).toBe(false);
    expect('skip' in args).toBe(false);
    expect(args.where.AND[0].OR).toEqual([
      { issuedAt: { lt: new Date('2026-11-02T09:00:00.000Z') } },
      {
        issuedAt: new Date('2026-11-02T09:00:00.000Z'),
        id: { lt: '44444444-4444-4444-8444-444444444444' },
      },
    ]);
    expect(args.orderBy).toEqual([{ issuedAt: 'desc' }, { id: 'desc' }]);
    expect(args.where.docType).toBe('receipt');
    expect(args.where.issuedAt.gte).toBeInstanceOf(Date);
    expect(args.where.issuedAt.lte).toBeInstanceOf(Date);
    expect(args.where.OR[0]).toEqual({ number: { contains: 'RCT-7' } });
    expect(args.select.payload).toBe(true);
    expect(args.select.id).toBe(true);
  });

  it('adds the store card to a list call with summary=1', async () => {
    h.db.fiscalDocument.findMany.mockResolvedValue([row]);
    h.db.fiscalDocument.count.mockResolvedValue(1);
    h.db.fiscalDocument.findFirst.mockResolvedValue(null);
    h.db.fiscalDocument.aggregate.mockResolvedValue({
      _sum: { netAmount: null, vatAmount: null, totalAmount: null },
      _count: { _all: 0 },
    });
    h.db.storeTaxProfile.findFirst.mockResolvedValue(null);
    h.db.etaConnection.findFirst.mockResolvedValue(null);
    const res = await request(app).get(`/admin/fiscal-archive/${STORE}?limit=1&summary=1`);
    expect(res.body.data.summary).toMatchObject({
      trnPresent: false,
      etaConnected: false,
      period: { gross: 0, count: 0 },
    });
    const plain = await request(app).get(`/admin/fiscal-archive/${STORE}`);
    expect('summary' in plain.body.data).toBe(false);
  });

  describe('a deleted store on the D1 hub path (retention)', () => {
    const mk = (i: number, docType = 'receipt') => ({
      id: `00000000-0000-4000-8000-00000000000${i}`,
      storeId: STORE,
      orderId: null,
      docType,
      number: `RCT-00000${i}`,
      status: 'issued',
      issuedAt: new Date(Date.UTC(2026, 10, i)),
      cancelledAt: null,
      originalNumber: null,
      currency: 'EGP',
      netAmount: 1,
      vatAmount: 0,
      totalAmount: 1,
      vatRateBps: null,
      sellerTrn: null,
      payload: { orderNumber: `ORD-${i}` },
      retainUntil: new Date('2033-01-01'),
    });
    const gone = () => Object.assign(new Error('store has no live database'), { status: 404 });

    it('a live store is unchanged: no definer call when the live page has rows', async () => {
      vi.mocked(fiscalArchive).mockClear();
      h.db.fiscalDocument.findMany.mockResolvedValue([{ ...mk(1), refundRef: null }]);
      const r = await request(app).get(`/admin/fiscal-archive/${STORE}`);
      expect(r.body.data.documents).toHaveLength(1);
      expect(fiscalArchive).not.toHaveBeenCalled();
    });

    it('a deleted store is read from the platform archive (FISCAL-ARCHIVE-1), filters apply, its store card is null', async () => {
      h.hubStores.mockResolvedValueOnce([]); // no directory row any more
      h.bucket.mockReturnValueOnce({});
      h.load.mockResolvedValueOnce({
        documents: [mk(1), mk(2, 'credit_note')],
        manifest: {
          exportedAt: '2026-12-01T00:00:00Z',
          retainUntilMax: '2033-01-01',
          sha256: 'abc',
        },
      });
      const r = await request(app).get(`/admin/fiscal-archive/${STORE}?summary=1&docType=receipt`);
      expect(r.status).toBe(200);
      expect(r.body.data.documents.map((d: any) => d.number)).toEqual(['RCT-000001']);
      expect(r.body.data.archive.sha256).toBe('abc');
      expect(r.body.data.summary).toBeNull();
      expect(h.db.fiscalDocument.findMany).not.toHaveBeenCalled();
    });

    it('a store whose live database is gone and that has no R2 archive still lists its retained hub rows (7-year retention)', async () => {
      h.db.fiscalDocument.findMany.mockRejectedValue(gone());
      h.hubRows.mockResolvedValueOnce([mk(1), mk(2)]);
      const r = await request(app).get(`/admin/fiscal-archive/${STORE}`);
      expect(r.status).toBe(200);
      expect(r.body.data.documents.map((d: any) => d.number)).toEqual(['RCT-000002', 'RCT-000001']);
      expect(h.hubRows).toHaveBeenCalledWith(STORE);
    });

    it('a cursor that is not ours is refused with 400, never a silent restart at page one', async () => {
      const r = await request(app).get(`/admin/fiscal-archive/${STORE}?cursor=garbage`);
      expect(r.status).toBe(400);
    });

    it('the store card of a deleted store is null, not an error', async () => {
      h.db.fiscalDocument.count.mockRejectedValue(gone());
      h.db.fiscalDocument.findMany.mockResolvedValue([]);
      vi.mocked(fiscalArchive).mockResolvedValue([]);
      const r = await request(app).get(`/admin/fiscal-archive/${STORE}?summary=1`);
      expect(r.status).toBe(200);
      expect(r.body.data.summary).toBeNull();
    });
  });

  it('every archive route is registered once (the backfill route was pasted twice by a merge)', () => {
    const seen = new Map<string, number>();
    for (const layer of (fiscalArchiveRoutes as any).stack) {
      const r = layer.route;
      if (!r) continue;
      for (const m of Object.keys(r.methods)) {
        const k = `${m} ${r.path}`;
        seen.set(k, (seen.get(k) ?? 0) + 1);
      }
    }
    expect(seen.get('post /fiscal-archive/:storeId/backfill')).toBe(1);
    expect([...seen].filter(([, n]) => n > 1)).toEqual([]);
  });

  it('never uses an offset when there is no cursor', async () => {
    h.db.fiscalDocument.findMany.mockResolvedValue([row]);
    await request(app).get(`/admin/fiscal-archive/${STORE}`);
    const args = h.db.fiscalDocument.findMany.mock.calls[0][0];
    expect('skip' in args).toBe(false);
  });

  // The viewer looked for the document among the 5000 newest of the store: an older one answered "not found".
  it('opens one document by its own id, however many newer ones the store has', async () => {
    h.hubRows.mockResolvedValue([]); // not among the rows a list would give
    h.db.fiscalDocument.findFirst.mockImplementation(async (a: any) =>
      a.where.id === row.id && a.where.storeId === STORE
        ? { ...row, storeId: STORE, orderId: null, payload: V2_PAYLOAD }
        : null
    );
    const ok = await request(app).get(`/admin/fiscal-archive/${STORE}/${row.id}/html?locale=en`);
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('RCT-000007');
    const other = '44444444-4444-4444-8444-444444444444';
    expect((await request(app).get(`/admin/fiscal-archive/${STORE}/${other}/html`)).status).toBe(
      404
    );
  });

  it('the retained rows of a store are read to the end, in pages', async () => {
    const { fiscalArchiveHub } = await vi.importActual<
      typeof import('@api/lib/fiscal-archive-hub')
    >('@api/lib/fiscal-archive-hub');
    const all = Array.from({ length: 5003 }, (_, i) => ({
      ...row,
      id: `doc-${String(i).padStart(5, '0')}`,
    }));
    h.db.fiscalDocument.findMany.mockImplementation(async (a: any) =>
      all.filter(r => r.id > (a.where.id?.gt ?? '')).slice(0, a.take)
    );
    const got = await fiscalArchiveHub(STORE);
    expect(got.length).toBe(5003);
    expect(new Set(got.map(r => r.id)).size).toBe(5003);
  });

  it('counts a store that did not answer, so the screen can say the list is not complete', async () => {
    h.db.fiscalDocument.count.mockRejectedValue(new Error('store is down'));
    const r = await request(app).get('/admin/fiscal-archive');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ stores: [], unreadable: 1, nextCursor: null });
  });

  it('counts a live store whose totals did not load, and keeps it on the list as live', async () => {
    h.db.fiscalDocument.count.mockResolvedValue(12);
    h.db.fiscalDocument.findFirst.mockResolvedValue({ issuedAt: new Date(), number: 'INV-12' });
    h.db.fiscalDocument.aggregate.mockRejectedValueOnce(new Error('totals are down'));
    const r = await request(app).get('/admin/fiscal-archive');
    expect(r.status).toBe(200);
    expect(r.body.data.unreadable).toBe(1);
    expect(r.body.data.stores).toHaveLength(1);
    expect(r.body.data.stores[0]).toMatchObject({
      storeId: STORE,
      documentCount: 12,
      storeExists: true,
      summary: null,
    });
  });

  it('a live store with no documents of its own but an archive stays on the list, marked as live', async () => {
    h.db.fiscalDocument.count.mockResolvedValue(0);
    h.db.fiscalDocument.findFirst.mockResolvedValue(null);
    h.bucket.mockReturnValueOnce({});
    h.archived.mockReturnValueOnce([
      {
        storeId: STORE,
        storeName: 'Pecan Bee',
        documentCount: 7,
        lastIssuedAt: null,
        storeExists: false,
      },
    ]);
    // on a later page too: the archive is matched with the stores of every page
    const r = await request(app).get(`/admin/fiscal-archive?cursor=1700000000000_${STORE}`);
    expect(r.body.data.stores).toHaveLength(1);
    expect(r.body.data.stores[0]).toMatchObject({
      storeId: STORE,
      documentCount: 7,
      storeExists: true,
    });
  });

  it('gives the stores in pages, and names a live store on a later page as live, not as deleted', async () => {
    const LATER = '55555555-5555-4555-8555-555555555555';
    const GONE = '66666666-6666-4666-8666-666666666666';
    const archived = (storeId: string) => ({
      storeId,
      storeName: 'Old',
      documentCount: 1,
      lastIssuedAt: null,
      storeExists: false,
    });
    h.db.fiscalDocument.count.mockResolvedValue(1);
    h.db.fiscalDocument.findFirst.mockResolvedValue({ issuedAt: new Date(), number: 'INV-1' });
    h.bucket.mockReturnValueOnce({}).mockReturnValueOnce({});
    h.archived.mockReturnValue([archived(LATER), archived(GONE)]);
    h.hubStores.mockImplementation(async (ids: string[] = []) =>
      ids.filter(id => id !== GONE).map(id => ({ id, name: 'Pecan Bee' }))
    );
    const cursor = `1700000000000_${STORE}`;
    h.storePage
      .mockResolvedValueOnce({ ids: [STORE], nextCursor: cursor })
      .mockResolvedValueOnce({ ids: [LATER], nextCursor: null });

    const first = (await request(app).get('/admin/fiscal-archive')).body.data;
    const second = (await request(app).get(`/admin/fiscal-archive?cursor=${cursor}`)).body.data;
    const seen = (d: any) => d.stores.map((s: any) => [s.storeId, s.storeExists]);
    expect([seen(first), first.nextCursor]).toEqual([
      [
        [STORE, true],
        [GONE, false],
      ],
      cursor,
    ]);
    expect([seen(second), second.nextCursor]).toEqual([[[LATER, true]], null]);
    expect(h.storePage).toHaveBeenLastCalledWith(cursor);
    h.archived.mockReturnValue([]);
  });

  it('lists stores with count, last number, period totals and tax / ETA status', async () => {
    h.db.fiscalDocument.count.mockResolvedValue(12);
    h.db.fiscalDocument.findFirst.mockImplementation(async (a: any) =>
      a.where.sellerTrn
        ? { id: 'x' }
        : { issuedAt: new Date('2026-11-05T00:00:00Z'), number: 'INV-000012' }
    );
    h.db.fiscalDocument.aggregate.mockResolvedValue({
      _sum: { netAmount: 800, vatAmount: 112, totalAmount: 912 },
      _count: { _all: 3 },
    });
    h.db.storeTaxProfile.findFirst.mockResolvedValue({
      status: 'verified',
      taxRegistrationNumber: '123456789',
    });
    h.db.etaConnection.findFirst.mockResolvedValue({ enabled: true, environment: 'prod' });
    const res = await request(app).get(
      '/admin/fiscal-archive?from=2026-11-01T00:00:00.000Z&to=2026-11-30T00:00:00.000Z'
    );
    expect(res.status).toBe(200);
    const s = res.body.data.stores[0];
    expect(s).toMatchObject({ storeId: STORE, storeName: 'Pecan Bee', documentCount: 12 });
    expect(s.summary).toMatchObject({
      documentCount: 12,
      lastNumber: 'INV-000012',
      trnPresent: true,
      taxProfileStatus: 'verified',
      etaConnected: true,
      etaEnabled: true,
      etaEnvironment: 'prod',
      period: { net: 800, vat: 112, gross: 912, count: 3 },
    });
    const agg = h.db.fiscalDocument.aggregate.mock.calls[0][0];
    expect(agg.where.docType.in).toEqual(['tax_invoice', 'receipt']);
    expect(agg.where.status).toBe('issued');
    expect(agg.where.issuedAt.gte.toISOString()).toBe('2026-11-01T00:00:00.000Z');
  });
});

describe('issuing a v2 sale document', () => {
  it('stamps payload v2: ETA branch/activity/POS, per-line VAT summing to the order VAT, EGS code, payment status', async () => {
    const { FiscalDocumentService } = await import('@api/services/fiscal-document.service');
    const order = {
      id: ORDER,
      orderNumber: 'ORD-5',
      createdAt: new Date('2026-11-01T00:00:00Z'),
      currency: 'EGP',
      sellerTaxRegistrationNumber: '123456789',
      sellerTaxLegalName: 'Pecan Bee LLC',
      subtotal: 10000,
      discount: 0,
      couponDiscount: 0,
      couponCode: null,
      promotionDiscount: 0,
      loyaltyDiscount: 0,
      loyaltyPointsRedeemed: null,
      shipping: 2000,
      codFee: 0,
      extraAmount: 0,
      extraAmountNote: null,
      appliedPromotion: null,
      tax: 1680,
      taxRateBps: 1400,
      taxIncludedInPrice: false,
      taxableAmount: 12000,
      total: 13680,
      paymentStatus: 'unpaid',
      shippingAddress: { firstName: 'Mona', lastName: 'Adel' },
      billingAddress: null,
      payments: [{ provider: 'cod', method: null }],
      items: [
        {
          id: 'i1',
          productId: 'p1',
          productName: 'Honey',
          variantName: null,
          sku: 'HNY-1',
          quantity: 2,
          price: 5000,
          total: 10000,
          bundleId: null,
          product: { nameAr: 'عسل' },
        },
      ],
    };
    let created: any;
    const tx: any = {
      fiscalDocument: { findFirst: async () => null, create: async (a: any) => (created = a.data) },
      order: { findFirst: async () => order },
      store: {
        findUnique: async () => ({ name: 'Pecan Bee', address: 'Cairo', phone: null, email: null }),
      },
      $queryRaw: async () => [{ last_serial: 1 }],
    };
    // etaConnection is read through storeDb (it is DO-writable config), not through the money transaction.
    h.db.etaConnection.findFirst.mockResolvedValue({
      branchCode: 'BR-0',
      activityCode: '4719',
      posSerial: 'POS-77',
      defaultItemCode: 'EG-1-HONEY',
      address: { governate: 'Cairo' },
    });
    await FiscalDocumentService.issueSaleDocument(tx, STORE, ORDER);
    const p = created.payload;
    expect(p.version).toBe(2);
    expect(p.seller).toMatchObject({
      branchCode: 'BR-0',
      activityCode: '4719',
      posSerial: 'POS-77',
      branchAddress: { governate: 'Cairo' },
    });
    expect(p.paymentStatus).toBe('unpaid');
    expect(p.lines.reduce((n: number, l: any) => n + l.vatAmount, 0)).toBe(1680);
    expect(p.lines[0]).toMatchObject({
      internalCode: 'HNY-1',
      etaItemType: 'EGS',
      etaItemCode: 'EG-1-HONEY',
      vatRateBps: 1400,
    });
    expect(p.lines[1].etaItemCode).toBeNull(); // shipping line has no item code
  });

  it('an ETA connection read that throws never aborts the issue: the document is issued without the ETA seller fields (rule 19)', async () => {
    const { FiscalDocumentService } = await import('@api/services/fiscal-document.service');
    const order = {
      id: ORDER,
      orderNumber: 'ORD-5B',
      createdAt: new Date('2026-11-01T00:00:00Z'),
      currency: 'EGP',
      sellerTaxRegistrationNumber: '123456789',
      sellerTaxLegalName: 'Pecan Bee LLC',
      subtotal: 10000,
      discount: 0,
      couponDiscount: 0,
      couponCode: null,
      promotionDiscount: 0,
      loyaltyDiscount: 0,
      loyaltyPointsRedeemed: null,
      shipping: 2000,
      codFee: 0,
      extraAmount: 0,
      extraAmountNote: null,
      appliedPromotion: null,
      tax: 1680,
      taxRateBps: 1400,
      taxIncludedInPrice: false,
      taxableAmount: 12000,
      total: 13680,
      paymentStatus: 'unpaid',
      shippingAddress: { firstName: 'Mona', lastName: 'Adel' },
      billingAddress: null,
      payments: [{ provider: 'cod', method: null }],
      items: [
        {
          id: 'i1',
          productId: 'p1',
          productName: 'Honey',
          variantName: null,
          sku: 'HNY-1',
          quantity: 2,
          price: 5000,
          total: 10000,
          bundleId: null,
          product: { nameAr: 'عسل' },
        },
      ],
    };
    let created: any;
    const tx: any = {
      fiscalDocument: { findFirst: async () => null, create: async (a: any) => (created = a.data) },
      order: { findFirst: async () => order },
      store: {
        findUnique: async () => ({ name: 'Pecan Bee', address: 'Cairo', phone: null, email: null }),
      },
      $queryRaw: async () => [{ last_serial: 1 }],
    };
    h.db.etaConnection.findFirst.mockRejectedValue(new Error('DO unreachable'));
    await expect(FiscalDocumentService.issueSaleDocument(tx, STORE, ORDER)).resolves.toBeDefined();
    expect(created.payload.seller.branchCode).toBeUndefined();
    expect(created.payload.lines.reduce((n: number, l: any) => n + l.vatAmount, 0)).toBe(1680);
    h.db.etaConnection.findFirst.mockReset();
  });
});

describe('issuing when the line VAT split cannot be honest', () => {
  it('still issues the document, without per-line VAT, and raises a p1 alert (ids only)', async () => {
    const { FiscalDocumentService } = await import('@api/services/fiscal-document.service');
    const order = {
      id: ORDER,
      orderNumber: 'ORD-6',
      createdAt: new Date('2026-11-01T00:00:00Z'),
      currency: 'EGP',
      sellerTaxRegistrationNumber: '123456789',
      sellerTaxLegalName: 'Pecan Bee LLC',
      subtotal: 0,
      discount: 0,
      couponDiscount: 0,
      couponCode: null,
      promotionDiscount: 0,
      loyaltyDiscount: 0,
      loyaltyPointsRedeemed: null,
      shipping: 0,
      codFee: 0,
      extraAmount: 500,
      extraAmountNote: null,
      appliedPromotion: null,
      tax: 70,
      taxRateBps: 1400,
      taxIncludedInPrice: false,
      taxableAmount: 500,
      total: 570,
      paymentStatus: 'unpaid',
      shippingAddress: {},
      billingAddress: null,
      payments: [{ provider: 'cod', method: null }],
      items: [],
    };
    let created: any;
    const tx: any = {
      fiscalDocument: { findFirst: async () => null, create: async (a: any) => (created = a.data) },
      order: { findFirst: async () => order },
      store: { findUnique: async () => ({ name: 'S', address: null, phone: null, email: null }) },
      $queryRaw: async () => [{ last_serial: 1 }],
    };
    h.db.etaConnection.findFirst.mockResolvedValue(null);
    h.alert.mockClear();
    await expect(FiscalDocumentService.issueSaleDocument(tx, STORE, ORDER)).resolves.toBeDefined();
    expect(created.payload.version).toBe(2);
    for (const l of created.payload.lines) {
      expect(l.vatAmount).toBeUndefined();
      expect(l.vatRateBps).toBeUndefined();
    }
    expect(created.vatAmount).toBe(70); // the document's own VAT is untouched
    expect(h.alert).toHaveBeenCalledTimes(1);
    const a: any = h.alert.mock.calls[0][0];
    expect(a.level).toBe('p1');
    expect(a.body).toContain(ORDER);
    expect(a.body).not.toContain('Pecan');
    // and the viewer degrades to "not recorded at issue" for the per-line columns
    const html = renderFiscalDocumentHtml(doc(created.payload) as any, 'en');
    expect(html).toContain('data-not-recorded');
  });
});
