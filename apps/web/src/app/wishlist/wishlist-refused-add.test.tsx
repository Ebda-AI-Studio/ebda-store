// @vitest-environment jsdom
/** The wishlist card says "added" only when the add went into the cart. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AddToCartButton } from '@ebda/ui';

const h = vi.hoisted(() => ({ addToCart: vi.fn(), push: vi.fn() }));
vi.mock('@/lib/api', () => ({
  api: {
    get: async () => ({
      success: true,
      data: { items: [{ id: 'w1', product: { id: 'p1' } }], isPublic: false },
    }),
    addToCart: h.addToCart,
  },
  hasSessionHint: () => true,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock('../../components', () => ({
  ShopChrome: (p: { children: ReactNode }) => <div>{p.children}</div>,
}));
vi.mock('../../components/StoreLink', () => ({ default: () => null }));
vi.mock('../../components/EmptyStateKit', () => ({ EmptyStateKit: () => null }));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { currency: 'EGP' } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
  translations: {},
}));
vi.mock('../../contexts/CartContext', () => ({ useCart: () => ({}) }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' }, isLoading: false }),
}));
vi.mock('../../hooks/useCurrentUrl', () => ({ useCurrentUrl: () => '' }));
vi.mock('../../templates/adapters', () => ({ wishlistToTemplateProduct: () => ({ id: 'p1' }) }));
vi.mock('../../hooks/useTemplateComponents', () => ({
  useTemplateComponents: () => ({
    isLoading: false,
    components: {
      ProductGrid: (p: { onAddToCart: (id: string) => Promise<boolean> }) => (
        <AddToCartButton productId="p1" onAddToCart={p.onAddToCart} />
      ),
    },
  }),
}));

import WishlistClient from './WishlistClient';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function press() {
  render(<WishlistClient />);
  const button = await screen.findByRole('button', { name: /add to cart/i });
  await act(async () => {
    fireEvent.click(button);
  });
}

describe('wishlist add', () => {
  it.each(['INSUFFICIENT_INVENTORY', 'VARIANT_REQUIRED'])(
    'refused with %s leaves the button as it was',
    async code => {
      h.addToCart.mockResolvedValueOnce({ success: false, error: { code, message: 'no' } });
      await press();
      expect(screen.queryByRole('button', { name: /added/i })).toBeNull();
    }
  );

  it('that never got an answer leaves the button as it was', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.addToCart.mockRejectedValueOnce(new Error('offline'));
    await press();
    expect(screen.queryByRole('button', { name: /added/i })).toBeNull();
  });

  it('that worked says added', async () => {
    h.addToCart.mockResolvedValueOnce({ success: true });
    await press();
    expect(screen.getByRole('button', { name: /added/i })).toBeTruthy();
  });
});
