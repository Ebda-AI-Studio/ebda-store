/**
 * The payment line of the invoice, on the page and in the mail: words, never the stored codes ("cod (bank_transfer)"), and a
 * payment the merchant recorded by hand is named as it was made, never as cash on delivery.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const findFirst = vi.fn();
vi.mock('@ebda/database', () => ({
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn((await import('./helpers/invoice-repo-mock')).platformTx()),
  prisma: {
    fiscalDocument: { findMany: async () => [] },
    order: { findFirst: (...a: unknown[]) => findFirst(...a) },
  },
}));
vi.mock('@api/lib/repo-factory', async () =>
  (await import('./helpers/invoice-repo-mock')).repoFactoryMock()
);
vi.mock('@api/lib/jobs/store-db', async () =>
  (await import('./helpers/invoice-repo-mock')).storeDbMock()
);

import { InvoiceService } from '@api/services/invoice.service';

const order = (payment: Record<string, unknown>) => ({
  id: 'o1',
  orderNumber: 'N-1',
  locale: 'ar',
  currency: 'EGP',
  status: 'confirmed',
  paymentStatus: 'paid',
  createdAt: new Date('2026-12-22T10:00:00Z'),
  subtotal: 5000,
  discount: 0,
  couponDiscount: 0,
  promotionDiscount: 0,
  loyaltyDiscount: 0,
  tax: 0,
  taxIncludedInPrice: false,
  shipping: 0,
  total: 5000,
  notes: null,
  shippingAddress: { firstName: 'A', lastName: 'B' },
  billingAddress: null,
  store: { name: 'Shop', theme: null, currency: 'EGP', timezone: 'Africa/Cairo' },
  customer: null,
  items: [],
  payments: [payment],
  appliedPromotion: null,
});

/** The text of the payment line: from its label to the end of its block. */
const line = (html: string, label: string) => {
  const from = html.indexOf(`<strong>${label}:</strong>`);
  const block = html.slice(from, html.slice(from).search(/<\/(div|p)>/) + from);
  // what stands between the tags, joined
  return [...block.matchAll(/>([^<]*)/g)]
    .map(m => m[1])
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
};

describe('the payment line of an invoice', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['cod', 'bank_transfer', 'طريقة الدفع: تحويل بنكي', 'Payment: Bank transfer'],
    ['cod', 'cash', 'طريقة الدفع: كاش', 'Payment: Cash'],
    ['cod', 'cod', 'طريقة الدفع: الدفع عند الاستلام', 'Payment: Cash on delivery'],
    ['cod', null, 'طريقة الدفع: الدفع عند الاستلام', 'Payment: Cash on delivery'],
    ['instapay', 'instapay', 'طريقة الدفع: إنستاباي', 'Payment: InstaPay'],
    ['paymob', 'card', 'طريقة الدفع: باي موب (بطاقة)', 'Payment: Paymob (Card)'],
    ['paymob', 'SOME_NEW_CODE', 'طريقة الدفع: باي موب', 'Payment: Paymob'],
  ])('%s / %s', async (provider, method, ar, en) => {
    findFirst.mockResolvedValue(order({ provider, method, transactionId: null }));
    expect(line(await InvoiceService.generateInvoice('s1', 'o1', 'ar'), 'طريقة الدفع')).toBe(ar);
    expect(line(await InvoiceService.generateInvoice('s1', 'o1', 'en'), 'Payment')).toBe(en);
    const mail = async (locale: string) => {
      const m: unknown = await InvoiceService.generateInvoiceEmail('s1', 'o1', locale);
      return typeof m === 'string' ? m : (m as { html: string }).html;
    };
    expect(line(await mail('ar'), 'طريقة الدفع')).toBe(ar);
    expect(line(await mail('en'), 'Payment')).toBe(en);
  });
});
