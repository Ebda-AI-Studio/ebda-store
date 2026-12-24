/**
 * The home page shows no filters, so every product list it asks for says `facets=0`. The deals row (`sort=on_sale`)
 * needs no flag: the api never computes filters for it.
 */
import { describe, it, expect, vi } from 'vitest';
import { STORES } from '../fixtures/builder/homepage-data';

const asked: string[] = [];
const LAYOUT = {
  newArrivals: { enabled: true, limit: 8 },
  bestSellers: { enabled: true, limit: 8 },
  extraCarousels: [
    { id: 'c', enabled: true, productSource: 'category', categorySlug: 'rings' },
    { id: 'm', enabled: true, productSource: 'manual', manualProductIds: ['p1'] },
    { id: 's', enabled: true, productSource: 'on_sale' },
  ],
};
vi.mock('../../apps/web/src/lib/fetch-deadline', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchWithDeadline: async (url: string) => {
    asked.push(url);
    const data = url.includes('/layout') ? { layout: LAYOUT } : {};
    return { ok: true, json: async () => ({ data }) };
  },
}));

const { HomePageBody } = await import('../../apps/web/src/app/HomePageBody');

describe('the addresses the home page asks for its product lists', () => {
  it('every list but the deals row says facets=0', async () => {
    await HomePageBody({ store: STORES.A as never });
    const lists = asked.flatMap(url => url.split('/public/products?')[1] ?? []).sort();
    expect(lists).toEqual([
      'category=rings&limit=50&facets=0',
      'featured=true&limit=8&facets=0',
      expect.stringMatching(/^ids=p1&limit=\d+&facets=0$/),
      'limit=8&facets=0',
      'sort=best_seller&limit=8&facets=0',
      'sort=newest&limit=8&facets=0',
      'sort=on_sale&limit=12',
    ]);
  });
});
