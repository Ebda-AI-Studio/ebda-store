// @vitest-environment jsdom
// Row 3517 e: the recommendations under the cart are compact rows, one per product, so 1 to 3 products leave no
// empty grid columns.
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';

vi.mock('../contexts/CartContext', () => ({
  useCart: () => ({ addItem: vi.fn(), items: [] }),
}));
vi.mock('../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));
vi.mock('../contexts/StoreContext', () => ({
  useStore: () => ({ store: { currency: 'EGP', theme: {} }, layout: undefined }),
  useStoreUrl: () => (path: string) => path,
  useStoreTemplate: () => 'dahab',
}));
vi.mock('../templates/shared/StorefrontProductCard', () => ({
  StorefrontProductCard: ({ orientation }: { orientation?: string }) => (
    <article data-testid="rec" data-orientation={orientation} />
  ),
}));

import { CartRecommendations } from './CartRecommendations';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CartRecommendations', () => {
  it('draws one row card per recommended product', async () => {
    const recommendations = [{ id: 'p1', name: 'Ring', slug: 'ring', price: 45000, images: [] }];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ success: true, data: { recommendations } }),
      }))
    );
    render(<CartRecommendations storeId="s1" productIds={['p9']} />);
    const cards = await screen.findAllByTestId('rec');
    expect(cards).toHaveLength(1);
    expect(cards[0].getAttribute('data-orientation')).toBe('row');
  });
});
