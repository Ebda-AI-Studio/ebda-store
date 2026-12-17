// @vitest-environment jsdom
/**
 * Changing the language on the storefront's emailed reset / verify page must keep a valid link working. The page takes the
 * one-time token out of the address bar and holds it in memory only; the switch used to navigate to the other language's URL,
 * and the new page had no token (a valid, one-time link turned into "invalid"). While a token is live the language now changes
 * IN PLACE: no navigation, no reload; the token never goes back into the URL, storage or a cookie.
 *
 * jsdom note: a navigation here only shows up as jsdom's "not implemented: navigation" error, which is what the control test
 * uses to prove this harness can see one. A real browser navigation is listed under "Not verified" in the PR.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { LanguageProvider, useLanguage } from './LanguageContext';
import { LocalePathProvider, useLocalePath } from './LocalePathContext';
import {
  forgetEmailedToken,
  markVerifiedOnThisPage,
  resetEmailedTokenState,
  takeEmailedToken,
  verifiedOnThisPage,
} from '../lib/emailed-token';

const TOKEN = 's1~' + 'ef'.repeat(32);

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

function Switch() {
  const { setLanguage, language } = useLanguage();
  return (
    <button type="button" onClick={() => setLanguage('ar')}>
      switch:{language}
    </button>
  );
}

const assign = vi.fn();
const reload = vi.fn();
const realLocation = window.location;

beforeEach(() => {
  vi.useFakeTimers();
  // the real location (read live, so history.replaceState is seen), except the two calls jsdom cannot spy on
  const fake: Record<string, unknown> = { assign, reload };
  for (const key of [
    'href',
    'search',
    'hash',
    'pathname',
    'origin',
    'host',
    'hostname',
    'protocol',
  ])
    Object.defineProperty(fake, key, {
      get: () => (realLocation as unknown as Record<string, unknown>)[key],
    });
  Object.defineProperty(window, 'location', { configurable: true, value: fake });
});
afterEach(() => {
  cleanup();
  resetEmailedTokenState();
  vi.useRealTimers();
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  assign.mockClear();
  reload.mockClear();
  window.history.replaceState(null, '', '/');
});

const navigationAttempted = () => assign.mock.calls.length + reload.mock.calls.length > 0;

async function clickSwitch() {
  await act(async () => {
    screen.getByRole('button').click();
    await vi.runAllTimersAsync();
  });
}

describe('storefront language switch with an emailed link', () => {
  it('control: with no live token the switch still navigates to the other language URL', async () => {
    window.history.replaceState(null, '', '/en/auth/reset-password');
    render(
      <LanguageProvider defaultLanguage="en">
        <Switch />
      </LanguageProvider>
    );
    await clickSwitch();
    expect(navigationAttempted()).toBe(true);
  });

  it('with a live token it changes language in place: no navigation, the URL swaps its prefix, the token survives', async () => {
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    expect(takeEmailedToken()).toBe(TOKEN); // what the page does on mount
    render(
      <LanguageProvider defaultLanguage="en">
        <Switch />
      </LanguageProvider>
    );

    await clickSwitch();

    expect(navigationAttempted()).toBe(false);
    expect(screen.getByRole('button').textContent).toBe('switch:ar');
    expect(window.location.pathname).toBe('/ar/auth/reset-password');
    expect(window.location.href).not.toContain(TOKEN);
    // the page (still mounted, or re-created by the router) still has the one-time token
    expect(takeEmailedToken()).toBe(TOKEN);
    expect(JSON.stringify([...store])).not.toContain(TOKEN);
    expect(document.cookie).not.toContain(TOKEN);
  });

  it('after the page ANSWERED (verified, or a refused link) the switch still changes in place: no navigation to a tokenless page', async () => {
    window.history.replaceState(null, '', `/en/auth/verify-email#token=${TOKEN}`);
    expect(takeEmailedToken()).toBe(TOKEN);
    forgetEmailedToken(); // what the page does on success or a refused link
    render(
      <LanguageProvider defaultLanguage="en">
        <Switch />
      </LanguageProvider>
    );
    await clickSwitch();
    expect(navigationAttempted()).toBe(false);
    expect(window.location.pathname).toBe('/ar/auth/verify-email');
  });

  it('links follow the new language after an in-place switch', async () => {
    window.history.replaceState(null, '', `/en/auth/verify-email#token=${TOKEN}`);
    takeEmailedToken();
    function Probe() {
      return <span data-testid="locale">{useLocalePath() ?? 'none'}</span>;
    }
    render(
      <LocalePathProvider locale="en">
        <LanguageProvider defaultLanguage="en">
          <Switch />
          <Probe />
        </LanguageProvider>
      </LocalePathProvider>
    );
    expect(screen.getByTestId('locale').textContent).toBe('en');
    await clickSwitch();
    expect(screen.getByTestId('locale').textContent).toBe('ar');
  });

  it('a page with no language prefix keeps none after an in-place switch', async () => {
    window.history.replaceState(null, '', `/auth/verify-email#token=${TOKEN}`);
    takeEmailedToken();
    function Probe() {
      return <span data-testid="locale">{useLocalePath() ?? 'none'}</span>;
    }
    render(
      <LocalePathProvider locale={null}>
        <LanguageProvider defaultLanguage="en">
          <Switch />
          <Probe />
        </LanguageProvider>
      </LocalePathProvider>
    );
    await clickSwitch();
    expect(screen.getByTestId('locale').textContent).toBe('none');
  });

  it("the swap goes through Next's patched replaceState in a form the router syncs from, and keeps the verified marker", async () => {
    // Next patches history.replaceState (app-router.js): a call whose state is its own (`__NA` / `_N`) is passed straight
    // through and the router's usePathname is NOT updated; any other state is given Next's internals and the URL is synced.
    // This stand-in has that contract. A live look at a deployed page is still listed under "Not verified".
    const real = window.history.replaceState.bind(window.history);
    const synced: string[] = [];
    window.history.replaceState = function (
      data: unknown,
      unused: string,
      url?: string | URL | null
    ) {
      const own = data as { __NA?: boolean; _N?: boolean } | null;
      if (own?.__NA || own?._N) return real(data, unused, url);
      if (url) synced.push(String(url));
      const current = window.history.state as {
        __NA?: boolean;
        __PRIVATE_NEXTJS_INTERNALS_TREE?: unknown;
      } | null;
      return real(
        {
          ...(own ?? {}),
          __NA: current?.__NA,
          __PRIVATE_NEXTJS_INTERNALS_TREE: current?.__PRIVATE_NEXTJS_INTERNALS_TREE,
        },
        unused,
        url
      );
    };
    try {
      window.history.replaceState(
        { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['t'] },
        '',
        `/en/auth/verify-email#token=${TOKEN}`
      );
      expect(takeEmailedToken()).toBe(TOKEN);
      forgetEmailedToken();
      markVerifiedOnThisPage();
      // the page's history entry as Next leaves it (its own state, plus our marker); reading the token cleared the first one
      window.history.replaceState(
        { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['t'], ...(window.history.state ?? {}) },
        ''
      );
      synced.length = 0;
      render(
        <LanguageProvider defaultLanguage="en">
          <Switch />
        </LanguageProvider>
      );
      await clickSwitch();
      expect(synced).toEqual(['/ar/auth/verify-email']);
      expect(verifiedOnThisPage()).toBe(true);
    } finally {
      window.history.replaceState = real;
    }
  });

  it('a token still in the address bar (the switch ran before the page read it) is kept too', async () => {
    window.history.replaceState(null, '', `/en/auth/verify-email#token=${TOKEN}`);
    render(
      <LanguageProvider defaultLanguage="en">
        <Switch />
      </LanguageProvider>
    );
    await clickSwitch();
    expect(navigationAttempted()).toBe(false);
  });
});
