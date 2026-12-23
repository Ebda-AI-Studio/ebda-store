// @vitest-environment jsdom
/**
 * YUPA-PIXEL-1221: the AddToCart pixel fired only from the PDP button and the bundle buttons, so every other add
 * (quick-add, related, search, compare, builder, wishlist ...) reported nothing and a Meta Sales campaign saw 0
 * AddToCart. It now fires ONCE, from CartContext, after a CONFIRMED add; a failed add fires nothing; no component
 * calls trackAddToCart itself.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, act, cleanup } from '@testing-library/react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({
  addToCart: vi.fn(),
  addBundleToCart: vi.fn(),
  getCart: vi.fn(),
  track: vi.fn(),
}));

vi.mock('@/lib/api', () => ({
  api: {
    getCart: h.getCart,
    addToCart: h.addToCart,
    addBundleToCart: h.addBundleToCart,
    syncCart: vi.fn(),
  },
}));
vi.mock('../components/MarketingPixels', () => ({ trackAddToCart: h.track }));
vi.mock('@ebda/ui', () => ({
  useToast: () => ({
    addToast: vi.fn(() => 'toast-1'),
    removeToast: vi.fn(),
    updateToast: vi.fn(),
    replaceToast: vi.fn(() => 'toast-2'),
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
  }),
}));
vi.mock('./LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en, language: 'en' }),
}));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));

import { REGION } from '@ebda/shared';
import { CartProvider, useCart } from './CartContext';

let cart: ReturnType<typeof useCart>;
function Grab() {
  cart = useCart();
  return null;
}
const ok = { success: true, data: { cart: { items: [], bundles: [] } } };
const ring = { name: 'Ring', price: 485000, slug: 'ring', id: 'p1', variantId: undefined };

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, '', '/products/ring');
  h.getCart.mockResolvedValue(ok);
  render(
    <CartProvider>
      <Grab />
    </CartProvider>
  );
});
afterEach(cleanup);

describe('AddToCart pixel is fired once, centrally, after a confirmed add', () => {
  it('addItem: exactly one event, product id, value in major units x quantity', async () => {
    h.addToCart.mockResolvedValue(ok);
    await act(async () => {
      await cart.addItem(ring, 3);
    });
    expect(h.track).toHaveBeenCalledTimes(1);
    expect(h.track).toHaveBeenCalledWith({
      contentId: 'p1',
      contentName: 'Ring',
      quantity: 3,
      value: 4850 * 3,
      currency: REGION.currency,
    });
  });

  it('addItem on a variant: the catalogue id is the variant id', async () => {
    h.addToCart.mockResolvedValue(ok);
    await act(async () => {
      await cart.addItem({ ...ring, variantId: 'v9' }, 1);
    });
    expect(h.track).toHaveBeenCalledTimes(1);
    expect(h.track.mock.calls[0][0].contentId).toBe('v9');
  });

  it('a failed add fires nothing', async () => {
    h.addToCart.mockResolvedValue({
      success: false,
      error: { code: 'OUT_OF_STOCK', message: 'no' },
    });
    await act(async () => {
      expect(await cart.addItem(ring, 1)).toBe(false);
    });
    expect(h.track).not.toHaveBeenCalled();
  });

  it('addBundle: exactly one event with the bundle id, name and value', async () => {
    h.addBundleToCart.mockResolvedValue(ok);
    await act(async () => {
      await cart.addBundle('b1', 2, { name: 'Ramadan Box', price: 12000 });
    });
    expect(h.track).toHaveBeenCalledTimes(1);
    expect(h.track).toHaveBeenCalledWith({
      contentId: 'b1',
      contentName: 'Ramadan Box',
      quantity: 2,
      value: 120 * 2,
      currency: REGION.currency,
    });
  });

  it('a failed bundle add fires nothing', async () => {
    h.addBundleToCart.mockResolvedValue({ success: false, error: 'bundle_not_purchasable' });
    await act(async () => {
      expect(await cart.addBundle('b1', 1, { name: 'Box', price: 100 })).toBe(false);
    });
    expect(h.track).not.toHaveBeenCalled();
  });
});

describe('a pixel that throws never changes the cart result', () => {
  const boom = () => {
    throw new Error('pixel blew up');
  };

  it('addItem still resolves true', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.addToCart.mockResolvedValue(ok);
    h.track.mockImplementationOnce(boom);
    await act(async () => {
      expect(await cart.addItem(ring, 1)).toBe(true);
    });
    expect(h.track).toHaveBeenCalledTimes(1);
  });

  it('addBundle still resolves true', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.addBundleToCart.mockResolvedValue(ok);
    h.track.mockImplementationOnce(boom);
    await act(async () => {
      expect(await cart.addBundle('b1', 1, { name: 'Box', price: 100 })).toBe(true);
    });
    expect(h.track).toHaveBeenCalledTimes(1);
  });
});

describe('nothing but the central helper calls trackAddToCart', () => {
  it('no component or page imports trackAddToCart (it would double-fire)', () => {
    const root = join(__dirname, '..');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (
          /\.tsx?$/.test(f) &&
          !/\.test\.tsx?$/.test(f) &&
          /\btrackAddToCart\b/.test(readFileSync(p, 'utf8'))
        )
          hits.push(p.slice(root.length + 1));
      }
    };
    walk(root);
    expect(hits.sort()).toEqual(['components/MarketingPixels.tsx', 'lib/track-cart-add.ts']);
  });
});
