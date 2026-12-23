/**
 * COMPANY-REGISTER-1222 (supersedes the Arabic-only form of LEGALNAME-ARABIC-1): the commercial register gives the English legal name
 * "Ebda Studio". English surfaces print it followed by "trading as Ebda AI Studio"; Arabic surfaces print the Arabic name alone. The only
 * number printed is the register number; there is no tax number.
 */
import { describe, expect, it } from 'vitest';
import { BRAND, legalNameLine, registerLine } from '../../packages/shared/src/brand';
import { allPages } from '../../apps/company/src/render';
import { LEGAL_EN } from '../../apps/marketing/src/lib/legal-en';
import { LEGAL_AR } from '../../apps/marketing/src/lib/legal-ar';

const AR = 'ابدأ ستوديو لتكنولوجيا المعلومات';
const EN = 'Ebda Studio';
const REG_AR = 'سجل تجاري رقم 322004، مكتب سجل تجاري استثمار القاهرة';
const REG_EN = 'Commercial register no. 322004, Cairo Investment commercial register office';

describe('legalNameLine and registerLine', () => {
  it('English: the registered English name, then "trading as Ebda AI Studio"', () => {
    expect(legalNameLine('en')).toBe(`${EN}, trading as Ebda AI Studio`);
    expect(legalNameLine(undefined)).toBe(`${EN}, trading as Ebda AI Studio`);
  });
  it('Arabic: the Arabic legal name alone', () => {
    expect(legalNameLine('ar')).toBe(AR);
    expect(legalNameLine('ar-EG')).toBe(AR);
  });
  it('the register line, exactly', () => {
    expect(registerLine('ar')).toBe(REG_AR);
    expect(registerLine('en')).toBe(REG_EN);
    expect(BRAND.company.headOfficeAr).toBe(BRAND.office.addressAr);
    expect(BRAND.company.headOfficeEn).toBe(BRAND.office.addressEn);
  });
});

describe('the company site about page (ebdaaistudio.com)', () => {
  const about = (l: 'ar' | 'en') =>
    allPages().find(
      p =>
        p.path.includes(l === 'en' ? '/en/about' : '/about') &&
        (l === 'en' ? true : !p.path.includes('/en/'))
    );
  it('English page: legal row has the name and the register line', () => {
    const html = about('en')!.html;
    expect(html).toContain(`${EN}, trading as Ebda AI Studio`);
    expect(html).toContain(REG_EN);
  });
  it('Arabic page: the Arabic name and register line, no "trading as"', () => {
    const html = about('ar')!.html;
    expect(html).toContain(AR);
    expect(html).toContain(REG_AR);
    expect(html).not.toContain('trading as');
  });
  it('no tax number is printed on any page, and no other register number', () => {
    for (const p of allPages()) {
      expect(p.html).not.toMatch(
        /(?:tax (?:card|id|number|registration)|البطاقة الضريبية|الرقم الضريبي|رقم ضريبي)[^<]{0,40}\d{4,}/i
      );
      for (const m of p.html.matchAll(/(?:commercial register no\.|سجل تجاري رقم)\s*(\d+)/gi))
        expect(m[1]).toBe('322004');
    }
  });
});

describe('the legal pages', () => {
  it('English: the registered name and legal form, "trading as", and the register line', () => {
    const text = JSON.stringify(LEGAL_EN);
    // STORE-LEGAL-LINE-1222: the legal form stands between the name and the trading name
    expect(text).toContain(
      `${EN}, One-Person Limited Liability Company, trading as Ebda AI Studio`
    );
    expect(JSON.stringify(LEGAL_EN.legal)).toContain(REG_EN);
  });
  it('Arabic: the legal notice carries the register line', () => {
    expect(JSON.stringify(LEGAL_AR.legal)).toContain(REG_AR);
  });
});
