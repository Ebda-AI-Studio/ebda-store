/**
 * COD-FEE-VAT-1216: the cash-on-delivery fee is taxed exactly like the delivery fee: the same VAT base, the same rate, in both
 * price modes, in the API's calculation and in the StoreDO's. This pins what is already built so a change to either charge's
 * treatment fails here. (Whether 4020/4010 are booked net of their VAT is an accounting question, not pinned.)
 */
import { describe, expect, it } from 'vitest';
import { computeOrderAmounts as shared } from '../../packages/shared/src/order-tax';
import { computeOrderAmounts as doSide } from '../../packages/repo/src/do/tax';

const engines = [
  ['shared (API)', shared],
  ['StoreDO', doSide],
] as const;

describe.each(engines)('COD fee VAT at 14%% (%s)', (_name, compute) => {
  it('prices excluded: VAT is added on goods + shipping + COD fee', () => {
    const r = compute({
      subtotal: 10_000,
      discount: 0,
      shipping: 2_000,
      codFee: 1_000,
      ratePercent: 14,
    });
    expect(r).toEqual({ taxableAmount: 13_000, tax: 1_820, total: 14_820 });
    const noFee = compute({ subtotal: 10_000, discount: 0, shipping: 2_000, ratePercent: 14 });
    expect(r.tax - noFee.tax).toBe(140); // exactly 14% of the 1,000 fee
    expect(r.total - noFee.total).toBe(1_140);
  });

  it('prices included: the fee is gross and its VAT is extracted, never added', () => {
    const r = compute({
      subtotal: 11_400,
      discount: 0,
      shipping: 2_280,
      codFee: 1_140,
      ratePercent: 14,
      includedInPrice: true,
    });
    expect(r).toEqual({ taxableAmount: 13_000, tax: 1_820, total: 14_820 });
  });

  it('the COD fee and the delivery fee are the same kind of charge: swapping them changes nothing', () => {
    for (const includedInPrice of [false, true]) {
      const base = { subtotal: 11_400, discount: 1_140, ratePercent: 14, includedInPrice };
      const asShipping = compute({ ...base, shipping: 3_420 });
      const split = compute({ ...base, shipping: 2_280, codFee: 1_140 });
      expect(split).toEqual(asShipping);
    }
  });

  it('a COD fee under a discount does not move the goods VAT: the fee carries its own VAT in both modes', () => {
    for (const includedInPrice of [false, true]) {
      const base = {
        subtotal: 20_000,
        discount: 5_000,
        shipping: 0,
        ratePercent: 14,
        includedInPrice,
      };
      const a = compute(base);
      const b = compute({ ...base, codFee: 1_140 });
      expect(b.tax).toBeGreaterThan(a.tax);
      expect(b.total - a.total).toBe(includedInPrice ? 1_140 : 1_140 + (b.tax - a.tax));
    }
  });
});

it('the two engines agree over a grid of amounts, rates and modes', () => {
  for (const rate of [0, 14])
    for (const included of [false, true])
      for (const cod of [0, 500, 1_140, 2_345])
        for (const shipping of [0, 1_999, 6_000]) {
          const i = {
            subtotal: 12_345,
            discount: 345,
            shipping,
            codFee: cod,
            ratePercent: rate,
            includedInPrice: included,
          };
          expect(doSide(i)).toEqual(shared(i));
        }
});
