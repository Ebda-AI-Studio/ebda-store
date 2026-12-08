/**
 * The language of the mails about an order: the one it was placed in, else the shopper's stored one, else the shop's default; and an
 * invoice whose subject is in the language of its body.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  customer: null as { language: string | null } | null,
  shop: 'ar',
  reads: 0,
}));
vi.mock('@api/lib/jobs/store-db', () => ({
  customersById: async (_s: string, ids: string[]) => {
    h.reads += 1;
    return new Map(h.customer ? [[ids[0], h.customer]] : []);
  },
}));
vi.mock('@api/services/notification-dispatcher.service', () => ({
  resolveShopperLocale: async (_s: string, stored: unknown) => stored ?? h.shop,
}));

import { orderMailLanguage } from '@api/lib/order-contact';
import { resolveOrderMailLanguage } from '@api/lib/order-mail-language';
import { invoiceEmailSubject } from '@api/services/email-templates/invoice-subject';

beforeEach(() => {
  h.customer = null;
  h.reads = 0;
});

describe('orderMailLanguage', () => {
  it.each([
    ['ar', 'en', 'ar'],
    ['en', 'ar', 'en'],
    [null, 'en', 'en'],
    ['fr', 'ar', 'ar'],
    [null, null, undefined],
    [null, 'fr', undefined],
  ])('order %s, shopper %s -> %s', (locale, language, expected) => {
    expect(orderMailLanguage({ locale }, { language })).toBe(expected);
  });

  it('a guest order without a language leaves it to the shop', () => {
    expect(orderMailLanguage({ locale: null }, null)).toBeUndefined();
    expect(orderMailLanguage(null)).toBeUndefined();
  });
});

describe('resolveOrderMailLanguage', () => {
  it('reads the shopper only when the order has no language', async () => {
    h.customer = { language: 'en' };
    expect(await resolveOrderMailLanguage('s', { locale: 'ar', customerId: 'u' })).toBe('ar');
    expect(h.reads).toBe(0);
    expect(await resolveOrderMailLanguage('s', { locale: null, customerId: 'u' })).toBe('en');
  });

  it('a guest, or a shopper that is gone, gets the shop default', async () => {
    expect(await resolveOrderMailLanguage('s', { locale: null, customerId: null })).toBe('ar');
    expect(h.reads).toBe(0);
    expect(await resolveOrderMailLanguage('s', { locale: null, customerId: 'gone' })).toBe('ar');
  });
});

it('the invoice subject is in the language of the mail', () => {
  expect(invoiceEmailSubject('EB-1', 'en')).toBe('Invoice EB-1');
  expect(invoiceEmailSubject('EB-1', 'ar')).toBe('فاتورة الطلب EB-1');
});
