/**
 * Ruling SEARCH-FRANCO-1, Postgres arm: `searchProductIdSet` for a store NOT on a Durable Object adds the Arabic spellings of a
 * Franco word (and Egyptian synonyms) as extra word-AND queries AFTER the typed query. The DO arm is tested on workerd
 * (apps/api/workers-do/search-eval-franco.test.ts); this pins the same contract for the SQL path with a fake `$queryRaw`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const queryRaw = vi.fn();
vi.mock('@ebda/database', async orig => ({
  ...(await orig<typeof import('@ebda/database')>()),
  prisma: { $queryRaw: (...a: unknown[]) => queryRaw(...a) },
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeMoney: async () => null,
  storeDb: async () => ({}),
  storeRepo: async () => ({ backend: 'pg' }),
}));
vi.mock('../../apps/api/src/lib/savepoint', () => ({
  withSavepoint: async (f: () => unknown) => f(),
}));
vi.mock('../../apps/api/src/cf/bindings', () => ({ cfBindings: () => null }));

const { searchProductIdSet } = await import('../../apps/api/src/services/product-search.service');
const STORE = '11111111-1111-4111-8111-111111111111';

/** The LIKE patterns of one search statement (bound values that are `%word%`). */
const patternsOf = (call: unknown[]): string[] =>
  ((call[0] as { values: unknown[] }).values as unknown[]).flatMap(v =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.startsWith('%')) : []
  );

beforeEach(() => queryRaw.mockReset());

describe('searchProductIdSet, Postgres arm: Franco and synonyms', () => {
  it('a Franco word with a digit is searched as its Arabic spellings; the typed query runs first', async () => {
    queryRaw.mockImplementation(async (sql: { values: unknown[] }) => {
      const pats = JSON.stringify(sql?.values ?? []);
      return pats.includes('خاتم') ? [{ id: 'ring-1' }] : [];
    });
    const r = await searchProductIdSet(STORE, '5atem', { scope: 'storefront' });
    expect(r.ids).toEqual(['ring-1']);
    expect(patternsOf(queryRaw.mock.calls[0]!)).toEqual(['%5atem%']);
    expect(queryRaw.mock.calls.length).toBeGreaterThan(1);
    expect(queryRaw.mock.calls.length).toBeLessThanOrEqual(1 + 16);
  });

  it('typed hits keep their place first, extra hits are appended without duplicates', async () => {
    queryRaw.mockImplementation(async (sql: { values: unknown[] }) =>
      JSON.stringify(sql?.values ?? []).includes('5atem')
        ? [{ id: 'typed' }]
        : [{ id: 'typed' }, { id: 'arabic' }]
    );
    const r = await searchProductIdSet(STORE, '5atem', { scope: 'storefront' });
    expect(r.ids[0]).toBe('typed');
    expect(r.ids).toEqual(['typed', 'arabic']);
  });

  it('numbers, sizes and a SKU that matches run ONE statement and change nothing', async () => {
    queryRaw.mockResolvedValue([{ id: 'p1' }]);
    for (const q of ['15', 'size 38', '65w', 'AB-1234']) {
      queryRaw.mockClear();
      const r = await searchProductIdSet(STORE, q, { scope: 'storefront' });
      expect(r.ids, q).toEqual(['p1']);
      if (q === '15' || q === 'AB-1234' || q === '65w')
        expect(queryRaw.mock.calls.length, q).toBe(1);
    }
  });

  it('a plain English word that matches is not looked up by description in its spellings (names only) ', async () => {
    queryRaw.mockResolvedValue([{ id: 'p1' }]);
    await searchProductIdSet(STORE, 'shirt', { scope: 'storefront', field: 'doc' });
    // the extra statements (if any) use the name document: the typed one asks for the doc
    const fields = queryRaw.mock.calls.map(c =>
      (c[0] as { values: unknown[] }).values.find(v => v === 'all' || v === 'name')
    );
    expect(queryRaw.mock.calls.length).toBeGreaterThan(1); // 'shirt' has Arabic spellings: they were tried
    expect(fields[0]).toBe('all');
    for (const f of fields.slice(1)) expect(f).toBe('name');
  });

  it('admin scope stays literal: one statement, no spellings', async () => {
    queryRaw.mockResolvedValue([]);
    await searchProductIdSet(STORE, '5atem', { scope: 'admin' });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
});
