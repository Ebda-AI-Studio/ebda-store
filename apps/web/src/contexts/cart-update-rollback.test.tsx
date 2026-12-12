// @vitest-environment jsdom
/**
 * STORE-QA-45: a refused (400) or throttled (429) quantity change must put back the number the server last accepted,
 * even when the reconciling refetch is throttled too, and the thrown error must carry the API code so the cart page can
 * say why.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';

const serverItem = {
  id: 'ci1',
  productId: 'p1',
  quantity: 2,
  variantId: null,
  product: { id: 'p1', name: 'Ring', slug: 'ring', price: 5000, images: [] },
};
const api = vi.hoisted(() => ({
  getCart: vi.fn(),
  syncCart: vi.fn(),
  updateCartItem: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api }));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('./LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en, language: 'en' }),
}));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));

import { CartProvider, useCart } from './CartContext';

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    },
  });
  api.getCart.mockReset();
  api.updateCartItem.mockReset();
  api.getCart.mockResolvedValue({ success: true, data: { cart: { items: [serverItem] } } });
});
afterEach(() => cleanup());

let ctx!: ReturnType<typeof useCart>;
function Grab() {
  ctx = useCart();
  return <span data-testid="q">{ctx.items[0]?.quantity ?? 'none'}</span>;
}
const mount = async () => {
  const view = render(
    <CartProvider>
      <Grab />
    </CartProvider>
  );
  await act(async () => {});
  expect(view.getByTestId('q').textContent).toBe('2');
  return view;
};

describe('CartProvider.updateQuantity rollback', () => {
  it('a 429 puts the accepted quantity back, even when the refetch is throttled too, and keeps the code', async () => {
    const view = await mount();
    api.updateCartItem.mockResolvedValue({
      success: false,
      error: { code: 'RATE_LIMITED', message: 'slow down' },
    });
    api.getCart.mockRejectedValue(new Error('429 on the refetch as well'));
    let thrown: (Error & { code?: string }) | undefined;
    await act(async () => {
      await ctx.updateQuantity('ci1', 9).catch(e => (thrown = e));
    });
    expect(thrown?.code).toBe('RATE_LIMITED');
    expect(view.getByTestId('q').textContent).toBe('2');
  });

  it('a network error also restores the accepted quantity', async () => {
    const view = await mount();
    api.updateCartItem.mockRejectedValue(new Error('offline'));
    api.getCart.mockRejectedValue(new Error('offline'));
    await act(async () => {
      await ctx.updateQuantity('ci1', 7).catch(() => {});
    });
    expect(view.getByTestId('q').textContent).toBe('2');
  });

  it('an accepted change shows the server quantity', async () => {
    const view = await mount();
    api.updateCartItem.mockResolvedValue({
      success: true,
      data: { cart: { items: [{ ...serverItem, quantity: 5 }] } },
    });
    await act(async () => {
      await ctx.updateQuantity('ci1', 5);
    });
    expect(view.getByTestId('q').textContent).toBe('5');
  });

  // B3 (review of #938): the number to go back to is what the SERVER last accepted, for the refused line only.
  const refused = { success: false, error: { code: 'RATE_LIMITED', message: 'slow down' } };

  it('three quick taps, all throttled, the re-read throttled too: back to the accepted 2, not the last optimistic number', async () => {
    const view = await mount();
    const answers: Array<(v: unknown) => void> = [];
    api.updateCartItem.mockImplementation(() => new Promise(r => answers.push(r)));
    api.getCart.mockRejectedValue(new Error('429'));
    const taps: Promise<unknown>[] = [];
    for (const q of [3, 4, 5]) {
      await act(async () => {
        taps.push(ctx.updateQuantity('ci1', q).catch(() => {}));
      });
    }
    expect(view.getByTestId('q').textContent).toBe('5');
    for (const answer of answers) {
      await act(async () => {
        answer(refused);
      });
    }
    await act(async () => {
      await Promise.all(taps);
    });
    expect(view.getByTestId('q').textContent).toBe('2');
  });

  it('a refused line goes back ONCE: one re-read of the cart per refusal, not two', async () => {
    await mount();
    api.updateCartItem.mockResolvedValue(refused);
    const readsBefore = api.getCart.mock.calls.length;
    await act(async () => {
      await ctx.updateQuantity('ci1', 3).catch(() => {});
    });
    expect(api.getCart.mock.calls.length - readsBefore).toBe(1);
  });

  it('line A refused after line B was accepted: B keeps the number the server accepted', async () => {
    const lineB = { ...serverItem, id: 'ci2', productId: 'p2', quantity: 1 };
    api.getCart.mockResolvedValue({
      success: true,
      data: { cart: { items: [serverItem, lineB] } },
    });
    render(
      <CartProvider>
        <Grab />
      </CartProvider>
    );
    await act(async () => {});
    let refuseA!: (v: unknown) => void;
    api.getCart.mockRejectedValue(new Error('429'));
    api.updateCartItem.mockImplementation((id: string) =>
      id === 'ci1'
        ? new Promise(r => (refuseA = r))
        : Promise.resolve({
            success: true,
            data: { cart: { items: [serverItem, { ...lineB, quantity: 5 }] } },
          })
    );
    let tapA!: Promise<unknown>;
    await act(async () => {
      tapA = ctx.updateQuantity('ci1', 3).catch(() => {});
    });
    await act(async () => {
      await ctx.updateQuantity('ci2', 5);
    });
    expect(ctx.items[1]?.quantity).toBe(5);
    await act(async () => {
      refuseA(refused);
      await tapA;
    });
    expect(ctx.items[0]?.quantity).toBe(2);
    expect(ctx.items[1]?.quantity).toBe(5);
  });
});
