/**
 * LEGALNAME-ARABIC-1 (foundation pin 1216): the company's legal name is the Arabic one only until the papers give an official English form.
 * English surfaces print it followed by "trading as Ebda AI Studio"; Arabic surfaces print it alone; "Ebda Studio" is not a legal name any
 * more; no register or tax number is printed (none is issued).
 */
import { describe, expect, it } from 'vitest';
import { BRAND, legalNameLine } from '../../packages/shared/src/brand';
import { allPages } from '../../apps/company/src/render';
import { LEGAL_EN } from '../../apps/marketing/src/lib/legal-en';

const AR = 'ابدأ ستوديو لتكنولوجيا المعلومات';

describe('legalNameLine', () => {
  it('English: the Arabic legal name, then "trading as Ebda AI Studio"', () => {
    expect(legalNameLine('en')).toBe(`${AR}, trading as Ebda AI Studio`);
    expect(legalNameLine(undefined)).toBe(`${AR}, trading as Ebda AI Studio`);
  });
  it('Arabic: the Arabic legal name alone', () => {
    expect(legalNameLine('ar')).toBe(AR);
    expect(legalNameLine('ar-EG')).toBe(AR);
  });
  it('the brand has no English legal name other than the Arabic one', () => {
    expect(BRAND.company.legalNameEn).toBe(AR);
    expect(JSON.stringify(BRAND.company)).not.toContain('Ebda Studio"');
  });
});

describe('the company site about page (ebdaaistudio.com)', () => {
  const about = (l: 'ar' | 'en') =>
    allPages().find(
      p =>
        p.path.includes(l === 'en' ? '/en/about' : '/about') &&
        (l === 'en' ? true : !p.path.includes('/en/'))
    );
  it('English page: legal row and JSON-LD say the Arabic name trading as Ebda AI Studio', () => {
    const html = about('en')!.html;
    expect(html).toContain(`${AR}, trading as Ebda AI Studio`);
    expect(html).not.toMatch(/\bEbda Studio\b/);
  });
  it('Arabic page: the Arabic name, no "trading as"', () => {
    const html = about('ar')!.html;
    expect(html).toContain(AR);
    expect(html).not.toContain('trading as');
  });
  it('no commercial-register or tax number is printed on any page', () => {
    for (const p of allPages())
      expect(p.html).not.toMatch(
        /(?:commercial register|tax (?:card|id|number)|رقم (?:السجل|البطاقة الضريبية))[^<]{0,40}\d{6,}/i
      );
  });
});

describe('the English legal pages', () => {
  it('print the Arabic legal name followed by "trading as Ebda AI Studio", never "Ebda Studio"', () => {
    const text = JSON.stringify(LEGAL_EN);
    expect(text).toContain(`${AR}, trading as Ebda AI Studio`);
    expect(text).not.toMatch(/\bEbda Studio\b/);
  });
});
