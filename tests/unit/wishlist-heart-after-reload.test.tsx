// @vitest-environment jsdom
/**
 * WISHLIST-HEART-1222: after a reload the heart of a saved product was empty, so it could not be removed from the heart. The real
 * AuthProvider and the real card; only the network and the store context are stand-ins (the provider clears per-shopper caches in
 * an effect that runs AFTER the cards ask, which a mocked provider would hide).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

const net = vi.hoisted(() => ({
  profile: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  login: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  get: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  post: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  del: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
}));

vi.mock('../../apps/web/src/lib/api', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getProfileWithMountRetries: () => net.profile(),
  api: {
    getProfile: () => net.profile(),
    login: () => net.login(),
    logout: async () => undefined,
    resolvePrices: async () => ({ success: true, data: { prices: [] } }),
    get: (...a: unknown[]) => net.get(...a),
    post: (...a: unknown[]) => net.post(...a),
    delete: (...a: unknown[]) => net.del(...a),
  },
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's1', theme: {} }, layout: null }),
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => 'qamar',
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useLanguage: () => ({ language: 'en', isRtl: false, t: (en: string) => en }),
}));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ src, alt }: { src: string; alt?: string }) => <img src={src} alt={alt} />,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, prefetch: () => {}, replace: () => {} }),
  usePathname: () => '/products',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    children,
    prefetch: _p,
    ...rest
  }: React.PropsWithChildren<{ href: string; prefetch?: boolean }>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { AuthProvider, useAuth } from '../../apps/web/src/contexts/AuthContext';
import { identityChanged } from '../../apps/web/src/lib/identity-change';
import { StorefrontProductCard } from '../../apps/web/src/templates/shared/StorefrontProductCard';

const shopper = (id: string) => ({ success: true, data: { user: { id, role: 'customer' } } });
const list = (...ids: string[]) => ({
  success: true,
  data: { items: ids.map(id => ({ id: `w-${id}`, product: { id } })), isPublic: false },
});

let auth: ReturnType<typeof useAuth>;
function Page({ ids }: { ids: string[] }) {
  auth = useAuth();
  return (
    <>
      {ids.map((id, i) => (
        <StorefrontProductCard
          key={i}
          product={{ id, slug: id, name: id, price: 25_000, images: [] }}
          currency="EGP"
          pack="qamar"
        />
      ))}
    </>
  );
}

/** A page opened from nothing, as after a reload: the tab remembers no shopper and no list. */
async function open(...ids: string[]) {
  identityChanged();
  await act(async () => {
    render(
      <AuthProvider>
        <Page ids={ids} />
      </AuthProvider>
    );
  });
}
const hearts = () => [
  ...document.querySelectorAll<HTMLButtonElement>('[data-card-chrome="heart"]'),
];
const filled = () => hearts().map(h => h.getAttribute('aria-pressed') === 'true');
const tap = (i: number) =>
  act(async () => {
    fireEvent.click(hearts()[i]!);
  });

beforeEach(() => {
  const m = new Map<string, string>([['hadSession', '1']]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  });
  net.profile = vi.fn(async () => shopper('u1'));
  net.login = vi.fn(async () => shopper('u2'));
  net.get = vi.fn(async () => list('p1'));
  net.post = vi.fn(async () => ({ success: true }));
  net.del = vi.fn(async () => ({ success: true }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the heart after a reload', () => {
  it('is filled for a saved product only, and one tap removes it', async () => {
    await open('p1', 'p2');
    expect(filled()).toEqual([true, false]);
    await tap(0);
    expect(net.del).toHaveBeenCalledWith('/wishlist/product/p1');
    expect(net.post).not.toHaveBeenCalled();
    expect(filled()).toEqual([false, false]);
  });

  it('two cards of one product fill and empty together', async () => {
    await open('p2', 'p2');
    await tap(0);
    expect(filled()).toEqual([true, true]);
    await tap(1);
    expect(filled()).toEqual([false, false]);
  });

  it('a page of cards asks for the list once per sign-in, by ids alone', async () => {
    await open('p1', 'p2', 'p3', 'p4');
    expect(net.get.mock.calls.map(c => c[0])).toEqual(['/wishlist?view=ids']);
  });

  it('a guest asks for nothing', async () => {
    localStorage.clear();
    await open('p1');
    expect(net.get).not.toHaveBeenCalled();
    expect(filled()).toEqual([false]);
  });

  it('a removal the server refused leaves the heart filled', async () => {
    net.del = vi.fn(async () => ({ success: false, error: { code: 'NETWORK_ERROR' } }));
    await open('p1');
    await tap(0);
    expect(filled()).toEqual([true]);
  });

  it('a list that did not load leaves the heart empty and usable', async () => {
    net.get = vi.fn(async () => ({ success: false, error: { code: 'TIMEOUT' } }));
    await open('p1');
    expect(filled()).toEqual([false]);
    await tap(0);
    expect(filled()).toEqual([true]);
  });

  it('a tap made before the list is in is not undone by it', async () => {
    let answer: (v: unknown) => void = () => {};
    net.get = vi.fn(() => new Promise(resolve => (answer = resolve)));
    await open('p2');
    await tap(0);
    await act(async () => answer(list()));
    expect(filled()).toEqual([true]);
  });

  it('the next shopper on the same tab does not see the hearts of the one before', async () => {
    await open('p1');
    expect(filled()).toEqual([true]);
    await act(async () => auth.logout());
    expect(filled()).toEqual([false]);
    net.get = vi.fn(async () => list('p9'));
    await act(async () => void (await auth.login('b@example.test', 'pw')));
    expect(filled()).toEqual([false]);
  });

  it('a save answered after the next shopper signed in does not fill their heart', async () => {
    let answer: (v: unknown) => void = () => {};
    net.post = vi.fn(() => new Promise(resolve => (answer = resolve)));
    await open('p2', 'p2');
    await tap(0);
    await act(async () => auth.logout());
    net.get = vi.fn(async () => list('p9'));
    await act(async () => void (await auth.login('b@example.test', 'pw')));
    await act(async () => answer({ success: true }));
    expect(filled()).toEqual([false, false]);
  });
});
