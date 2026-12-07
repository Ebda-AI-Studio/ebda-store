/**
 * `heldByImportCurrency` finds nothing on a store still on Postgres (no import tables there: Prisma P2021 naming a
 * `shopify_import_*` table), and still throws every other database error, so a failing Durable Object database is never
 * read as "nothing is held".
 */
import { describe, expect, it, vi } from 'vitest';

const findJobs = vi.fn();
const findItems = vi.fn();
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({
    shopifyImportJob: { findMany: findJobs },
    shopifyImportItem: { findMany: findItems },
  }),
}));

import {
  heldByImportCurrency,
  isMissingImportTable,
} from '../../apps/api/src/lib/import-currency-hold';

const postgresMissingTable = {
  code: 'P2021',
  meta: {
    modelName: 'ShopifyImportJob',
    driverAdapterError: {
      cause: { kind: 'TableDoesNotExist', table: 'public.shopify_import_jobs' },
    },
  },
};

describe('heldByImportCurrency', () => {
  it('a Postgres store (no import tables) holds nothing, instead of failing the whole request', async () => {
    findJobs.mockRejectedValueOnce(postgresMissingTable);
    expect([...(await heldByImportCurrency('s1', ['p1', 'p2']))]).toEqual([]);
  });

  it('any other database error is thrown, not read as "nothing held"', async () => {
    for (const err of [
      new Error('D1_ERROR: no such table: shopify_import_jobs'),
      { code: 'P2021', meta: { modelName: 'Product' } },
      { code: 'P2010', meta: { modelName: 'ShopifyImportJob' } },
    ]) {
      findJobs.mockRejectedValueOnce(err);
      await expect(heldByImportCurrency('s1', ['p1'])).rejects.toBe(err);
    }
    findJobs.mockResolvedValueOnce([{ id: 'j1' }]);
    const boom = new Error('storage unavailable');
    findItems.mockRejectedValueOnce(boom);
    await expect(heldByImportCurrency('s1', ['p1'])).rejects.toBe(boom);
  });

  it('with an unconfirmed non-EGP import it returns the products that import made', async () => {
    findJobs.mockResolvedValueOnce([{ id: 'j1' }]);
    findItems.mockResolvedValueOnce([{ entityId: 'p1' }, { entityId: null }]);
    expect([...(await heldByImportCurrency('s1', ['p1', 'p2']))]).toEqual(['p1']);
  });

  it('asks nothing for no ids; recognises only the missing import table', async () => {
    findJobs.mockClear();
    expect((await heldByImportCurrency('s1', [])).size).toBe(0);
    expect(findJobs).not.toHaveBeenCalled();
    expect(isMissingImportTable(postgresMissingTable)).toBe(true);
    expect(isMissingImportTable(null)).toBe(false);
  });
});
