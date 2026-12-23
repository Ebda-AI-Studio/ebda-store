// @vitest-environment jsdom
/**
 * Review of #938 (B2, R1, R2): the "added" message links to the cart while adds may still be under way. Leaving then can lose or
 * double a product. The rule: the link of EVERY open message works only when NO add is without an answer; until then "adding"
 * stands in its place, a tap there does nothing (also not later), and nothing ever takes the shopper to another page by itself.
 * The real toast is rendered, against a small server that keeps the cart: an add lands when the test says so, and is answered with
 * the cart of THAT moment, so crossed answers are the real ones.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, act, cleanup, screen, fireEvent } from '@testing-library/react';

const h = vi.hoisted(() => ({
  addToCart: vi.fn(),
  addBundleToCart: vi.fn(),
  getCart: vi.fn(),
  syncCart: vi.fn(),
  removeCartItem: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api: h }));
vi.mock('./LanguageContext', () => ({
  useLanguage: () => ({ t: (_en: string, ar: string) => ar, language: 'ar' }),
}));
vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));

import { ToastProvider } from '@ebda/ui';
import { CartProvider, useCart } from './CartContext';

const KEY = 'ebda-store-cart:store-1';
const LINK = 'شوف السلة';
const ADDING = 'بنضيف…';
const product = (id: string) => ({ id, name: id, nameAr: `منتج ${id}`, price: 100, slug: id });
const [A, B, C] = ['pA', 'pB', 'pC'].map(product) as [
  ReturnType<typeof product>,
  ReturnType<typeof product>,
  ReturnType<typeof product>,
];

/** The server's cart: product id -> quantity. */
let server: Map<string, number>;
const serverCart = () => ({
  success: true,
  data: {
    cart: {
      items: [...server].map(([id, quantity]) => ({
        id: `line-${id}`,
        productId: id,
        quantity,
        variantId: null,
        product: { ...product(id), images: [] },
      })),
      bundles: [],
    },
  },
});
interface Sent {
  id: string;
  /** The add reaches the server's cart; the answer (with the cart of this moment) is still on its way. */
  land: () => void;
  answer: (v?: unknown) => Promise<void>;
}
let sent: Sent[];
const refusal = (code: string) => ({ success: false, error: { code, message: 'x' } });

let cart: ReturnType<typeof useCart>;
function Grab() {
  cart = useCart();
  return null;
}
async function mount() {
  const view = render(
    <ToastProvider>
      <CartProvider>
        <Grab />
      </CartProvider>
    </ToastProvider>
  );
  await act(async () => {});
  return view;
}
const add = (p: typeof A, quantity = 1) => act(() => void cart.addItem(p, quantity));
const links = () => screen.queryAllByRole('link', { name: LINK });
/** Adding is shown where the link will be (the hidden word of an active link does not count). */
const adding = () =>
  screen.queryAllByText(ADDING).filter(e => e.getAttribute('aria-hidden') !== 'true');
const shown = () => Object.fromEntries(cart.items.map(i => [i.productId, i.quantity]));
const stored = () =>
  Object.fromEntries(
    (
      JSON.parse(localStorage.getItem(KEY) ?? '[]') as Array<{
        productId: string;
        quantity: number;
      }>
    ).map(i => [i.productId, i.quantity])
  );

