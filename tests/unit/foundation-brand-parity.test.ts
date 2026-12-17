/**
 * The Store keeps its own `BRAND` literal (one object, no extra indirection in the marketing bundles), and this test pins every field
 * it shares with the vendored foundation's `EBDA` so the two can never drift (ebda-foundation `brand`, Ruling FDN-VENDOR-1).
 */
import { describe, expect, it } from 'vitest';
import { BRAND } from '@ebda/shared/brand';
import { BARE_EN, EBDA, brandName } from '../../packages/shared/src/foundation/brand';

describe('Store BRAND equals the foundation EBDA', () => {
  it('names, company, products, colours and domains', () => {
    expect(BRAND.name).toBe(EBDA.name);
    expect(BRAND.nameAr).toBe(EBDA.nameAr);
    // Every company field equals the foundation's EXCEPT `foundedOn`: the foundation states the legal founding (the founding-contract date,
    // 2026-12-01, LEGAL-MATCH-CONTRACT-1) while the Store prints the date Ahmad gave for the company site on 2026-11-03 (2026-09-11).
    // Which one the public pages show is an open question for Ahmad; until he answers, the Store keeps its own.
    const { foundedOn: storeFounded, ...storeCompany } = BRAND.company;
    const { foundedOn: _legalFounded, ...foundationCompany } = EBDA.company;
    expect(storeCompany).toEqual(foundationCompany);
    expect(storeFounded).toBe('2026-09-11');
    expect(BRAND.product).toEqual({
      nameEn: EBDA.products.store.nameEn,
      nameAr: EBDA.products.store.nameAr,
    });
    expect(BRAND.productWhatsapp).toEqual({
      nameEn: EBDA.products.whatsapp.nameEn,
      nameAr: EBDA.products.whatsapp.nameAr,
    });
    expect(BRAND.colors).toEqual(EBDA.colors);
    expect(BRAND.domains).toEqual(EBDA.domains);
  });
  it('brandName agrees by locale and no product name is a bare "Ebda"', () => {
    for (const l of ['ar', 'ar-EG', 'en', undefined])
      expect(brandName(l)).toBe(l?.startsWith('ar') ? BRAND.nameAr : BRAND.name);
    expect(BARE_EN.test(BRAND.product.nameEn)).toBe(false);
    expect(BARE_EN.test(BRAND.productWhatsapp.nameEn)).toBe(false);
  });
});
