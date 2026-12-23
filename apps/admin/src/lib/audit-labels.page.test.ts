/** Register 3655: named page and refund events, in both audit locales. */
import { describe, expect, it } from 'vitest';
import en from '../i18n/messages/en.json';
import ar from '../i18n/messages/ar.json';
import { auditActionLabel } from './audit-labels';

const lookup = (msgs: { audit: unknown }) => {
  const get = (key: string) =>
    key
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], msgs.audit);
  return Object.assign((key: string) => String(get(key)), {
    has: (key: string) => get(key) != null,
  });
};

describe('audit label for a deleted page', () => {
  it('en: «Deleted a page»', () => {
    expect(auditActionLabel('page.deleted', lookup(en))).toBe('Deleted a page');
  });
  it('ar: «مسح صفحة»', () => {
    expect(auditActionLabel('page.deleted', lookup(ar))).toBe('مسح صفحة');
  });
  it.each([
    ['page.saved', 'Saved a page', 'حفظ صفحة'],
    ['store.page.published', 'Published a page', 'نشر صفحة'],
    ['order.partial_refund', 'Recorded a partial order refund', 'سجّل استرداد جزئي للطلب'],
    ['order.instapay_refund_recorded', 'Recorded an InstaPay refund', 'سجّل استرداد إنستاباي'],
    ['payment.refunded', 'Refunded a payment', 'استردّ دفعة'],
  ])('names %s in English and Arabic', (action, english, arabic) => {
    expect(auditActionLabel(action, lookup(en))).toBe(english);
    expect(auditActionLabel(action, lookup(ar))).toBe(arabic);
  });
  it('an unknown key still reads as the generic label', () => {
    expect(auditActionLabel('zzz.unknown', lookup(en))).toBe(en.audit.actionOther);
  });
});
