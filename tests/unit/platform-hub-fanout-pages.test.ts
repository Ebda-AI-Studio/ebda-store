/** The real `hubFanoutStoreIds` query over 501 stores: the second page holds the oldest one. */
import { describe, it, expect, vi } from 'vitest';

// Answers the LIMIT / OFFSET written into the query over 501 ids, newest first.
vi.mock('@api/services/platform/billing-d1', async importOriginal => ({
  ...(await importOriginal<object>()),
  d1All: async (sql: string) => {
    const limit = Number(/LIMIT (\d+)/.exec(sql)![1]);
    const offset = Number(/OFFSET (\d+)/.exec(sql)?.[1] ?? 0);
    return Array.from({ length: 501 }, (_, i) => ({ id: `s${i}` })).slice(offset, offset + limit);
  },
}));

const { hubFanoutStoreIds } = await import('@api/lib/platform-hub');
const { ALL_STORES } = await import('@api/lib/store-owner');

describe('hubFanoutStoreIds past 500 stores', () => {
  it('page one is the newest 500 and says there are more', async () => {
    const first = await hubFanoutStoreIds(ALL_STORES);
    expect(first.ids).toHaveLength(500);
    expect(first.truncated).toBe(true);
  });

  it('page two returns the oldest store and nothing more', async () => {
    await expect(hubFanoutStoreIds(ALL_STORES, undefined, 500)).resolves.toEqual({
      ids: ['s500'],
      truncated: false,
    });
  });
});
