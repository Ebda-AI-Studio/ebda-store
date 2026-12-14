import { describe, it, expect } from 'vitest';
import { formatAddressLines } from '../format';

const labels = {
  block: 'Block',
  street: 'Street',
  avenue: 'Avenue',
  house: 'House',
  building: 'Building',
  floor: 'Floor',
  apt: 'Apt',
};

describe('formatAddressLines: erased customer', () => {
  it('says the address was erased in words, never prints «anonymized: true»', () => {
    const ar = formatAddressLines({ anonymized: true } as never, labels, 'ar').join('\n');
    expect(ar).toBe('العنوان اتمسح بناءً على طلب العميل');
    expect(formatAddressLines({ anonymized: true } as never, labels, 'en').join('\n')).not.toMatch(
      /anonymized/
    );
  });
});
