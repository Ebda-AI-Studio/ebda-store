// @vitest-environment jsdom
/**
 * The two emailed sign-in pages (verify email, reset password) carry the language switch in their chrome, so a shopper who
 * opens the mail in the wrong language can change it without losing the one-time link (the in-place switch needs a control
 * to press). Other MinimalChrome pages (checkout, auth forms) stay as they were.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({ language: 'en', setLanguage: vi.fn() }));
vi.mock('./StoreLink', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../contexts/StoreContext', () => ({
  useStore: () => ({ store: { name: 'Shop', theme: {} } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: h.language,
    setLanguage: h.setLanguage,
    t: (en: string, ar: string) => (h.language === 'ar' ? ar : en),
  }),
}));
vi.mock('../templates/shared/StoreLogo', () => ({ StoreLogo: () => null }));

import { MinimalChrome } from './MinimalChrome';

afterEach(() => {
  cleanup();
  h.language = 'en';
  vi.clearAllMocks();
});

describe('MinimalChrome language switch', () => {
  it('is absent unless the page asks for it', () => {
    render(<MinimalChrome>x</MinimalChrome>);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    ['en', /Switch to/, 'ar'],
    ['ar', /التبديل إلى/, 'en'],
  ])('offers the other language in %s, 44 px, and switches on press', (language, name, target) => {
    h.language = language;
    render(<MinimalChrome languageSwitch>x</MinimalChrome>);
    const button = screen.getByRole('button', { name });
    expect(button.className).toMatch(/\bh-11\b/);
    expect(button.className).toMatch(/\bw-11\b/);
    fireEvent.click(button);
    expect(h.setLanguage).toHaveBeenCalledWith(target);
  });

  it('is on both emailed pages and only there', () => {
    const page = (p: string) => readFileSync(join(__dirname, '../app/auth', p), 'utf8');
    expect(page('verify-email/VerifyEmailClient.tsx')).toMatch(/<MinimalChrome languageSwitch>/);
    expect(page('reset-password/ResetPasswordClient.tsx')).toMatch(
      /<MinimalChrome languageSwitch>/
    );
    expect(page('login/LoginClient.tsx')).not.toMatch(/languageSwitch/);
  });
});
