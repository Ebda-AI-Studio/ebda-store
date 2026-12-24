/**
 * How often shoppers search for something already searched, read from the search log each store already keeps (row 4021).
 * Numbers only: no term, no store id, nothing new stored.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  stores: [] as string[],
  rows: {} as Record<string, { searches: number; distinctTerms: number } | 'fails' | 'pg'>,
}));

vi.mock('@ebda/database', () => ({
  storeDirectory: async () => h.stores.map(id => ({ id })),
  withoutHiddenStores: (fn: () => unknown) => fn(),
}));
vi.mock('@api/lib/analytics-backend', () => ({
  analyticsMoney: async (storeId: string) => {
    const row = h.rows[storeId];
    if (row === 'pg') return null;
    return {
      searchInsights: async () => {
        if (row === 'fails') throw new Error('DO unreachable');
        return {
          totals: { searches: row.searches, zero: 0 },
          distinctTerms: row.distinctTerms,
          terms: [{ term: 'ring', searches: 2, zero_results: 0, last_result_count: 1 }],
        };
      },
    };
  },
}));
vi.mock('@api/lib/logger', () => ({ default: { warn: vi.fn() } }));

import { countRepeatedSearches } from '@api/services/search-repeat-stats';

beforeEach(() => {
  h.stores = ['a', 'b', 'c', 'd'];
  h.rows = {
    a: { searches: 10, distinctTerms: 4 },
    b: { searches: 3, distinctTerms: 3 },
    c: 'fails',
    d: 'pg',
  };
});

describe('countRepeatedSearches', () => {
  it('sums searches and repeats over the stores and says how many could not be read', async () => {
    const out = await countRepeatedSearches();
    expect(out).toEqual({ stores: 2, failedStores: 1, searches: 13, repeated: 6 });
    expect(JSON.stringify(out)).not.toContain('ring');
  });

  it('never throws: a directory that cannot be read is zero stores and one failure', async () => {
    h.stores = null as never;
    expect(await countRepeatedSearches()).toEqual({
      stores: 0,
      failedStores: 1,
      searches: 0,
      repeated: 0,
    });
  });
});