beforeEach(() => {
  vi.clearAllMocks();
  const mem = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    },
  });
  server = new Map();
  sent = [];
  window.history.pushState({}, '', '/ar/products/ring');
  h.getCart.mockImplementation(async () => serverCart());
  h.syncCart.mockImplementation(async (items: Array<{ productId: string; quantity: number }>) => {
    for (const i of items) server.set(i.productId, (server.get(i.productId) ?? 0) + i.quantity);
    return serverCart();
  });
  h.addToCart.mockImplementation(
    (id: string, quantity: number) =>
      new Promise(resolve => {
        let landedCart: unknown;
        const land = () => {
          server.set(id, (server.get(id) ?? 0) + quantity);
          landedCart = serverCart();
        };
        sent.push({
          id,
          land,
          answer: async v => {
            if (!v && !landedCart) land();
            await act(async () => resolve(v ?? landedCart));
          },
        });
      })
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the cart link works only when no add is under way', () => {
  it('one add: "adding" first, a tap there does nothing, then a real link in the language of the page', async () => {
    await mount();
    add(A);
    expect(screen.getByText('اتضاف للسلة')).toBeTruthy(); // at once
    expect(links()).toHaveLength(0);
    fireEvent.click(adding()[0]!);
    expect(screen.getByText('اتضاف للسلة')).toBeTruthy(); // the tap does not close the message either
    const before = window.location.href;
    await sent[0]!.answer();
    expect(window.location.href).toBe(before); // and nothing jumps later
    expect(links().map(l => l.getAttribute('href'))).toEqual(['/ar/cart']);
    expect(adding()).toHaveLength(0);
    expect(h.getCart).toHaveBeenCalledTimes(1); // one add alone needs no extra read
  });

  it('R1 case 1: A accepted and its message open, B under way: the link of A is taken back until B is accepted', async () => {
    await mount();
    add(A);
    await sent[0]!.answer();
    expect(links()).toHaveLength(1);
    add(B);
    expect(links()).toHaveLength(0);
    expect(adding()).toHaveLength(2);
    await sent[1]!.answer();
    expect(links()).toHaveLength(2);
  });

  it.each([
    ['in order', [0, 1]],
    ['the first is the slow one (R1 case 2)', [1, 0]],
  ])('two adds, %s: no link before the last answer, each product once', async (_n, order) => {
    await mount();
    add(A);
    add(B);
    await sent[order[0]!]!.answer();
    expect(links()).toHaveLength(0);
    expect(shown()).toEqual({ pA: 1, pB: 1 }); // the first answer does not wipe the other product
    await sent[order[1]!]!.answer();
    expect(links()).toHaveLength(2);
    expect(shown()).toEqual({ pA: 1, pB: 1 });
  });

  it.each([[[0, 1, 2]], [[2, 1, 0]]])('three adds answered in the order %j', async order => {
    await mount();
    for (const p of [A, B, C]) add(p);
    for (const i of order.slice(0, 2)) {
      await sent[i]!.answer();
      expect(links()).toHaveLength(0);
      expect(shown()).toEqual({ pA: 1, pB: 1, pC: 1 });
    }
    await sent[order[2]!]!.answer();
    expect(links()).toHaveLength(3);
    expect(shown()).toEqual({ pA: 1, pB: 1, pC: 1 });
  });

  it('crossed answers: the older cart arrives last and does not remove a product', async () => {
    await mount();
    add(A);
    add(B);
    sent[0]!.land(); // its answer holds A only
    sent[1]!.land();
    await sent[1]!.answer();
    await sent[0]!.answer();
    expect(shown()).toEqual({ pA: 1, pB: 1 });
  });

  it('the same product twice: two, never one or three', async () => {
    server.set('pA', 1);
    await mount();
    add(A);
    add(A);
    expect(shown()).toEqual({ pA: 3 });
    sent[0]!.land();
    sent[1]!.land(); // its answer already holds both
    await sent[1]!.answer();
    expect(shown()).toEqual({ pA: 3 });
    await sent[0]!.answer();
    expect(shown()).toEqual({ pA: 3 });
    expect(h.addToCart).toHaveBeenCalledTimes(2);
  });

  it('a bundle under way holds the links too', async () => {
    let answer!: (v: unknown) => void;
    h.addBundleToCart.mockImplementation(() => new Promise(r => (answer = r)));
    await mount();
    add(A);
    await sent[0]!.answer();
    act(() => void cart.addBundle('b1', 1));
    expect(links()).toHaveLength(0);
    await act(async () => answer(serverCart()));
    expect(links()).toHaveLength(1);
  });

  it('S5: more than 20 messages wait at once: every one gets its link, none keeps "adding"', async () => {
    await mount();
    for (let i = 0; i < 22; i++) add(product(`p${i}`));
    expect(adding()).toHaveLength(22);
    for (const s of sent) await s.answer();
    expect(adding()).toHaveLength(0);
    expect(links()).toHaveLength(22);
  });

  it('a message that waits does not close by itself; its 4 seconds start when the link works', async () => {
    vi.useFakeTimers();
    await mount();
    add(A);
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    expect(adding()).toHaveLength(1);
    await sent[0]!.answer();
    expect(links()).toHaveLength(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(4100)));
    expect(links()).toHaveLength(0);
  });
});

