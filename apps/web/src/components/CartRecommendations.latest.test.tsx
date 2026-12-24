// @vitest-environment jsdom
/** Cart suggestions: an answer for an earlier cart never replaces the one for the cart on screen. */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

vi.mock('@/lib/api', () => ({ API_URL: 'https://api.test' }));
vi.mock('../contexts/CartContext', () => ({ useCart: () => ({ addItem: vi.fn(), items: [] }) }));
vi.mock('../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));
vi.mock('../contexts/StoreContext', () => ({
  useStore: () => ({ store: { currency: 'EGP' } }),
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => 'base',
}));
const components = {
  ProductGrid: ({ products }: { products: Array<{ name: string }> }) => (
    <ul>
      {products.map(p => (
        <li key={p.name}>{p.name}</li>
      ))}
    </ul>
  ),
};
vi.mock('../hooks/useTemplateComponents', () => ({
  useTemplateComponents: () => ({ components, isLoading: false }),
}));
vi.mock('../templates/adapters', () => ({ recommendedToTemplateProduct: (p: unknown) => p }));

import { CartRecommendations } from './CartRecommendations';

const answer = (name: string) => ({
  ok: true,
  json: async () => ({ success: true, data: { recommendations: [{ id: name, name }] } }),
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CartRecommendations', () => {
  it('drops the answer for an earlier cart when it arrives last', async () => {
    let answerOld: (v: unknown) => void = () => {};
    const fetchStub = vi
      .fn()
      .mockImplementationOnce(() => new Promise(resolve => (answerOld = resolve)))
      .mockResolvedValue(answer('for-new-cart'));
    vi.stubGlobal('fetch', fetchStub);

    const view = render(<CartRecommendations storeId="s" productIds={['a']} />);
    await act(async () => {
      view.rerender(<CartRecommendations storeId="s" productIds={['a', 'b']} />);
    });
    expect(screen.getByText('for-new-cart')).toBeTruthy();

    await act(async () => {
      answerOld(answer('for-old-cart'));
    });
    expect(screen.queryByText('for-old-cart')).toBeNull();
    expect(screen.getByText('for-new-cart')).toBeTruthy();
  });
});
