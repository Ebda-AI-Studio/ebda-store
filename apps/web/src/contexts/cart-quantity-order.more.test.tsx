// @vitest-environment jsdom
/**
 * A quantity change that runs beside an add or a bundle removal, a refused removal whose re-read fails too, taps that are
 * overtaken before they are sent, and a first read that arrives late.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';

const api = vi.hoisted(() => ({
  getCart: vi.fn(),
  syncCart: vi.fn(),
  addToCart: vi.fn(),
  updateCartItem: vi.fn(),
  removeCartItem: vi.fn(),
  removeCartBundle: vi.fn(),
  clearCart: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api }));
vi.mock('@/lib/track-cart-add', () => ({
  trackConfirmedAdd: vi.fn(),
  trackConfirmedBundleAdd: vi.fn(),
}));
vi.mock('@ebda/ui', () => {
  const toast = {
    addToast: vi.fn(() => 't'),
    replaceToast: vi.fn(() => 't'),
    updateToast: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  };
  return { useToast: () => toast };
});
vi.mock('./LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en, language: 'en' }),
}));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));

import { CartProvider, useCart } from './CartContext';

const line = (id: string, quantity: number) => ({
  id,
  productId: `p-${id}`,
  quantity,
  variantId: null,
  product: { id: `p-${id}`, name: id, slug: id, price: 5000, images: [] },
});
const box = { id: 'bx', bundleId: 'x', name: 'x', quantity: 1, unitPrice: 100, total: 100 };

let server: Map<string, number>;
let boxes: Array<typeof box>;
let waiting: Array<{ answer: () => void; refuse: () => void }>;
const snapshot = () => ({
  success: true,
  data: { cart: { items: [...server].map(([id, q]) => line(id, q)), bundles: [...boxes] } },
});
/** The server handles the request as it arrives and writes its answer then; the answer travels when the test says so. */
const handled = (apply: () => void) => {
  apply();
  const written = snapshot();
  return new Promise(resolve => {
    waiting.push({
      answer: () => resolve(written),
      refuse: () => resolve({ success: false, error: { code: 'BAD', message: 'no' } }),
    });
  });
};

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
  server = new Map([
    ['a', 2],
    ['b', 1],
  ]);
  boxes = [];
  waiting = [];
  api.getCart.mockReset().mockImplementation(async () => snapshot());
  api.updateCartItem
    .mockReset()
    .mockImplementation((id: string, q: number) => handled(() => server.set(id, q)));
  api.removeCartItem
    .mockReset()
    .mockImplementation((id: string) => handled(() => server.delete(id)));
  api.addToCart.mockReset().mockImplementation(() => handled(() => server.set('z', 1)));
  api.removeCartBundle.mockReset().mockImplementation(() => handled(() => void (boxes = [])));
  api.clearCart.mockReset().mockResolvedValue({ success: true });
});
afterEach(() => cleanup());

let ctx!: ReturnType<typeof useCart>;
function Grab() {
  ctx = useCart();
  return null;
}
const shown = () => Object.fromEntries(ctx.items.map(i => [i.id, i.quantity]));
const mount = async () => {
  render(
    <CartProvider>
      <Grab />
    </CartProvider>
  );
  await act(async () => {});
};
const tap = async (...changes: Array<() => Promise<unknown>>) => {
  for (const change of changes) {
    await act(async () => {
      void change().catch(() => {});
    });
  }
};
const addZ = () => ctx.addItem({ id: 'p-z', name: 'z', price: 5000, slug: 'z' });
const answer = async (which: 'newest' | 'oldest') => {
  while (waiting.length) {
    await act(async () => {
      (which === 'newest' ? waiting.pop()! : waiting.shift()!).answer();
    });
  }
};
const noMoreReads = () => api.getCart.mockRejectedValue(new Error('429'));

