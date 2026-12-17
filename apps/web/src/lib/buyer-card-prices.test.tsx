// @vitest-environment jsdom
/**
 * FOUND 2026-12-16: an approved wholesale buyer saw the RETAIL price on product list cards (the product page showed theirs).
 * The cards now ask for the buyer's price after mount: ONE request per page, none for a signed-out visitor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const auth = vi.hoisted(() => ({
  isAuthenticated: true,
  user: { id: 'buyer-A' } as { id: string } | null,
}));
const resolvePrices = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api: { resolvePrices } }));
vi.mock('../contexts/AuthContext', () => ({ useOptionalAuth: () => ({ ...auth }) }));
vi.mock('../contexts/StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));

import { clearBuyerCardPrices, useBuyerCardPrice } from './buyer-card-prices';
import { withBuyerPrice } from './product-pricing';

function Card({ id, variants }: { id: string; variants?: Array<{ price?: number }> }) {
  const p = useBuyerCardPrice({ id, price: 100, variants });
  return <span data-testid={`p-${id}`}>{p === undefined ? 'retail' : String(p)}</span>;
}

beforeEach(() => {
  vi.useFakeTimers();
  resolvePrices.mockReset();
  auth.isAuthenticated = true;
  auth.user = { id: 'buyer-A' };
  clearBuyerCardPrices();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
};

describe('useBuyerCardPrice', () => {
  it('one page of cards = ONE request; a card shows the buyer price only when it is below retail', async () => {
    resolvePrices.mockResolvedValue({
      success: true,
      data: {
        prices: [
          {
            productId: 'a',
            variantId: null,
            qty: 1,
            unitPrice: 5580,
            listPrice: 6200,
            priceSource: 'group',
          },
          {
            productId: 'b',
            variantId: null,
            qty: 1,
            unitPrice: 4000,
            listPrice: 4000,
            priceSource: 'base',
          },
        ],
      },
    });
    render(
      <>
        <Card id="a" />
        <Card id="b" />
        <Card id="c" />
      </>
    );
    await flush();
    expect(resolvePrices).toHaveBeenCalledTimes(1);
    expect(resolvePrices.mock.calls[0][0]).toEqual([
      { productId: 'a', qty: 1 },
      { productId: 'b', qty: 1 },
      { productId: 'c', qty: 1 },
    ]);
    expect(screen.getByTestId('p-a').textContent).toBe('5580');
    expect(screen.getByTestId('p-b').textContent).toBe('retail'); // same as retail: nothing buyer-specific
    expect(screen.getByTestId('p-c').textContent).toBe('retail'); // not in the answer (another store's id never comes back)
  });

  it('a signed-out visitor makes no request at all', async () => {
    auth.isAuthenticated = false;
    render(<Card id="a" />);
    await flush();
    expect(resolvePrices).not.toHaveBeenCalled();
    expect(screen.getByTestId('p-a').textContent).toBe('retail');
  });

  it('a size without an id cannot be asked for, and a failed request leaves retail', async () => {
    render(<Card id="v" variants={[{ price: 90 }]} />);
    await flush();
    expect(resolvePrices).not.toHaveBeenCalled();
    resolvePrices.mockRejectedValue(new Error('down'));
    render(<Card id="z" />);
    await flush();
    expect(screen.getByTestId('p-z').textContent).toBe('retail');
  });

  it('a failed ask is retried later, not remembered as "no buyer price"', async () => {
    resolvePrices.mockRejectedValueOnce(new Error('down'));
    const { unmount } = render(<Card id="r" />);
    await flush();
    expect(screen.getByTestId('p-r').textContent).toBe('retail');
    unmount();
    resolvePrices.mockResolvedValue({
      success: true,
      data: {
        prices: [
          {
            productId: 'r',
            variantId: null,
            qty: 1,
            unitPrice: 90,
            listPrice: 100,
            priceSource: 'group',
          },
        ],
      },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    render(<Card id="r" />);
    await flush();
    expect(screen.getByTestId('p-r').textContent).toBe('90');
  });

  it('an answer that lands after sign-out is dropped', async () => {
    let release: (v: unknown) => void = () => undefined;
    resolvePrices.mockReturnValue(new Promise(r => (release = r)));
    render(<Card id="s" />);
    await flush(); // request in flight
    clearBuyerCardPrices(); // sign-out
    release({
      success: true,
      data: {
        prices: [
          {
            productId: 's',
            variantId: null,
            qty: 1,
            unitPrice: 90,
            listPrice: 100,
            priceSource: 'group',
          },
        ],
      },
    });
    await flush();
    expect(screen.getByTestId('p-s').textContent).toBe('retail');
  });

  it("buyer B never sees buyer A's price for the same product in the same tab, even when nothing cleared the cache (round 6)", async () => {
    const answer = (unitPrice: number) => ({
      success: true,
      data: {
        prices: [
          {
            productId: 'p',
            variantId: null,
            qty: 1,
            unitPrice,
            listPrice: 100,
            priceSource: 'group',
          },
        ],
      },
    });
    resolvePrices.mockResolvedValue(answer(60)); // A's private price
    const a = render(<Card id="p" />);
    await flush();
    expect(screen.getByTestId('p-p').textContent).toBe('60');
    a.unmount(); // A browses on, no card on screen when A signs out; nothing calls clearBuyerCardPrices
    auth.user = { id: 'buyer-B' };
    resolvePrices.mockResolvedValue({ success: true, data: { prices: [] } }); // B has no private price
    render(<Card id="p" />);
    // before B's own answer arrives, A's price must not be shown
    expect(screen.getByTestId('p-p').textContent).toBe('retail');
    await flush();
    expect(screen.getByTestId('p-p').textContent).toBe('retail');
    expect(resolvePrices).toHaveBeenCalledTimes(2); // B asked for itself, never reused A's answer
  });

  it('more than 50 ids go in chunks of 50', async () => {
    resolvePrices.mockResolvedValue({ success: true, data: { prices: [] } });
    render(
      <>
        {Array.from({ length: 51 }, (_, i) => (
          <Card key={i} id={`m${i}`} />
        ))}
      </>
    );
    await flush();
    expect(resolvePrices.mock.calls.map(c => c[0].length)).toEqual([50, 1]);
  });
});

describe('withBuyerPrice', () => {
  const single = { mode: 'single', displayPrice: 6200, displayCompare: null };
  it('buyer price becomes the price and retail the struck-through one', () => {
    expect(withBuyerPrice(single, 5580)).toMatchObject({
      displayPrice: 5580,
      displayCompare: 6200,
    });
  });
  it('a from-price stays a from-price', () => {
    const from = { mode: 'fromMin', displayPrice: 6200, displayCompare: null };
    expect(withBuyerPrice(from, 5580)).toEqual({
      mode: 'fromMin',
      displayPrice: 5580,
      displayCompare: 6200,
    });
  });
  it('leaves an equal or higher price, and no answer alone', () => {
    expect(withBuyerPrice(single, 6200)).toBe(single);
    expect(withBuyerPrice(single, undefined)).toBe(single);
  });
});

import { useBuyerCardPrices } from './buyer-card-prices';

function Row({ products }: { products: Array<{ id: string; variants?: Array<{ id: string }> }> }) {
  const m = useBuyerCardPrices(products.map(p => ({ price: 100, ...p })));
  return <span data-testid="map">{JSON.stringify([...m.entries()])}</span>;
}

describe('useBuyerCardPrices (carousels, looks, routines: the list at once)', () => {
  it('asks once, one line per product, and returns the buyer prices', async () => {
    resolvePrices.mockResolvedValue({
      success: true,
      data: {
        prices: [
          {
            productId: 'a',
            variantId: null,
            qty: 1,
            unitPrice: 90,
            listPrice: 100,
            priceSource: 'group',
          },
        ],
      },
    });
    // `v`: its one size follows the product's price, so the product is the line asked for
    render(<Row products={[{ id: 'a' }, { id: 'b' }, { id: 'v', variants: [{ id: 's' }] }]} />);
    await flush();
    expect(resolvePrices).toHaveBeenCalledTimes(1);
    expect(resolvePrices.mock.calls[0][0].map((i: { productId: string }) => i.productId)).toEqual([
      'a',
      'b',
      'v',
    ]);
    expect(screen.getByTestId('map').textContent).toBe('[["a",90]]');
  });
  it('a signed-out visitor gets an empty map and no request', async () => {
    auth.isAuthenticated = false;
    render(<Row products={[{ id: 'a' }]} />);
    await flush();
    expect(resolvePrices).not.toHaveBeenCalled();
    expect(screen.getByTestId('map').textContent).toBe('[]');
  });
});
