/**
 * A super-admin list reads at most HUB_FANOUT_CAP stores. With one store more, the page must say so instead of
 * presenting a partial total as the whole.
 */
import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ stores: 0 }));

vi.mock('@ebda/database', async () => ({
  ...(await import('./helpers/database-mock')).databaseMock({}),
  acrossStores: async (fn: () => Promise<unknown>, o: { storeIds: string[] }) =>
    Promise.all(o.storeIds.map(async storeId => ({ storeId, value: await fn() }))),
}));
vi.mock('@api/lib/platform-hub', () => ({
  hubOnD1: async () => true,
  hubFanoutStoreIds: async () => ({
    ids: Array.from({ length: Math.min(h.stores, 500) }, (_, i) => `s${i}`),
    truncated: h.stores > 500,
  }),
}));

const { pageAcrossStores } = await import('@api/lib/cross-store');

const page = () =>
  pageAcrossStores<{ at: number }>({
    skip: 0,
    take: 10,
    orderKey: r => r.at,
    fetch: async () => ({ rows: [], total: 1 }),
  });

describe('pageAcrossStores past the store cap', () => {
  it('says stores were left out at one store more than the cap', async () => {
    h.stores = 501;
    expect(await page()).toMatchObject({ total: 500, storesTruncated: true });
  });

  it('does not say so at the cap', async () => {
    h.stores = 500;
    expect(await page()).toMatchObject({ total: 500, storesTruncated: false });
  });
});
