// @vitest-environment jsdom
/**
 * Quick quantity taps: answers carry the WHOLE cart, so an older one must never replace a newer one, on screen or on the
 * server (the order is placed from the server's cart). The last tap wins; a failed newer change falls back to what the
 * server really has.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';

const api = vi.hoisted(() => ({
  getCart: vi.fn(),
  syncCart: vi.fn(),
  updateCartItem: vi.fn(),
  removeCartItem: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api }));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ toast: vi.fn() }) }));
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

/** The fake server: what it really holds, and the requests it has not answered yet. */
let server: Map<string, number>;
let waiting: Array<{ answer: () => void; refuse: () => void }>;
const snapshot = () => ({
  success: true,
  data: { cart: { items: [...server].map(([id, q]) => line(id, q)) } },
});
const refusal = { success: false, error: { code: 'BAD', message: 'no' } };
/** A request the server handles (and answers) only when the test says so. A line it no longer holds is refused. */
const later = (id: string, apply: () => void) =>
  new Promise(resolve => {
    waiting.push({
      answer: () => {
        if (!server.has(id)) return resolve(refusal);
        apply();
        resolve(snapshot());
      },
      refuse: () => resolve(refusal),
    });
  });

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
  waiting = [];
  api.getCart.mockReset().mockImplementation(async () => snapshot());
  api.updateCartItem
    .mockReset()
    .mockImplementation((id: string, q: number) => later(id, () => server.set(id, q)));
  api.removeCartItem
    .mockReset()
    .mockImplementation((id: string) => later(id, () => server.delete(id)));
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
  expect(shown()).toEqual({ a: 2, b: 1 });
};
const tap = async (...changes: Array<() => Promise<void>>) => {
  for (const change of changes) {
    await act(async () => {
      void change().catch(() => {});
    });
  }
};
/** Answers the newest request the server has, until it has none: the worst order it can pick. */
const answerNewestFirst = async () => {
  while (waiting.length) {
    await act(async () => {
      waiting.pop()!.answer();
    });
  }
};

describe('quick quantity changes', () => {
  it('the last tap wins on screen and on the server, whatever order the answers come in', async () => {
    await mount();
    await tap(
      () => ctx.updateQuantity('a', 3),
      () => ctx.updateQuantity('a', 4)
    );
    expect(shown().a).toBe(4);
    await answerNewestFirst();
    expect(shown().a).toBe(4);
    expect(server.get('a')).toBe(4);
  });

  it('an older answer does not put the old number back while a newer change waits; a refused one falls back to the server', async () => {
    await mount();
    await tap(
      () => ctx.updateQuantity('a', 3),
      () => ctx.updateQuantity('a', 4)
    );
    await act(async () => {
      waiting.shift()!.answer();
    });
    expect(shown().a).toBe(4);
    api.getCart.mockRejectedValue(new Error('429'));
    await act(async () => {
      waiting.shift()!.refuse();
    });
    expect(shown().a).toBe(3);
    expect(server.get('a')).toBe(3);
  });

  it("two lines: an answer that does not yet know the other line's change cannot undo it", async () => {
    await mount();
    // the server handles each change as it arrives and writes its answer then; the answers travel back b first
    api.updateCartItem.mockImplementation((id: string, q: number) => {
      server.set(id, q);
      const written = snapshot();
      return new Promise(resolve => {
        waiting.push({ answer: () => resolve(written), refuse: () => {} });
      });
    });
    api.getCart.mockRejectedValue(new Error('429'));
    await tap(
      () => ctx.updateQuantity('a', 3),
      () => ctx.updateQuantity('b', 5)
    );
    await answerNewestFirst();
    expect(shown()).toEqual({ a: 3, b: 5 });
  });

  it('an older quantity answer does not bring back a line whose removal still waits', async () => {
    await mount();
    await tap(
      () => ctx.updateQuantity('a', 3),
      () => ctx.removeItem('a')
    );
    await act(async () => {
      waiting.shift()!.answer();
    });
    expect(shown()).toEqual({ b: 1 });
    await answerNewestFirst();
    expect(shown()).toEqual({ b: 1 });
    expect(server.has('a')).toBe(false);
  });

  /** The next re-read is written from what the server holds when it is asked, and arrives when `release` is called. */
  const holdNextRead = () => {
    const held = { release: () => {} };
    api.getCart.mockImplementationOnce(() => {
      const written = snapshot();
      return new Promise(resolve => {
        held.release = () => resolve(written);
      });
    });
    return held;
  };
  const step = (fn: () => void) =>
    act(async () => {
      fn();
    });

  it('a re-read overtaken twice in a row is dropped, never applied', async () => {
    await mount();
    const first = holdNextRead();
    const second = holdNextRead();
    await tap(
      () => ctx.updateQuantity('a', 3),
      () => ctx.updateQuantity('a', 5)
    );
    await step(() => waiting.shift()!.refuse());
    await step(() => waiting.shift()!.answer());
    await step(() => first.release());
    await tap(() => ctx.updateQuantity('a', 7));
    await step(() => waiting.shift()!.answer());
    await step(() => second.release());
    expect(shown().a).toBe(7);
  });

  it('a read that started earlier and arrives later is not applied over a newer one', async () => {
    await mount();
    const slow = holdNextRead();
    await tap(() => ctx.syncCartToBackend());
    server.set('a', 6);
    await step(() => void ctx.syncCartToBackend());
    expect(shown().a).toBe(6);
    await step(() => slow.release());
    expect(shown().a).toBe(6);
  });

  it('a slow re-read after a refused change does not undo a later tap that was answered meanwhile', async () => {
    await mount();
    let release!: () => void;
    // the re-read is written now, when the server still holds 2, and arrives after the next change is answered
    api.getCart.mockImplementationOnce(() => {
      const written = snapshot();
      return new Promise(resolve => {
        release = () => resolve(written);
      });
    });
    await tap(
      () => ctx.updateQuantity('a', 3),
      () => ctx.updateQuantity('a', 5)
    );
    await act(async () => {
      waiting.shift()!.refuse();
    });
    await act(async () => {
      waiting.shift()!.answer();
    });
    await act(async () => {
      release();
    });
    expect(shown().a).toBe(5);
    expect(server.get('a')).toBe(5);
  });
});
