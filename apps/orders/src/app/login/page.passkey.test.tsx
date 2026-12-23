// @vitest-environment jsdom
/**
 * Passkey sign-in for the orders app (PASSKEY-STRICT-1720-1222). A passkey only works on the host it was made on, which is the
 * store's: the app links to the store sign-in page and is returned to, as Chat is. It runs no passkey code of its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { safeSignInReturn } from '../../../../admin/src/lib/sign-in-return';
import { MESSAGES, type Locale } from '../../i18n/messages';

const h = vi.hoisted(() => ({ locale: 'en' as 'en' | 'ar', login: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/components/LangToggle', () => ({ LangToggle: () => null }));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    login: h.login,
    completeMfaLogin: vi.fn(),
    isAuthenticated: false,
    isLoading: false,
  }),
}));
vi.mock('@/contexts/LanguageContext', async () => {
  const { MESSAGES: all } = await import('../../i18n/messages');
  return { useLanguage: () => ({ t: all[h.locale], locale: h.locale }) };
});

import LoginPage from './page';

beforeEach(() => {
  h.locale = 'en';
  h.login.mockReset();
});
afterEach(() => cleanup());

const passkeyLink = (locale: Locale) =>
  screen.queryByRole('link', { name: MESSAGES[locale].login.passkeySignIn });

describe('the orders sign-in page offers the passkey', () => {
  it.each(['en', 'ar'] as const)('links to the store sign-in page (%s)', locale => {
    h.locale = locale;
    render(<LoginPage />);
    const url = new URL(passkeyLink(locale)!.getAttribute('href')!);
    expect(url.origin + url.pathname).toBe('https://store.ebda.app/login');
  });

  it('comes back to the orders list, by an address the store page accepts', () => {
    render(<LoginPage />);
    const back = new URL(passkeyLink('en')!.getAttribute('href')!).searchParams.get('return');
    expect(back).toBe('https://orders.ebda.app/orders');
    expect(safeSignInReturn(back)).toBe(back);
  });

  it('opens in the same window, so that the person comes back to this app', () => {
    render(<LoginPage />);
    expect(passkeyLink('en')!.getAttribute('target')).toBeNull();
  });

  describe('while the last sign-out has not reached the server', () => {
    // The browser would open the link: a press that nobody stopped.
    let opened: number;
    const onPress = (event: Event) => {
      if (!event.defaultPrevented) opened += 1;
      event.preventDefault(); // jsdom cannot open pages
    };
    const answer = (status: number) =>
      vi.fn(async () => new Response(JSON.stringify({ success: status === 200 }), { status }));

    beforeEach(() => {
      opened = 0;
      window.addEventListener('click', onPress);
      localStorage.setItem('pendingLogout', '');
    });
    afterEach(() => {
      window.removeEventListener('click', onPress);
      localStorage.clear();
      vi.unstubAllGlobals();
    });

    it('sends it first, and opens the store page once both servers confirmed it', async () => {
      const send = answer(200);
      vi.stubGlobal('fetch', send);
      render(<LoginPage />);
      fireEvent.click(passkeyLink('en')!);
      expect(opened).toBe(0);
      await waitFor(() => expect(opened).toBe(1), { timeout: 5_000 });
      expect(send).toHaveBeenCalledTimes(2);
      expect(localStorage.getItem('pendingLogout')).toBeNull();
    });

    it.each([
      ['no connection', () => vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')))],
      ['a server error', () => answer(503)],
    ])('stays here and says so: %s', async (_name, server) => {
      vi.stubGlobal('fetch', server());
      render(<LoginPage />);
      fireEvent.click(passkeyLink('en')!);
      const alert = await screen.findByRole('alert', {}, { timeout: 5_000 });
      expect(alert.textContent).toBe(MESSAGES.en.login.signOutPending);
      expect(opened).toBe(0);
      expect(localStorage.getItem('pendingLogout')).toBe('');
    });

    it('shows that it is working, and a second press sends nothing more', async () => {
      const letGo: (() => void)[] = [];
      const send = vi.fn(
        () =>
          new Promise<Response>(resolve =>
            letGo.push(() => resolve(new Response('{"success":true}', { status: 200 })))
          )
      );
      vi.stubGlobal('fetch', send);
      render(<LoginPage />);
      fireEvent.click(passkeyLink('en')!);
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2), { timeout: 5_000 });
      expect(passkeyLink('en')!.getAttribute('aria-busy')).toBe('true');
      fireEvent.click(passkeyLink('en')!);
      for (const go of letGo) go();
      await waitFor(() => expect(opened).toBe(1), { timeout: 5_000 });
      expect(send).toHaveBeenCalledTimes(2);
      expect(passkeyLink('en')!.getAttribute('aria-busy')).toBe('false');
    });

    it('opens at once when no sign-out is waiting', () => {
      localStorage.clear();
      const send = answer(200);
      vi.stubGlobal('fetch', send);
      render(<LoginPage />);
      fireEvent.click(passkeyLink('en')!);
      expect(opened).toBe(1);
      expect(send).not.toHaveBeenCalled();
    });
  });

  it('is not offered on the authenticator code step', async () => {
    h.login.mockResolvedValue({ mfaRequired: true, challengeToken: 'made-up' });
    render(<LoginPage />);
    const m = MESSAGES.en.login;
    fireEvent.change(screen.getByLabelText(m.email), { target: { value: 'owner@example.com' } });
    fireEvent.change(screen.getByLabelText(m.password), { target: { value: 'made-up' } });
    fireEvent.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() => expect(screen.getByLabelText(m.mfaCodeLabel)).toBeTruthy());
    expect(passkeyLink('en')).toBeNull();
  });
});
