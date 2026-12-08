/**
 * `heldByImportCurrency` asks the import tables only for a store served by its Durable Object (the only place they exist).
 * A Postgres store gets "nothing held" WITHOUT any query being sent (a failed query would poison the open transaction), and
 * every Durable Object failure is thrown, never read as "nothing held".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const findJobs = vi.fn();
const findItems = vi.fn();
let backend: 'do' | 'pg' = 'do';
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeRepo: async () => ({
    backend,
    db: {
      shopifyImportJob: { findMany: findJobs },
      shopifyImportItem: { findMany: findItems },
    },
  }),
}));

import { heldByImportCurrency } from '../../apps/api/src/lib/import-currency-hold';

beforeEach(() => {
  backend = 'do';
  findJobs.mockReset();
  findItems.mockReset();
});

describe('heldByImportCurrency', () => {
  it('a Postgres store holds nothing and no query is sent to it', async () => {
    backend = 'pg';
    expect([...(await heldByImportCurrency('s1', ['p1', 'p2']))]).toEqual([]);
    expect(findJobs).not.toHaveBeenCalled();
    expect(findItems).not.toHaveBeenCalled();
  });

  it('a Durable Object failure is thrown, not read as "nothing held"', async () => {
    const boom = new Error('D1_ERROR: storage unavailable');
    findJobs.mockRejectedValueOnce(boom);
    await expect(heldByImportCurrency('s1', ['p1'])).rejects.toBe(boom);
    findJobs.mockResolvedValueOnce([{ id: 'j1' }]);
    findItems.mockRejectedValueOnce(boom);
    await expect(heldByImportCurrency('s1', ['p1'])).rejects.toBe(boom);
  });

  it('with an unconfirmed non-EGP import it returns the products that import made', async () => {
    findJobs.mockResolvedValueOnce([{ id: 'j1' }]);
    findItems.mockResolvedValueOnce([{ entityId: 'p1' }, { entityId: null }]);
    expect([...(await heldByImportCurrency('s1', ['p1', 'p2']))]).toEqual(['p1']);
  });

  it('asks nothing for no ids', async () => {
    expect((await heldByImportCurrency('s1', [])).size).toBe(0);
    expect(findJobs).not.toHaveBeenCalled();
  });
});
