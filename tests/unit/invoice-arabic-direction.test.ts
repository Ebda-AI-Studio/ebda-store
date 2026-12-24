/**
 * Arabic reads from the right, also on the invoice: the word «طلب» comes before its number, and the currency follows the figure on
 * every amount, with the minus kept at the figure. The English invoice is unchanged.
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

const order = {
  id: 'o1',
  orderNumber: 'N-1',
  locale: 'ar',
  currency: 'EGP',
  status: 'confirmed',
  paymentStatus: 'paid',
  createdAt: new Date('2026-12-22T10:00:00Z'),
  subtotal: 45000,
  discount: 5000,
  couponCode: 'SAVE',
  couponDiscount: 5000,
  promotionDiscount: 0,
  loyaltyDiscount: 0,
  tax: 0,
  taxIncludedInPrice: false,
  shipping: 0,
  total: 40000,
  notes: null,
  shippingAddress: { firstName: 'A', lastName: 'B' },
  billingAddress: null,
  store: { name: 'Shop', theme: null, currency: 'EGP', timezone: 'Africa/Cairo' },
  customer: null,
  items: [],
  payments: [],
  appliedPromotion: null,
};

describe('the Arabic invoice reads from the right', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findFirst.mockResolvedValue(order);
  });
  const page = (locale: string) => InvoiceService.generateInvoice('s1', 'o1', locale);
  const mail = (locale: string) => InvoiceService.generateInvoiceEmail('s1', 'o1', locale);

  it('page and mail: only the order number is left to right, the word before it is not', async () => {
    expect(await page('ar')).toContain('>طلب <span dir="ltr">N-1</span></div>');
    expect(await mail('ar')).toContain('>طلب <span dir="ltr">N-1</span></div>');
    expect(await page('en')).toContain('>Order <span dir="ltr">N-1</span></div>');
  });

  it('page: an amount keeps the direction of the invoice, only its figure and minus are left to right', async () => {
    const html = await page('ar');
    expect(html).toContain('.totals .row .val { direction: rtl; }');
    expect(html).toMatch(/class="val"><span[^>]*><bdi dir="ltr">400<\/bdi>[^<]*ج\.م/);
    expect(html).toMatch(/class="val"><span[^>]*><bdi dir="ltr">−50<\/bdi>[^<]*ج\.م/);
    expect(await page('en')).not.toContain('.totals .row .val { direction: rtl; }');
  });

  it('page: the gold line of an item is plain words, no HTML tags are printed in it', async () => {
    findFirst.mockResolvedValue({
      ...order,
      items: [
        {
          id: 'i1',
          productId: 'p1',
          productName: 'Ring',
          quantity: 1,
          price: 45000,
          total: 45000,
          product: { nameAr: 'خاتم', images: [] },
          goldSnapshot: { karat: 21, weightMg: 5000, ratePerGram: 6000 },
        },
      ],
    });
    const html = await page('ar');
    const line = /data-gold-line="1">([^<]*)<\/div>/.exec(html)?.[1];
    expect(line).toContain('عيار 21');
    expect(line).toMatch(/60[^<]*ج\.م/);
    expect(html).not.toContain('&lt;');
  });

  it('mail: the same', async () => {
    const html = await mail('ar');
    expect(html).toMatch(/<bdi dir="ltr">400<\/bdi>[^<]*ج\.م/);
    expect(html).toMatch(/<bdi dir="ltr">−50<\/bdi>[^<]*ج\.م/);
    expect(html).not.toMatch(/<span dir="ltr"[^>]*>[^<]*ج\.م/);
  });
});