describe('a line change beside an add or a bundle removal', () => {
  it('a change answered after a later add does not take the added line off the screen', async () => {
    await mount();
    noMoreReads();
    await tap(() => ctx.updateQuantity('a', 3), addZ);
    await answer('newest');
    expect(shown()).toEqual({ a: 3, b: 1, z: 1 });
  });

  it('an add answered after a later change does not put the old quantity back', async () => {
    await mount();
    noMoreReads();
    await tap(addZ, () => ctx.updateQuantity('a', 3));
    await answer('newest');
    expect(shown()).toEqual({ a: 3, b: 1, z: 1 });
  });

  it('a bundle removal answered after a later change does not put the old quantity back', async () => {
    boxes = [box];
    await mount();
    noMoreReads();
    await tap(
      () => ctx.removeBundle('bx'),
      () => ctx.updateQuantity('a', 3)
    );
    await answer('newest');
    expect(shown()).toEqual({ a: 3, b: 1 });
    expect(ctx.bundles).toEqual([]);
  });

  it('a change answered after a later bundle removal does not put the bundle back', async () => {
    boxes = [box];
    await mount();
    noMoreReads();
    await tap(
      () => ctx.updateQuantity('a', 3),
      () => ctx.removeBundle('bx')
    );
    await answer('newest');
    expect(ctx.bundles).toEqual([]);
  });
});

describe('before any answer is back', () => {
  it('an add does not put a waiting quantity back to the old number', async () => {
    await mount();
    await tap(() => ctx.updateQuantity('a', 3), addZ);
    expect(shown().a).toBe(3);
  });

  it('an add does not bring back a line whose removal waits', async () => {
    await mount();
    await tap(() => ctx.removeItem('a'), addZ);
    expect(shown()).not.toHaveProperty('a');
  });

  it('two bundle removals answered in the wrong order leave neither bundle', async () => {
    const second = { ...box, id: 'by', bundleId: 'y' };
    boxes = [box, second];
    api.removeCartBundle.mockImplementation((id: string) =>
      handled(() => void (boxes = boxes.filter(b => b.id !== id)))
    );
    await mount();
    noMoreReads();
    await tap(
      () => ctx.removeBundle('bx'),
      () => ctx.removeBundle('by')
    );
    await answer('newest');
    expect(ctx.bundles).toEqual([]);
  });
});

describe('a refused removal, skipped taps and a late first read', () => {
  it('a refused removal whose re-read fails too shows the line again', async () => {
    await mount();
    noMoreReads();
    await tap(() => ctx.removeItem('a'));
    await act(async () => {
      waiting.shift()!.refuse();
    });
    expect(shown()).toEqual({ a: 2, b: 1 });
  });

  it('a refused bundle removal whose re-read fails too shows that bundle again, and only that one', async () => {
    const second = { ...box, id: 'by', bundleId: 'y' };
    boxes = [box, second];
    api.removeCartBundle.mockImplementation((id: string) =>
      handled(() => void (boxes = boxes.filter(b => b.id !== id)))
    );
    await mount();
    noMoreReads();
    await tap(
      () => ctx.removeBundle('bx'),
      () => ctx.removeBundle('by')
    );
    await act(async () => {
      waiting.shift()!.refuse();
    });
    expect(ctx.bundles.map(b => b.id)).toEqual(['bx']);
  });

  it('a tap overtaken before it is sent is not sent', async () => {
    await mount();
    await tap(
      () => ctx.updateQuantity('a', 3),
      () => ctx.updateQuantity('a', 4),
      () => ctx.updateQuantity('a', 5)
    );
    await answer('oldest');
    expect(api.updateCartItem.mock.calls.map(c => c[1])).toEqual([3, 5]);
    expect(shown().a).toBe(5);
  });

  it('emptying the cart drops the changes not sent yet', async () => {
    await mount();
    await tap(
      () => ctx.updateQuantity('a', 3),
      () => ctx.updateQuantity('a', 4),
      () => ctx.clearCart()
    );
    await answer('oldest');
    expect(api.updateCartItem).toHaveBeenCalledTimes(1);
  });

  it('a first read that arrives after a newer one is not applied', async () => {
    let release!: () => void;
    api.getCart.mockImplementationOnce(() => {
      const written = snapshot();
      return new Promise(resolve => {
        release = () => resolve(written);
      });
    });
    await mount();
    server.set('a', 6);
    await act(async () => {
      await ctx.syncCartToBackend();
    });
    await act(async () => {
      release();
    });
    expect(shown().a).toBe(6);
  });
});
