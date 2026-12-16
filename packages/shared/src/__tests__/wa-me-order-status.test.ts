import { describe, expect, it } from 'vitest';
import { buildOrderStatusMessage } from '../whatsapp/wa-me-messages';

describe('the order message the owner sends by hand (register row 3252)', () => {
  const base = { orderNumber: 'ORD-1', status: 'confirmed', storeName: 'Souq' };

  it('carries the shopper status link in Arabic and English when there is one', () => {
    const url = 'https://souq.myebda.com/o/abc.def';
    expect(buildOrderStatusMessage({ ...base, locale: 'ar', statusUrl: url })).toContain(
      `تابع طلبك من هنا:\n${url}`
    );
    expect(buildOrderStatusMessage({ ...base, locale: 'en', statusUrl: url })).toContain(
      `Follow your order here:\n${url}`
    );
  });

  it('is the old one-line text when there is no link (cancelled order, no secret)', () => {
    expect(buildOrderStatusMessage({ ...base, locale: 'en' })).toBe(
      'Hello, this is Souq. Your order #ORD-1 is confirmed.'
    );
    expect(buildOrderStatusMessage({ ...base, locale: 'en', statusUrl: '  ' })).not.toContain(
      'http'
    );
  });
});
