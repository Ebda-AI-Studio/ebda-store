import { describe, expect, it } from 'vitest';
import { productLabel } from './product-label';

describe('productLabel', () => {
  const p = { name: 'QA Test Product', nameAr: 'QA منتج اختبار' };
  it('Arabic admin shows the Arabic name', () =>
    expect(productLabel(p, 'ar')).toBe('QA منتج اختبار'));
  it('English admin shows the English name', () =>
    expect(productLabel(p, 'en')).toBe('QA Test Product'));
  it('falls back to the other language when one is missing', () => {
    expect(productLabel({ name: 'Ring', nameAr: null }, 'ar')).toBe('Ring');
    expect(productLabel({ name: '', nameAr: 'خاتم' }, 'en')).toBe('خاتم');
  });
  it('treats a whitespace-only name as missing', () =>
    expect(productLabel({ name: 'Ring', nameAr: '  ' }, 'ar')).toBe('Ring'));
  it('null-safe', () => expect(productLabel(null, 'ar')).toBe(''));
});
