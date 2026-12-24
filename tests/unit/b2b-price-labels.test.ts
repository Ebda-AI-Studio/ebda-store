/**
 * B2B Task 8, the part that needs no database: the invoice price label and the struck list price from a line's PERSISTED snapshot,
 * and the fiscal-document renderer printing them from the stored payload (an old payload is unchanged). Moved out of
 * tests/integration/b2b-invoice-analytics.test.ts (M11, register row 1083); the analytics split by price source is in
 * tests/unit/analytics-service-on-do.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { renderFiscalDocumentHtml } from '@api/services/fiscal-document-render';
import { priceLineLabel, struckListPrice } from '@api/lib/order-pricing';

describe('price label helpers (pure)', () => {
  it('labels a GROUP tier "Wholesale price" with its threshold, a group line plainly, in both languages with Latin digits', () => {
    const g = { priceSource: 'tier', priceTierMinQty: 10, priceGroupApplied: true };
    expect(priceLineLabel(g, 'en')).toBe('Wholesale price, 10+ units');
    expect(priceLineLabel(g, 'ar')).toBe('سعر الجملة، 10+ وحدة');
    expect(priceLineLabel({ priceSource: 'group', priceTierMinQty: null }, 'en')).toBe(
      'Wholesale price'
    );
  });
  it('final review minor 4: a PUBLIC quantity break (any shopper) reads "Quantity price", never "Wholesale price"', () => {
    for (const groupApplied of [false, null, undefined]) {
      const pub = { priceSource: 'tier', priceTierMinQty: 10, priceGroupApplied: groupApplied };
      expect(priceLineLabel(pub, 'en')).toBe('Quantity price, 10+ units');
      expect(priceLineLabel(pub, 'ar')).toBe('سعر الكمية، 10+ وحدة');
    }
  });
  it('prints nothing for a retail line and for a line sold before the snapshot existed', () => {
    for (const i of [{ priceSource: 'base' }, { priceSource: null }, {}]) {
      expect(priceLineLabel(i, 'en')).toBeNull();
      expect(priceLineLabel(i, 'ar')).toBeNull();
    }
  });
  it('strikes the list price only when the line was sold below it', () => {
    expect(struckListPrice({ priceSource: 'tier', listPrice: 100, price: 80 })).toBe(100);
    expect(struckListPrice({ priceSource: 'base', listPrice: 100, price: 100 })).toBeNull();
    expect(struckListPrice({ priceSource: 'base', listPrice: 120, price: 100 })).toBeNull(); // a retail line never shows a strike
    expect(struckListPrice({ priceSource: 'tier', listPrice: 80, price: 80 })).toBeNull();
    expect(struckListPrice({ priceSource: null, listPrice: null, price: 80 })).toBeNull();
  });
  it('the fiscal-document renderer prints the label and strikes the list price from the stored payload; an old payload is unchanged', () => {
    const doc = (lines: unknown[]) =>
      renderFiscalDocumentHtml(
        {
          docType: 'tax_invoice',
          number: 'INV-1',
          currency: 'EGP',
          vatRateBps: null,
          payload: { lines, seller: undefined },
        } as never,
        'en'
      );
    const tier = doc([
      {
        kind: 'item',
        description: 'Tea',
        quantity: 12,
        unitPrice: 8000,
        amount: 96000,
        priceLabel: 'Wholesale price, 10+ units',
        priceLabelAr: 'سعر الجملة، 10+ وحدة',
        listPrice: 10000,
      },
    ]);
    expect(tier).toContain('Wholesale price, 10+ units');
    expect(tier).toContain('<s ');
    const old = doc([
      { kind: 'item', description: 'Tea', quantity: 12, unitPrice: 8000, amount: 96000 },
    ]);
    expect(old).not.toContain('data-price-label');
    expect(old).not.toContain('<s ');
  });
});
