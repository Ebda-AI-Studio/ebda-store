/**
 * B2B Task 8: the printable invoice shows the price label and the struck list price from the line's PERSISTED snapshot, and an order
 * placed before B2B renders exactly as before. Ported from tests/integration/b2b-invoice-analytics.test.ts (Postgres, M11 register
 * row 1083) onto the invoice repo mock the other invoice unit tests use; the pure label helpers are in b2b-price-labels.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';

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
const { InvoiceService } = await import('@api/services/invoice.service');

const item = (over: Record<string, unknown>) => ({
  id: 'i1',
  productId: 'p1',
  productName: 'Tea',
  quantity: 12,
  price: 10000,
  total: 120000,
  product: null,
  variantName: null,
  variantNameAr: null,
  sku: null,
  personalisation: null,
  goldSnapshot: null,
  ...over,
});
const order = (items: unknown[]) => ({
  id: 'o1',
  orderNumber: 'ORD-B2B-1',
  locale: 'en',
  currency: 'EGP',
  status: 'delivered',
  paymentStatus: 'paid',
  createdAt: new Date('2026-10-07T10:00:00Z'),
  subtotal: 96000,
  discount: 0,
  couponCode: null,
  couponDiscount: 0,
  promotionDiscount: 0,
  loyaltyDiscount: 0,
  loyaltyPointsRedeemed: null,
  tax: 0,
  taxIncludedInPrice: false,
  sellerTaxRegistrationNumber: null,
  sellerTaxLegalName: null,
  taxRateBps: null,
  shipping: 0,
  total: 96000,
  notes: null,
  shippingAddress: { firstName: 'A', lastName: 'B' },
  billingAddress: null,
  store: {
    name: 'Shop',
    email: null,
    phone: null,
    address: null,
    logo: null,
    theme: null,
    currency: 'EGP',
    timezone: 'Africa/Cairo',
    settings: {},
  },
  customer: null,
  items,
  payments: [],
  appliedPromotion: null,
});
const html = async (items: unknown[], locale: 'en' | 'ar') => {
  findFirst.mockResolvedValue(order(items));
  return InvoiceService.generateInvoice('s1', 'o1', locale);
};
const PUBLIC_BREAK = item({
  price: 8000,
  total: 96000,
  listPrice: 10000,
  priceSource: 'tier',
  priceTierMinQty: 10,
});
const GROUP_TIER = item({
  price: 7000,
  total: 84000,
  listPrice: 10000,
  priceSource: 'tier',
  priceTierMinQty: 10,
  priceGroupApplied: true,
});

describe('invoice price labels from the persisted line snapshot', () => {
  it('a public quantity break reads "Quantity price" (en and ar), never "Wholesale price", and strikes the list price', async () => {
    const en = await html([PUBLIC_BREAK], 'en');
    expect(en).toContain('Quantity price, 10+ units');
    expect(en).not.toContain('Wholesale price');
    expect(en).toContain('list-price');
    expect(await html([PUBLIC_BREAK], 'ar')).toContain('سعر الكمية، 10+ وحدة');
  });

  it('the buyer\'s group tier reads "Wholesale price" (en and ar)', async () => {
    expect(await html([GROUP_TIER], 'en')).toContain('Wholesale price, 10+ units');
    expect(await html([GROUP_TIER], 'ar')).toContain('سعر الجملة، 10+ وحدة');
  });

  it('an order placed before B2B renders with no label and no struck price', async () => {
    const out = await html([item({})], 'en');
    expect(out).not.toContain('data-price-label');
    expect(out).not.toContain('list-price');
  });
});
