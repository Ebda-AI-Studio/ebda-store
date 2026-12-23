import { describe, expect, it } from 'vitest';
import { BILLING_VAT_RATE_BP, addVat, splitGross } from '../brand/billing-vat';

describe('billing VAT math (integer minor units)', () => {
  it('the default rate is 14%', () => expect(BILLING_VAT_RATE_BP).toBe(1400));

  it.each([0, 1, 99, 100, 101, 999, 12_345, 2_000_000])(
    'gross = net + vat at 14% and 0% for %i',
    n => {
      for (const bp of [1400, 0]) {
        const a = addVat(n, bp);
        const addedVat = Math.round((n * bp) / 10_000);
        expect(a).toEqual({
          netMinor: n,
          vatMinor: addedVat,
          grossMinor: n + addedVat,
          rateBp: bp,
        });
        const s = splitGross(n, bp);
        const includedVat = Math.round((n * bp) / (10_000 + bp));
        expect(s).toEqual({
          grossMinor: n,
          vatMinor: includedVat,
          netMinor: n - includedVat,
          rateBp: bp,
        });
      }
    }
  );

  it('round half up at the boundaries', () => {
    expect(addVat(100).vatMinor).toBe(14);
    expect(addVat(1).vatMinor).toBe(0); // 0.14 -> 0
    expect(addVat(4).vatMinor).toBe(1); // 0.56 -> 1
    expect(addVat(25).vatMinor).toBe(4); // 3.5 -> 4
    expect(splitGross(114).vatMinor).toBe(14);
    expect(splitGross(99).vatMinor).toBe(12); // 12.18 -> 12
    expect(splitGross(100).vatMinor).toBe(12); // 12.28 -> 12
  });

  it('adding and then splitting VAT preserves the original net minor units', () => {
    for (let n = 0; n < 5000; n++) {
      const g = addVat(n).grossMinor;
      expect(splitGross(g).netMinor, `net ${n} from gross ${g}`).toBe(n);
    }
  });

  it('0% rate has no VAT', () => {
    expect(addVat(500, 0)).toMatchObject({ vatMinor: 0, grossMinor: 500 });
    expect(splitGross(500, 0)).toMatchObject({ vatMinor: 0, netMinor: 500 });
  });

  it('refuses non-integers, negatives and absurd rates', () => {
    expect(() => addVat(1.5)).toThrow(RangeError);
    expect(() => addVat(-1)).toThrow(RangeError);
    expect(() => splitGross(10, 10_001)).toThrow(RangeError);
    expect(() => splitGross(10, 0.5)).toThrow(RangeError);
  });
});
