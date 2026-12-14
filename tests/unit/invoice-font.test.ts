/**
 * The Arabic invoice prints in our own font files: nothing is asked from Google, the module holds exactly the files the
 * storefront serves, and the font never enters the invoice MAIL (Gmail cuts a mail at about 100 KB).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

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

const ROOT = join(__dirname, '../..');
const FONTS = join(ROOT, 'apps/web/public/fonts/look');

const ORDER = {
  id: 'o1',
  orderNumber: 'ORD-T5JK9Q-AB3XY',
  locale: 'ar',
  currency: 'EGP',
  status: 'delivered',
  paymentStatus: 'paid',
  createdAt: new Date('2026-10-07T10:00:00Z'),
  subtotal: 10000,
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
  shipping: 500,
  total: 10500,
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
  items: [],
  payments: [],
  appliedPromotion: null,
};
const invoice = (locale: string) => {
  findFirst.mockResolvedValue(ORDER);
  return InvoiceService.generateInvoice('s1', 'o1', locale);
};

/** The Noto Sans Arabic files in the order of the storefront's own font list. */
const files = [
  ...new Set(
    [
      ...readFileSync(join(ROOT, 'apps/web/src/lib/look-font-faces.generated.ts'), 'utf8').matchAll(
        /font-family: 'Noto Sans Arabic'.*?\/fonts\/look\/([\w-]+\.woff2)/g
      ),
    ].map(m => m[1])
  ),
];

describe('the font of the Arabic invoice', () => {
  it('is our own woff2 files, byte for byte, for every weight the page uses', async () => {
    expect(files).toHaveLength(3);
    const html = await invoice('ar');
    const embedded = [...html.matchAll(/url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\)/g)];
    expect(embedded).toHaveLength(3);
    embedded.forEach((m, i) => {
      expect(Buffer.from(m[1], 'base64').equals(readFileSync(join(FONTS, files[i])))).toBe(true);
    });
    expect(html.match(/font-weight: 100 900;/g)).toHaveLength(3);
    expect(html).toContain('font-family: "Noto Sans Arabic"');
  });

  it('asks nothing from another host, in both languages', async () => {
    for (const locale of ['ar', 'en']) {
      const html = await invoice(locale);
      expect(html).not.toMatch(/googleapis|gstatic/);
      expect(html).not.toMatch(/<link\b/);
      expect(html).not.toMatch(/url\(\s*['"]?https?:/);
    }
  });

  it('is not in the English invoice and never in the mail', async () => {
    expect(await invoice('en')).not.toContain('@font-face');
    findFirst.mockResolvedValue(ORDER);
    const mail = await InvoiceService.generateInvoiceEmail('s1', 'o1', 'ar');
    expect(mail).toContain('ORD-T5JK9Q-AB3XY');
    expect(mail).not.toMatch(/@font-face|data:font|base64/);
    expect(Buffer.byteLength(mail)).toBeLessThan(40_000);
  });

  it('is loaded on use, not bundled: the loader names the module through a variable', () => {
    const src = readFileSync(join(ROOT, 'apps/api/src/lib/invoice-font.ts'), 'utf8');
    expect(src).not.toMatch(/^import .*invoice-font\.mjs/m);
    expect(src).toContain('await import(/* @vite-ignore */ spec)');
  });

  it('a font that does not load costs the look, never the invoice', async () => {
    vi.resetModules();
    vi.doMock('../../apps/api/src/cf/modules/invoice-font.mjs', () => {
      throw new Error('No such module');
    });
    const { invoiceFontCss } = await import('@api/lib/invoice-font');
    expect(await invoiceFontCss()).toBe('');
    vi.doUnmock('../../apps/api/src/cf/modules/invoice-font.mjs');
  });
});
