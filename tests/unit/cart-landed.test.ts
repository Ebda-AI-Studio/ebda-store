/**
 * A checkout link reads the names of the skipped products AFTER the other lines are already in the cart, so a failed read must not
 * turn into "we could not add the products". A name is told only for a product the shop still shows.
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ storeDb: vi.fn(), warn: vi.fn() }));
vi.mock('@api/lib/repo-factory', () => ({ storeDb: h.storeDb }));
vi.mock('@api/lib/logger', () => ({ default: { warn: h.warn } }));

import { describeMissed } from '@api/lib/cart-landed';

const sells = (...rows: object[]) =>
  h.storeDb.mockResolvedValue({ product: { findMany: async () => rows } });

describe('describeMissed', () => {
  it('answers nothing, and logs, when the product read fails', async () => {
    h.storeDb.mockRejectedValue(new Error('database busy'));
    await expect(describeMissed('s1', [{ productId: 'p1' }])).resolves.toEqual({});
    expect(h.warn).toHaveBeenCalled();
  });

  it('names a sold-out product the shop still shows', async () => {
    sells({ id: 'p1', name: 'Earrings', nameAr: 'حلق', audience: 'all', personalisation: null });
    await expect(describeMissed('s1', [{ productId: 'p1' }])).resolves.toEqual({
      unavailableNames: [{ name: 'Earrings', nameAr: 'حلق' }],
    });
  });

  it('names nothing for a product that is gone, or sold to wholesale buyers only', async () => {
    sells({
      id: 'w',
      name: 'Bulk',
      nameAr: null,
      audience: 'wholesale_only',
      personalisation: null,
    });
    await expect(
      describeMissed('s1', [{ productId: 'gone' }, { productId: 'w' }])
    ).resolves.toEqual({});
  });
});