describe('an add that fails', () => {
  it('turns its own message into the true error; the other product stays and gets its link', async () => {
    await mount();
    add(A);
    add(B);
    await sent[0]!.answer(refusal('INSUFFICIENT_INVENTORY'));
    const alert = screen.getByRole('alert').textContent;
    expect(alert).toContain('منتج pA');
    expect(alert).toContain('مفيش أكتر من الكمية دي متاحة دلوقتي.');
    expect(screen.getAllByText('اتضاف للسلة')).toHaveLength(1); // only B still says "added"
    expect(shown()).toEqual({ pB: 1 });
    expect(links()).toHaveLength(0);
    await sent[1]!.answer();
    expect(links()).toHaveLength(1);
    expect(shown()).toEqual({ pB: 1 });
  });

  it('refused last: the accepted one gets its link', async () => {
    await mount();
    add(A);
    add(B);
    await sent[0]!.answer();
    await sent[1]!.answer(refusal('NOT_FOUND'));
    expect(screen.getByRole('alert').textContent).toContain('المنتج ده مبقاش متاح.');
    expect(links()).toHaveLength(1);
    expect(shown()).toEqual({ pA: 1 });
  });

  it('options are missing: a message with a link to the product, never a jump', async () => {
    await mount();
    const before = window.location.href;
    add(A);
    await sent[0]!.answer(refusal('VARIANT_REQUIRED'));
    expect(window.location.href).toBe(before);
    expect(screen.getByRole('link', { name: 'افتح المنتج' }).getAttribute('href')).toBe(
      '/ar/products/pA'
    );
    expect(shown()).toEqual({});
  });

  it('the connection broke AFTER the add landed: it counts as added, no "try again" that would double it', async () => {
    await mount();
    add(A);
    sent[0]!.land();
    await sent[0]!.answer(refusal('NETWORK_ERROR'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(links()).toHaveLength(1);
    expect(shown()).toEqual({ pA: 1 });
  });

  it('never answered: after 20 seconds a clear next step, and the other product gets its link', async () => {
    vi.useFakeTimers();
    await mount();
    add(A);
    add(B);
    await sent[1]!.answer();
    expect(links()).toHaveLength(0);
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_100)));
    expect(screen.getByRole('alert').textContent).toContain('راجع سلتك قبل ما تضيفه تاني');
    expect((h.addToCart.mock.calls[0]![4] as AbortSignal).aborted).toBe(true);
    expect(links()).toHaveLength(2); // B's message, and the one that asks to look at the cart
    expect(shown()).toEqual({ pB: 1 });
  });
});

describe('leaving the page while an add is under way (a full page load)', () => {
  it('empty cart: the next page waits for the add, shows it once and never sends it again', async () => {
    vi.useFakeTimers();
    const first = await mount();
    add(A);
    await act(async () => {});
    expect(stored()).toEqual({}); // what /cart/sync would send: not the add under way
    first.unmount();
    await mount(); // the next page; the add has not landed yet
    expect(shown()).toEqual({ pA: 1 });
    expect(h.syncCart).not.toHaveBeenCalled();
    sent[0]!.land(); // the browser finished it (keepalive)
    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
    expect(shown()).toEqual({ pA: 1 });
    expect(server).toEqual(new Map([['pA', 1]]));
    expect(h.syncCart).not.toHaveBeenCalled();
    expect(h.addToCart).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(localStorage.getItem(`${KEY}:adding`)).toBeNull();
    expect(stored()).toEqual({ pA: 1 });
  });

  it('an old local cart is still sent to an empty server cart, without the add under way', async () => {
    vi.useFakeTimers();
    server.set('pB', 2);
    const first = await mount();
    add(A);
    add(B);
    await act(async () => {});
    first.unmount();
    server.clear(); // the server cart expired
    await mount();
    for (const s of sent) s.land();
    await act(async () => void (await vi.advanceTimersByTimeAsync(3000)));
    expect(server).toEqual(
      new Map([
        ['pB', 3],
        ['pA', 1],
      ])
    );
    expect(shown()).toEqual({ pA: 1, pB: 3 });
  });

  it('the add never lands: the next page says so instead of showing a product that is not there', async () => {
    vi.useFakeTimers();
    const first = await mount();
    add(A);
    await act(async () => {});
    first.unmount();
    await mount();
    await act(async () => void (await vi.advanceTimersByTimeAsync(22_000)));
    expect(screen.getByRole('alert').textContent).toContain('منتج pA');
    expect(shown()).toEqual({});
    expect(h.addToCart).toHaveBeenCalledTimes(1);
  });

  it('S2: the next page cannot read the cart either (no answer at all): it says so within 25 seconds', async () => {
    vi.useFakeTimers();
    const first = await mount();
    add(A);
    await act(async () => {});
    first.unmount();
    h.getCart.mockImplementation(() => new Promise(() => {}));
    await mount();
    await act(async () => void (await vi.advanceTimersByTimeAsync(25_000)));
    expect(screen.getByRole('alert').textContent).toContain('منتج pA');
    expect(adding()).toHaveLength(0);
    expect(h.addToCart).toHaveBeenCalledTimes(1);
  });

  it('a product removed at once after it was added does not come back while another add is under way', async () => {
    h.removeCartItem.mockImplementation(async () => {
      server.delete('pA');
      return serverCart();
    });
    await mount();
    add(A);
    add(B);
    await sent[0]!.answer();
    await act(async () => void (await cart.removeItem('line-pA')));
    expect(shown()).toEqual({ pB: 1 });
    await sent[1]!.answer();
    expect(shown()).toEqual({ pB: 1 });
  });
});
