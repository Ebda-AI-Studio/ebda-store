import { describe, it, expect } from 'vitest';
import { formatAddressLines } from './format';

const labels = {
  block: 'قطعة',
  street: 'شارع',
  avenue: 'جادة',
  house: 'منزل',
  building: 'مبنى',
  floor: 'طابق',
  apt: 'شقة',
};

describe('formatAddressLines: an erased customer (register 3316)', () => {
  it('ar: says the data was erased in Egyptian Arabic, never the raw key', () => {
    const lines = formatAddressLines({ anonymized: true } as never, labels, 'ar');
    expect(lines).toEqual(['بيانات العميل اتمسحت بناءً على طلبه.']);
    expect(lines.join(' ')).not.toContain('anonymized');
  });
  it('en: a sentence too', () => {
    const lines = formatAddressLines({ anonymized: true } as never, undefined, 'en');
    expect(lines).toEqual(["This customer's data was erased at their request."]);
  });
  it('a normal address is unchanged', () => {
    expect(
      formatAddressLines({ country: 'Egypt', governorateAr: 'القاهرة' } as never, labels, 'ar')[0]
    ).toBe('مصر - القاهرة');
  });
});

describe('formatAddressLines (QA-D2)', () => {
  it('uses مصر, and does not double the street label', () => {
    const lines = formatAddressLines(
      {
        country: 'Egypt',
        governorateAr: 'القاهرة',
        street: 'شارع الاختبار',
        building: '4',
      } as never,
      labels,
      'ar'
    );
    expect(lines[0]).toBe('مصر - القاهرة');
    expect(lines.join('\n')).toContain('شارع الاختبار');
    expect(lines.join('\n')).not.toContain('شارع شارع');
    expect(lines.join('\n')).toContain('مبنى 4');
  });
});
