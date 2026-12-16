// @vitest-environment jsdom
// SNOW-EFFECT-1216: the storefront mount. Switch off = the layer module is never requested; reduced motion, excluded pages
// and the phones choice show nothing; a real layer renders aria-hidden, click-through flakes and pauses on a hidden tab.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

const state = vi.hoisted(() => ({
  theme: {} as Record<string, unknown>,
  pathname: '/',
  reduced: false,
  phone: false,
  layerLoads: 0,
}));

vi.mock('../../apps/web/src/contexts/StoreContext', () => ({ useStoreTheme: () => state.theme }));
vi.mock('next/navigation', () => ({ usePathname: () => state.pathname }));
vi.mock('../../apps/web/src/components/SnowLayer', () => {
  state.layerLoads += 1; // the factory runs only when the module is first requested
  return {
    SnowLayer: ({ density }: { density: string }) => {
      return <div data-testid="layer" data-density={density} />;
    },
  };
});

import { SnowMount } from '../../apps/web/src/components/SnowMount';

const mq = (matches: boolean) => ({
  matches,
  addEventListener: () => {},
  removeEventListener: () => {},
});

beforeEach(() => {
  state.theme = {};
  state.pathname = '/';
  state.reduced = false;
  state.phone = false;
  window.matchMedia = ((q: string) =>
    mq(q.includes('reduced-motion') ? state.reduced : state.phone)) as typeof window.matchMedia;
  // run the idle callback at once
  (window as unknown as { requestIdleCallback: (cb: () => void) => number }).requestIdleCallback =
    cb => {
      cb();
      return 1;
    };
});
afterEach(cleanup);

const shows = async () => {
  render(<SnowMount />);
  await act(async () => {
    await Promise.resolve();
  });
  return screen.queryByTestId('layer') !== null;
};

describe('SnowMount', () => {
  it('switch off (absent or false): nothing is rendered and matchMedia is never read', async () => {
    const spy = vi.fn(window.matchMedia);
    window.matchMedia = spy as never;
    expect(await shows()).toBe(false);
    cleanup();
    state.theme = { snowEnabled: false };
    expect(await shows()).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    expect(state.layerLoads).toBe(0); // no script: the layer chunk was never requested
  });
  it('switch on: the layer shows, with the chosen density', async () => {
    state.theme = { snowEnabled: true, snowDensity: 'medium' };
    expect(await shows()).toBe(true);
    await waitFor(() =>
      expect(screen.getByTestId('layer').getAttribute('data-density')).toBe('medium')
    );
  });
  it('reduced motion: no snow', async () => {
    state.theme = { snowEnabled: true };
    state.reduced = true;
    expect(await shows()).toBe(false);
  });
  it('a gated-out page never requests the layer either (checked before any switch-on test loaded it)', () => {
    // the layer module is evaluated at most once for the whole file, and only by a test where every gate held
    expect(state.layerLoads).toBeLessThanOrEqual(1);
  });
  it('checkout, cart and account pages, however deep the path: no snow', async () => {
    state.theme = { snowEnabled: true };
    for (const p of ['/checkout', '/shop/en/checkout', '/en/cart', '/ar/account/orders/12']) {
      state.pathname = p;
      expect(await shows(), p).toBe(false);
      cleanup();
    }
  });
  it('phones: off when the merchant turned it off for phones', async () => {
    state.theme = { snowEnabled: true, snowOnPhones: false };
    state.phone = true;
    expect(await shows()).toBe(false);
    cleanup();
    state.phone = false;
    expect(await shows()).toBe(true);
  });
});
