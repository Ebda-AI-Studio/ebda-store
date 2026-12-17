// @vitest-environment jsdom
/**
 * Round 7 (store#1498 review): the round-6 tests MOCKED the AuthContext and so missed that, on a hard load, the cards ask
 * BEFORE the AuthProvider's identity effect runs (child effects first) and that effect then forgot their asks: member prices
 * never showed. These tests use the REAL AuthProvider and the REAL card hook; only the network (the api module) and the store
 * context are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getProfile: vi.fn(),
  logout: vi.fn(),
  login: vi.fn(),
  resolvePrices: vi.fn(),
}));
vi.mock('./api', async importOriginal => ({
  ...(await importOriginal<object>()),
  api: {
    getProfile: mocks.getProfile,
    logout: mocks.logout,
    login: mocks.login,
    resolvePrices: mocks.resolvePrices,
  },
  getProfileWithMountRetries: mocks.getProfile,
}));
vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<object>()),
  api: {
    getProfile: mocks.getProfile,
    logout: mocks.logout,
    login: mocks.login,
    resolvePrices: mocks.resolvePrices,
  },
  getProfileWithMountRetries: mocks.getProfile,
}));
vi.mock('../contexts/StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/ar/products' }));

function storage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}
vi.stubGlobal('localStorage', storage());
vi.stubGlobal('sessionStorage', storage());

import { AuthProvider, useAuth } from '../contexts/AuthContext';
import { useBuyerCardPrice } from './buyer-card-prices';

const priceFor = (productId: string, unitPrice: number) => ({
  success: true,
  data: {
    prices: [
      { productId, variantId: null, qty: 1, unitPrice, listPrice: 100, priceSource: 'group' },
    ],
  },
});
const user = (id: string) => ({ success: true, data: { user: { id, role: 'customer' } } });

let auth: ReturnType<typeof useAuth>;
function Card({ id }: { id: string }) {
  auth = useAuth();
  const p = useBuyerCardPrice({ id, price: 100 });
  return <span data-testid="price">{p === undefined ? 'retail' : String(p)}</span>;
}
const page = () => (
  <AuthProvider>
    <Card id="p1" />
  </AuthProvider>
);

beforeEach(() => {
  mocks.getProfile.mockReset();
  mocks.logout.mockReset().mockResolvedValue(undefined);
  mocks.login.mockReset();
  mocks.resolvePrices.mockReset();
  localStorage.setItem('hadSession', '1');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

describe('member prices on a hard load', () => {
  it('guest -> buyer after the session check: the card asks and shows the member price (round 7)', async () => {
    mocks.getProfile.mockResolvedValue(user('buyer-A'));
    mocks.resolvePrices.mockResolvedValue(priceFor('p1', 60));
    render(page());
    expect(screen.getByTestId('price').textContent).toBe('retail'); // first paint: guest
    await waitFor(() => expect(screen.getByTestId('price').textContent).toBe('60'));
    expect(mocks.resolvePrices).toHaveBeenCalled();
  });

  it('a guest never asks', async () => {
    mocks.getProfile.mockResolvedValue({ success: false, status: 401 });
    localStorage.clear();
    render(page());
    await act(async () => {
      await new Promise(r => setTimeout(r, 120));
    });
    expect(mocks.resolvePrices).not.toHaveBeenCalled();
    expect(screen.getByTestId('price').textContent).toBe('retail');
  });
});

describe('buyer A -> B in one tab (the leak test stays green with the real provider)', () => {
  it("B never sees A's price, even when no card was mounted at sign-out", async () => {
    mocks.getProfile.mockResolvedValue(user('buyer-A'));
    mocks.resolvePrices.mockResolvedValue(priceFor('p1', 60)); // A's private price
    const first = render(page());
    await waitFor(() => expect(screen.getByTestId('price').textContent).toBe('60'));
    // A signs out on a page with NO product card (the card unmounts, the provider stays: model it with a second tree)
    first.unmount();
    let gate: ReturnType<typeof useAuth>;
    function Gate() {
      gate = useAuth();
      return null;
    }
    const second = render(
      <AuthProvider>
        <Gate />
      </AuthProvider>
    );
    await act(async () => {});
    await act(async () => gate.logout());
    // B signs in
    mocks.login.mockResolvedValue(user('buyer-B'));
    mocks.resolvePrices.mockResolvedValue({ success: true, data: { prices: [] } }); // B has no private price
    await act(async () => void (await gate.login('b@example.test', 'pw')));
    second.unmount();
    // B browses: a card mounts for the same product
    mocks.getProfile.mockResolvedValue(user('buyer-B'));
    render(page());
    expect(screen.getByTestId('price').textContent).toBe('retail');
    await waitFor(() => expect(mocks.resolvePrices).toHaveBeenCalled());
    await act(async () => {
      await new Promise(r => setTimeout(r, 120));
    });
    expect(screen.getByTestId('price').textContent).toBe('retail'); // never A's 60
  });

  it('sign-out with the card mounted: the price goes at once, and a re-login re-asks', async () => {
    mocks.getProfile.mockResolvedValue(user('buyer-A'));
    mocks.resolvePrices.mockResolvedValue(priceFor('p1', 60));
    render(page());
    await waitFor(() => expect(screen.getByTestId('price').textContent).toBe('60'));
    await act(async () => auth.logout());
    expect(screen.getByTestId('price').textContent).toBe('retail');
    mocks.login.mockResolvedValue(user('buyer-B'));
    mocks.resolvePrices.mockResolvedValue(priceFor('p1', 70)); // B's own price
    await act(async () => void (await auth.login('b@example.test', 'pw')));
    await waitFor(() => expect(screen.getByTestId('price').textContent).toBe('70'));
  });
});
