/**
 * An order's `notes` holds the shopper's delivery line AND lines a shopper must never read (the merchant's own text, the
 * system's cancel and delivery-exception lines). Every shopper-facing output shows the delivery line at most.
 * Mutation proof: print `order.notes` in either invoice renderer, or stop dropping it in `redactOrderForCustomer`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
import { redactOrderForCustomer } from '../../apps/api/src/services/gold-rate/public';

const INTERNAL = [
  'call twice, refused the last parcel',
  '[auto-cancelled: InstaPay confirmation window expired]',
];
const NOTES = ['Delivery: Fri 23 Oct, Evening (6:00 PM–8:00 PM)', ...INTERNAL].join('\n');

function order(notes: string) {
  return {
    id: 'o1',
    orderNumber: 'N-1',
    locale: 'en',
    currency: 'EGP',
    status: 'delivered',
    paymentStatus: 'paid',
    createdAt: new Date('2026-09-30T10:00:00Z'),
    subtotal: 5000,
    discount: 0,
    couponCode: null,
    couponDiscount: 0,
    promotionDiscount: 0,
    loyaltyDiscount: 0,
    loyaltyPointsRedeemed: null,
    tax: 0,
    taxIncludedInPrice: false,
    shipping: 500,
    total: 5500,
    notes,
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
    },
    customer: null,
    items: [],
    payments: [],
    appliedPromotion: null,
  };
}

const RENDERERS = {
  page: () => InvoiceService.generateInvoice('s1', 'o1', 'en'),
  email: () => InvoiceService.generateInvoiceEmail('s1', 'o1', 'en'),
};

beforeEach(() => findFirst.mockReset());

describe.each(Object.entries(RENDERERS))('the invoice %s', (_name, render) => {
  it('prints the delivery line and no other line of the notes', async () => {
    findFirst.mockResolvedValue(order(NOTES));
    const html = await render();
    expect(html).toContain('Fri 23 Oct, Evening');
    for (const line of INTERNAL) expect(html).not.toContain(line);
  });

  it('prints no notes block for an order whose notes have no delivery line', async () => {
    findFirst.mockResolvedValue(order(INTERNAL.join('\n')));
    const html = await render();
    for (const line of INTERNAL) expect(html).not.toContain(line);
    expect(html).not.toContain('Order notes');
  });

  it("prints the shopper's own note, escaped, and still no internal line", async () => {
    findFirst.mockResolvedValue({ ...order(NOTES), customerNotes: 'ring twice <b>please</b>' });
    const html = await render();
    expect(html).toContain('Order notes');
    expect(html).toContain('ring twice &lt;b&gt;please&lt;/b&gt;');
    expect(html).not.toMatch(/<(p|div)style/);
    for (const line of INTERNAL) expect(html).not.toContain(line);
  });
});

describe('a customer order read', () => {
  it('carries no notes, with or without items', () => {
    for (const o of [
      { id: 'o1', notes: NOTES, items: [] },
      { id: 'o1', notes: NOTES },
    ])
      expect('notes' in redactOrderForCustomer(o)).toBe(false);
  });
});
