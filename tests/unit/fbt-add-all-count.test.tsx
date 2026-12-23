// @vitest-environment jsdom
/**
 * "Add all to cart" counts the pieces that were really added. The cart context announces each refusal by name itself and
 * resolves `false`, so the summary must not count those.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';

const ctx = vi.hoisted(() => ({
  addItem: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  toastSuccess: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
}));

vi.mock('../../apps/web/src/contexts/CartContext', () => ({
  useCart: () => ({ items: [], addItem: ctx.addItem }),
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { currency: 'EGP' }, layout: null }),
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => 'qamar',
}));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToast: () => ({ success: ctx.toastSuccess, error: vi.fn(), info: vi.fn() }),
  Skeleton: () => null,
  SkeletonProductCard: () => null,
}));
vi.mock('../../apps/web/src/hooks/useProductRecommendations', () => ({
  selectCrossSell: () => [],
  useProductRecommendations: () => ({
    status: 'ready',
    refetch: () => {},
    products: ['a', 'b', 'c'].map(id => ({
      id,
      slug: id,
      name: id,
      price: 1000,
      inStock: true,
      inventory: 5,
      images: [],
      variants: [],
      options: [],
    })),
  }),
}));
vi.mock('../../apps/web/src/templates/shared/StorefrontProductCard', () => ({
  StorefrontProductCard: () => null,
}));

import { FrequentlyBoughtTogether } from '../../apps/web/src/components/FrequentlyBoughtTogether';

beforeEach(() => {
  ctx.toastSuccess = vi.fn();
});
afterEach(cleanup);

async function addAll(accepted: string[]) {
  ctx.addItem = vi.fn(async (item: { id: string }) => accepted.includes(item.id));
  render(<FrequentlyBoughtTogether storeId="s1" productId="p1" />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add all to cart' }));
  });
  expect(ctx.addItem).toHaveBeenCalledTimes(3);
}

describe('add all to cart', () => {
  it('counts every piece when all were added', async () => {
    await addAll(['a', 'b', 'c']);
    expect(ctx.toastSuccess).toHaveBeenCalledWith('Added to cart', '3 items added to your cart');
  });

  it('counts only the pieces that were added', async () => {
    await addAll(['b']);
    expect(ctx.toastSuccess).toHaveBeenCalledWith('Added to cart', '1 item added to your cart');
  });

  it('says nothing was added when nothing was', async () => {
    await addAll([]);
    expect(ctx.toastSuccess).not.toHaveBeenCalled();
  });
});
