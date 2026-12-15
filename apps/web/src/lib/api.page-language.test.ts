// @vitest-environment jsdom
// Every account request of the storefront names the language of the page, so the mail and its link come in that language.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';

const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
beforeEach(() => {
  sent.length = 0;
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.body) sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ success: false, error: { code: 'X', message: 'x' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    })
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.lang = '';
});

const person = { email: 'a@b.co', password: 'p', firstName: 'A', lastName: 'B', storeId: 's1' };
const calls: Array<[string, () => Promise<unknown>]> = [
  ['/auth/register', () => api.register(person)],
  ['/auth/login', () => api.login('a@b.co', 'p', 's1')],
  ['/auth/passkeys/authenticate/finish', () => api.passkeyFinish({ id: 'x' })],
  ['/auth/forgot-password', () => api.forgotPassword('a@b.co', 's1')],
  ['/auth/resend-verification', () => api.resendVerification('a@b.co', 's1')],
];

describe('account requests carry the language of the page', () => {
  it.each(calls)('%s', async (path, call) => {
    for (const lang of ['ar', 'en']) {
      document.documentElement.lang = lang;
      await call();
      const last = sent[sent.length - 1]!;
      expect(last.url).toContain(path);
      expect(last.body.language).toBe(lang);
    }
    // a page without a known language names none (the API refuses other values on sign-up)
    document.documentElement.lang = 'fr';
    await call();
    expect(sent[sent.length - 1]!.body).not.toHaveProperty('language');
  });
});
