/**
 * The listing page's batched offer request.
 *
 * The card must never cost one request per card, a product rendered twice on the page must be asked about once, and a
 * page larger than the route's cap must cost another request rather than a 400 that wipes every badge on the page.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ post: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: { post: h.post } }));

import { chunkIds, fetchCardOffers, MAX_IDS_PER_REQUEST } from './product-offers';

beforeEach(() => h.post.mockReset());

describe('card offer batching', () => {
  it('cuts the page into chunks at the route cap', () => {
    const ids = Array.from({ length: 250 }, (_, i) => `p${i}`);
    expect(MAX_IDS_PER_REQUEST).toBe(120);
    expect(chunkIds(ids).map(c => c.length)).toEqual([120, 120, 10]);
  });

  it('asks about a product rendered twice on the page only once', () => {
    expect(chunkIds(['a', 'b', 'a'])).toEqual([['a', 'b']]);
  });

  it('sends one request per chunk with exactly its ids, and merges the answers', async () => {
    h.post.mockResolvedValue({
      success: true,
      data: { offers: { p0: { name: 'Offer', nameAr: null, buyOneGetOneFree: true } } },
    });
    const ids = Array.from({ length: 130 }, (_, i) => `p${i}`);

    const offers = await fetchCardOffers('store-1', ids);

    expect(h.post).toHaveBeenCalledTimes(2);
    expect(h.post.mock.calls[0][0]).toBe('/stores/public/store-1/promotions/card-offers');
    expect(h.post.mock.calls[0][1]).toEqual({ productIds: ids.slice(0, 120) });
    expect(h.post.mock.calls[1][1]).toEqual({ productIds: ids.slice(120) });
    expect(offers).toEqual({ p0: { name: 'Offer', nameAr: null, buyOneGetOneFree: true } });
  });

  it('keeps the other chunks when one fails', async () => {
    h.post.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({
      success: true,
      data: { offers: { p120: { name: 'Second', nameAr: null, buyOneGetOneFree: false } } },
    });
    const ids = Array.from({ length: 121 }, (_, i) => `p${i}`);

    const offers = await fetchCardOffers('store-1', ids);

    expect(offers).toEqual({ p120: { name: 'Second', nameAr: null, buyOneGetOneFree: false } });
  });
});
