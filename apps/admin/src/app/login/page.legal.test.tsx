// @vitest-environment jsdom
/** Ruling LEGAL-FINAL-1130 (G20): the admin sign-in screen links the platform Terms and Privacy pages. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';

let locale = 'en';
vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => locale };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../../lib/auth', () => ({
  useAuth: () => ({
    login: vi.fn(),
    completeMfaLogin: vi.fn(),
    isLoading: false,
    isAuthenticated: false,
  }),
  postLoginDestination: () => '/',
}));

import LoginPage from './page';

afterEach(() => {
  cleanup();
  locale = 'en';
});

describe('admin /login legal links', () => {
  it.each([
    [
      'en',
      'https://ebda.app/en/terms/',
      'https://ebda.app/en/privacy/',
      'https://help.ebda.app/en/account-security/',
    ],
    [
      'ar',
      'https://ebda.app/terms/',
      'https://ebda.app/privacy/',
      'https://help.ebda.app/account-security/',
    ],
  ])('%s: Terms, Privacy and help, new tab, 44px high', async (l, terms, privacy, help) => {
    locale = l;
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      media: '',
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }));
    const { container } = render(<LoginPage />);
    const sel = 'nav[aria-label] a[target="_blank"]';
    await waitFor(() => expect(container.querySelectorAll(sel).length).toBe(3));
    const links = Array.from(container.querySelectorAll(sel));
    expect(links.map(a => a.getAttribute('href'))).toEqual([terms, privacy, help]);
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.className).toContain('min-h-11');
    }
    vi.unstubAllGlobals();
  });
});
