// @vitest-environment jsdom
/**
 * The shopper's emailed one-time link (verify email, reset password) carries its token in the #fragment (never sent to a
 * server, a log or a Referer header). A link mailed before that change still has `?token=`: it keeps working until it
 * expires, and the page drops the token from the address bar at once either way.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  forgetEmailedToken,
  resetEmailedTokenState,
  hasEmailedToken,
  markVerifiedOnThisPage,
  takeEmailedToken,
} from './emailed-token';

const TOKEN = 's1~' + 'ab'.repeat(32);

function visit(url: string) {
  window.history.replaceState(null, '', url);
}

afterEach(() => {
  resetEmailedTokenState();
  visit('/');
});

describe('takeEmailedToken', () => {
  it('reads the token from the fragment and takes it out of the address bar', () => {
    visit(`/en/auth/verify-email#token=${TOKEN}`);
    expect(takeEmailedToken()).toBe(TOKEN);
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.location.pathname).toBe('/en/auth/verify-email');
  });

  it('still accepts a link mailed with ?token= until it expires, and drops it from the address bar at once', () => {
    visit(`/en/auth/reset-password?token=${TOKEN}`);
    expect(takeEmailedToken()).toBe(TOKEN);
    expect(window.location.search).toBe('');
    expect(window.location.href).not.toContain(TOKEN);
  });

  it('keeps unrelated query parameters when it removes the token', () => {
    visit(`/en/auth/reset-password?utm_source=mail&token=${TOKEN}`);
    expect(takeEmailedToken()).toBe(TOKEN);
    expect(window.location.search).toBe('?utm_source=mail');
  });

  it('prefers the fragment when both are present', () => {
    visit(`/auth/verify-email?token=old#token=${TOKEN}`);
    expect(takeEmailedToken()).toBe(TOKEN);
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('');
  });

  it('a second read (React strict mode, a remount, Try again) still has the token although the URL is clean', () => {
    visit(`/auth/verify-email#token=${TOKEN}`);
    expect(takeEmailedToken()).toBe(TOKEN);
    expect(takeEmailedToken()).toBe(TOKEN);
    expect(hasEmailedToken()).toBe(true);
  });

  it('forgetting it (success, or a refused link) drops the token but keeps the answered page in place', () => {
    visit(`/auth/verify-email#token=${TOKEN}`);
    takeEmailedToken();
    forgetEmailedToken();
    expect(takeEmailedToken()).toBeNull();
    // the page still shows its answer: a language switch must not navigate to a tokenless page
    expect(hasEmailedToken()).toBe(true);
    // ... but another page, or a new visit, is not protected
    visit('/auth/login');
    expect(hasEmailedToken()).toBe(false);
  });

  it('a page with no token yields null and leaves the address bar alone', () => {
    visit('/auth/verify-email?lang=ar');
    expect(takeEmailedToken()).toBeNull();
    expect(window.location.search).toBe('?lang=ar');
  });

  it('is bound to its page: a token taken on one page is not handed to another', () => {
    visit(`/auth/verify-email#token=${TOKEN}`);
    takeEmailedToken();
    visit('/auth/reset-password');
    expect(takeEmailedToken()).toBeNull();
  });

  it('a ?token= on any other page (an unsubscribe or review link) is not an emailed sign-in link', () => {
    visit(`/en/unsubscribe?token=${TOKEN}`);
    expect(hasEmailedToken()).toBe(false);
  });

  it('hasEmailedToken is true while the address bar still holds an unread token (the language switch can run first)', () => {
    visit(`/auth/reset-password#token=${TOKEN}`);
    expect(hasEmailedToken()).toBe(true);
    visit(`/auth/reset-password?token=${TOKEN}`);
    expect(hasEmailedToken()).toBe(true);
    forgetEmailedToken();
    visit('/auth/reset-password');
    expect(hasEmailedToken()).toBe(false);
  });
});

/**
 * Next's app router keeps its own entry in `history.state` (`__NA` + the tree) and patches `history.replaceState` once its first
 * effect has run. The page's effect runs BEFORE that effect, so the address bar is cleaned in either order: these stand-ins
 * follow the contract in node_modules/next/dist/client/components/app-router.js, and tests/router-proof runs the real router.
 */
describe('cleaning the address bar next to the Next router', () => {
  const NEXT_ENTRY = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: { tree: ['t'] } };
  const native = window.history.replaceState;
  const nativeBound = native.bind(window.history);
  const nextPatch = (synced: string[]) =>
    function replaceState(data: unknown, unused: string, url?: string | URL | null) {
      const own = data as { __NA?: boolean; _N?: boolean } | null;
      if (own?.__NA || own?._N) return nativeBound(data, unused, url);
      const current = window.history.state as typeof NEXT_ENTRY | null;
      const copied = {
        ...(own ?? {}),
        ...(current?.__NA ? { __NA: true } : {}),
        ...(current?.__PRIVATE_NEXTJS_INTERNALS_TREE
          ? { __PRIVATE_NEXTJS_INTERNALS_TREE: current.__PRIVATE_NEXTJS_INTERNALS_TREE }
          : {}),
      };
      if (url) synced.push(String(url));
      return nativeBound(copied, unused, url);
    };
  afterEach(() => {
    window.history.replaceState = native;
    vi.useRealTimers();
  });

  it('with the router patch installed: Next copies its entry into ours and adopts the clean address', () => {
    const synced: string[] = [];
    visit(`/en/auth/reset-password#token=${TOKEN}`);
    nativeBound(NEXT_ENTRY, '');
    window.history.replaceState = nextPatch(synced);
    expect(takeEmailedToken()).toBe(TOKEN);
    expect(synced).toEqual(['/en/auth/reset-password']);
    expect(window.history.state.__NA).toBe(true);
    expect(window.history.state.__PRIVATE_NEXTJS_INTERNALS_TREE).toEqual(
      NEXT_ENTRY.__PRIVATE_NEXTJS_INTERNALS_TREE
    );
  });

  it('with the patch NOT installed yet: Next keeps its entry (Back works), and the router adopts the address once the patch lands', () => {
    vi.useFakeTimers();
    const synced: string[] = [];
    visit(`/en/auth/reset-password#token=${TOKEN}`);
    nativeBound(NEXT_ENTRY, '');
    expect(takeEmailedToken()).toBe(TOKEN);
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.history.state).toEqual(NEXT_ENTRY); // not wiped to null
    window.history.replaceState = nextPatch(synced); // the router's first effect installs its patch
    vi.advanceTimersByTime(200);
    expect(synced).toEqual(['/en/auth/reset-password']);
    expect(window.history.state.__NA).toBe(true);
    expect(window.location.href).not.toContain(TOKEN);
  });
});

describe('an answered verify page', () => {
  it('counts as live after a refresh: the verified marker alone keeps the language switch in place', () => {
    visit('/en/auth/verify-email');
    expect(hasEmailedToken()).toBe(false);
    markVerifiedOnThisPage();
    resetEmailedTokenState(); // a refresh: the module state is gone, the history entry keeps the marker
    expect(hasEmailedToken()).toBe(true);
    visit('/en/auth/reset-password'); // another entry's state never carries it
    expect(hasEmailedToken()).toBe(false);
  });
});
