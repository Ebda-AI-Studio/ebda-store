import { describe, it, expect } from 'vitest';
import { primaryContentLang } from './primary-content-lang';

describe('primaryContentLang (B7.1)', () => {
  it('uses the store default language first, whatever the admin language is', () => {
    expect(primaryContentLang({ settings: { defaultLanguage: 'ar' } }, 'en')).toBe('ar');
    expect(primaryContentLang({ settings: { defaultLanguage: 'en' } }, 'ar')).toBe('en');
  });

  it('falls back to the admin language when the store has no usable setting', () => {
    expect(primaryContentLang(null, 'ar')).toBe('ar');
    expect(primaryContentLang(undefined, 'en')).toBe('en');
    expect(primaryContentLang({ settings: null }, 'ar')).toBe('ar');
    expect(primaryContentLang({ settings: {} }, 'en')).toBe('en');
    expect(primaryContentLang({ settings: { defaultLanguage: 'fr' } }, 'ar')).toBe('ar');
    expect(primaryContentLang({ settings: { defaultLanguage: null } }, 'de')).toBe('en');
  });
});
