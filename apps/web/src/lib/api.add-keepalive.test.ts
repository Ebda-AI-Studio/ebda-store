// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';

afterEach(() => vi.unstubAllGlobals());

describe('an add to the cart survives leaving the page', () => {
  it.each([
    ['a product', () => api.addToCart('p1', 2), '/public/cart/items'],
    ['a bundle', () => api.addBundleToCart('b1', 1), '/public/cart/bundles'],
  ])('%s is sent once, with keepalive', async (_n, send, path) => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    });
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ success: true, data: { cart: { items: [] } } })
    );
    vi.stubGlobal('fetch', fetched);
    expect((await send()).success).toBe(true);
    expect(fetched).toHaveBeenCalledTimes(1);
    const [url, init] = fetched.mock.calls[0]!;
    expect(String(url).endsWith(path)).toBe(true);
    expect(init?.keepalive).toBe(true);
    expect(init?.signal).toBeInstanceOf(AbortSignal); // the general time limit stays when the caller brings none
  });
});
