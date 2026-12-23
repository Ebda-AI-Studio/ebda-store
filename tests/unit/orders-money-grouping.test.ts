/** Register 3795: the orders app groups thousands in totals. */
import { describe, expect, it } from 'vitest';
import { formatMoney } from '../../apps/orders/src/lib/format';

describe('orders app formatMoney', () => {
  it('separates thousands and keeps the decimals', () => {
    expect(formatMoney(466000, 'EGP')).toBe('4,660.00 EGP');
    expect(formatMoney(123456789, 'EGP')).toBe('1,234,567.89 EGP');
    expect(formatMoney(99900, 'EGP')).toBe('999.00 EGP');
    expect(formatMoney(-466000, 'EGP')).toBe('-4,660.00 EGP');
  });
});
