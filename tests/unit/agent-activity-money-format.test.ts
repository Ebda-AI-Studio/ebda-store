/** The assistant-activity page shows money through the shared formatter with the store currency, never raw piastres (store#1434 review). */
import { describe, it, expect } from 'vitest';
import {
  MONEY_KEYS,
  isMoneyField,
  moneyText,
} from '../../apps/admin/src/app/stores/[id]/agent-activity/format';

describe('agent activity money', () => {
  it('120000 piastres is 1,200 EGP in English and Arabic', () => {
    expect(moneyText(120000, 'EGP', 'en')).toBe('EGP 1,200');
    expect(moneyText(120000, 'EGP', 'ar')).toContain('1,200');
    expect(moneyText(120000, 'EGP', 'ar')).toMatch(/ج\.م/);
    expect(moneyText(120050, 'EGP', 'en')).toBe('EGP 1,200.50');
  });
  it('a non-number is not formatted', () => {
    expect(moneyText('x', 'EGP', 'en')).toBe('');
    expect(moneyText(null, 'EGP', 'en')).toBe('');
  });
  it('every money field of the adapters is a money key, including a cancelled order total and the refund', () => {
    for (const k of [
      'price',
      'compareAtPrice',
      'costPrice',
      'minOrderAmount',
      'maxDiscount',
      'total',
      'refundAmount',
      'walletShare',
    ])
      expect(MONEY_KEYS.has(k), k).toBe(true);
  });
  it('a coupon value is money only for a fixed coupon', () => {
    expect(isMoneyField('value', { type: { before: 'fixed', after: 'fixed' } })).toBe(true);
    expect(isMoneyField('value', { type: { before: 'percentage', after: 'percentage' } })).toBe(
      false
    );
    expect(isMoneyField('value', {})).toBe(false);
  });
});
