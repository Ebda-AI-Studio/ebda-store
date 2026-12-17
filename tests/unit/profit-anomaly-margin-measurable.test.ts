import { describe, expect, it, vi } from 'vitest';

vi.mock('@ebda/database', () => ({ prisma: {} }));

import { isMarginMeasurable } from '@api/services/accounting/profit-anomaly.service';

describe('profit-anomaly: margin_drop needs revenue in both windows', () => {
  const both = { cogs7d: 500, cogsPrior: 9000, revenue7d: 1000, revenuePrior: 90000 };

  it('measures a week that sold and booked cost', () => {
    expect(isMarginMeasurable(both)).toBe(true);
  });

  it('a revenue-less week with a late cost is not a margin (no false -100% P0)', () => {
    expect(isMarginMeasurable({ ...both, revenue7d: 0 })).toBe(false);
  });

  it('a revenue-less baseline is not a margin either', () => {
    expect(isMarginMeasurable({ ...both, revenuePrior: 0 })).toBe(false);
  });

  it('still needs COGS in both windows', () => {
    expect(isMarginMeasurable({ ...both, cogs7d: 0 })).toBe(false);
    expect(isMarginMeasurable({ ...both, cogsPrior: 0 })).toBe(false);
  });
});
