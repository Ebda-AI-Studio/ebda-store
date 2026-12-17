// @vitest-environment jsdom
/**
 * The shopper's emailed one-time link (verify email, reset password) carries its token in the #fragment (never sent to a
 * server, a log or a Referer header). A link mailed before that change still has `?token=`: it keeps working until it
 * expires, and the page drops the token from the address bar at once either way.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  forgetEmailedToken,
  resetEmailedTokenState,
  hasEmailedToken,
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
