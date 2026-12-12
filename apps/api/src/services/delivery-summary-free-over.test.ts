import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/repo-factory', () => ({ storeDb: vi.fn() }));
vi.mock('../lib/order-tax', () => ({ resolveActiveTaxRate: vi.fn() }));

import { summarizeDelivery } from './delivery-summary.service';

// FREE-OVER-ZERO-1: a stored "free over" of 0 or less is no amount, so the answer before the checkout never says "free".
const rate = (freeShippingThreshold: number | null) => ({
  area: 'Maadi',
  governorate: 'Cairo',
  deliveryFee: 4500,
  freeShippingThreshold,
  isActive: true,
});

describe('delivery summary: a stored free-over of 0', () => {
  it('area price with free over 0 is a plain price, no free-over amount', () => {
    const s = summarizeDelivery([rate(0)], [], {
      orderTotal: 10_000,
      governorate: 'Cairo',
      area: 'Maadi',
    });
    expect(s).toMatchObject({ state: 'one', minFee: 4500, maxFee: 4500, freeOver: null });
  });

  it('a real free-over amount is still reported', () => {
    const s = summarizeDelivery([rate(60_000)], [], {
      orderTotal: 10_000,
      governorate: 'Cairo',
      area: 'Maadi',
    });
    expect(s.freeOver).toEqual({ amount: 60_000, missing: 50_000 });
  });
});
