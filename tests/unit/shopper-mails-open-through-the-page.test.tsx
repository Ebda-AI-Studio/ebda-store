// @vitest-environment jsdom
/**
 * The three shopper account mails (verify after register, verify again after "resend", password reset), each in English and in
 * Arabic, are produced by the REAL flows (CustomerAuthFlows.register / resend / requestReset and EmailService), the link is taken
 * out of the rendered mail, and it is opened through the REAL page code (VerifyEmailClient, ResetPasswordClient, takeEmailedToken).
 * So the mail and the page can never drift apart without this failing, and nothing here depends on a live mailbox.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@api/config', () => ({
  config: {
    jwtSecret: 'x',
    encryptionKey: 'test-encryption-key-0123456789abcdef',
    adminUrl: 'https://store.ebda.app',
    webUrl: 'https://store.ebda.app',
    apiUrl: 'https://api.ebda.app',
    nodeEnv: 'test',
  },
}));
const h = vi.hoisted(() => ({
  store: {
    name: 'Amelia',
    slug: 'amelia',
    domain: 'ameliaaurum.com' as string | null,
    settings: { defaultLanguage: 'ar' },
  },
  waiting: [] as Promise<unknown>[],
  lang: 'en' as 'en' | 'ar',
  resetPassword: vi.fn(),
}));
vi.mock('@ebda/database', () => ({
  prisma: {},
  runInTenantContext: (_s: string, fn: () => unknown) => fn(),
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ store: { findUnique: async () => h.store } }),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({ store: { findUnique: async () => h.store } }),
}));
vi.mock('@api/cf/bindings', () => ({
  cfWaitUntil: (p: Promise<unknown>) => void h.waiting.push(p),
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../apps/web/src/lib/api', () => ({
  API_URL: 'https://api.test',
  api: { resetPassword: h.resetPassword },
}));
vi.mock('../../apps/web/src/components/StoreLink', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../apps/web/src/components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: h.lang,
    isRtl: h.lang === 'ar',
    t: (en: string, ar: string) => (h.lang === 'ar' ? ar : en),
  }),
}));

const { CustomerAuthFlows } = await import('../../apps/api/src/services/customer-auth-flows');
const { EmailService } = await import('../../apps/api/src/services/email.service');
const { default: VerifyEmailClient } =
  await import('../../apps/web/src/app/auth/verify-email/VerifyEmailClient');
const { default: ResetPasswordClient } =
  await import('../../apps/web/src/app/auth/reset-password/ResetPasswordClient');
const { resetEmailedTokenState } = await import('../../apps/web/src/lib/emailed-token');

const sent: Array<{ content: string; language: string }> = [];
const user = { id: 'u1', email: 'a@b.c', firstName: 'Mona', lastName: 'Ali', language: 'en' };
const client = (answer: unknown) =>
  ({ storeId: 's1', call: async () => answer }) as unknown as Parameters<
    typeof CustomerAuthFlows.register
  >[0];

beforeEach(() => {
  sent.length = 0;
  h.waiting.length = 0;
  h.lang = 'en';
  vi.spyOn(
    EmailService as unknown as { sendForStore: () => Promise<void> },
    'sendForStore'
  ).mockImplementation((async (_id: string, m: { content: string; language: string }) => {
    sent.push(m);
  }) as never);
});
afterEach(() => {
  cleanup();
  resetEmailedTokenState();
  vi.restoreAllMocks();
  h.resetPassword.mockReset();
  window.history.replaceState(null, '', '/');
});

/** The link out of the rendered mail: the first href that opens the account page. */
function linkIn(html: string, page: 'verify-email' | 'reset-password'): URL {
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&'));
  const href = hrefs.find(x => x.includes(`/auth/${page}`));
  expect(href, `no ${page} link in the mail`).toBeTruthy();
  return new URL(href!);
}
/** Open it as a browser does: path + query + fragment into the address bar, then the page code runs. */
const open = (u: URL) => window.history.replaceState(null, '', u.pathname + u.search + u.hash);

const mails = {
  verify: async (language: 'en' | 'ar') => {
    await CustomerAuthFlows.register(client({ created: true, user: { ...user, language } }), {
      email: user.email,
      password: 'N3w!Passw0rd',
      firstName: 'Mona',
      lastName: 'Ali',
      language,
    });
    await Promise.all(h.waiting);
  },
  resend: async (language: 'en' | 'ar') => {
    await CustomerAuthFlows.resend(client({ kind: 'issued', user }), user.email, language);
    await Promise.all(h.waiting);
  },
};

describe.each(['en', 'ar'] as const)('the shopper mails, %s', language => {
  it.each(['verify', 'resend'] as const)(
    '%s: the mailed link verifies through the real VerifyEmailClient, with the mailed token',
    async kind => {
      await mails[kind](language);
      expect(sent).toHaveLength(1);
      expect(sent[0].language).toBe(language);
      const link = linkIn(sent[0].content, 'verify-email');
      expect(link.host).toBe('ameliaaurum.com');
      expect(link.pathname).toBe(`/${language}/auth/verify-email`);
      expect(link.search).toBe(''); // the token is not in the query
      const mailedToken = new URLSearchParams(link.hash.slice(1)).get('token');
      expect(mailedToken).toMatch(/^s1~[0-9a-f]{64}$/);

      h.lang = language;
      open(link);
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: {} }),
      });
      globalThis.fetch = fetchMock as never;
      await act(async () => {
        render(<VerifyEmailClient />);
      });
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: mailedToken });
      expect(window.location.hash).toBe('');
      expect(window.location.href).not.toContain(mailedToken!);
      expect(screen.getByText(language === 'ar' ? 'بريدك اتأكد!' : 'Email Verified!')).toBeTruthy();
    }
  );

  it('reset: the mailed link resets the password through the real ResetPasswordClient, with the mailed token', async () => {
    await CustomerAuthFlows.requestReset(client({ user }), user.email, undefined, language);
    await Promise.all(h.waiting);
    expect(sent).toHaveLength(1);
    expect(sent[0].language).toBe(language);
    const link = linkIn(sent[0].content, 'reset-password');
    expect(link.pathname).toBe(`/${language}/auth/reset-password`);
    expect(link.search).toBe('');
    const mailedToken = new URLSearchParams(link.hash.slice(1)).get('token');
    expect(mailedToken).toMatch(/^s1~[0-9a-f]{64}$/);

    h.lang = language;
    h.resetPassword.mockResolvedValue({ success: true, data: { message: 'ok' } });
    open(link);
    render(<ResetPasswordClient />);
    const [pw, confirm] = await waitFor(() => {
      const inputs = screen.getAllByLabelText(/./, { selector: 'input[type="password"]' });
      expect((inputs[0] as HTMLInputElement).disabled).toBe(false);
      return inputs;
    });
    fireEvent.change(pw, { target: { value: 'N3w!Passw0rd' } });
    fireEvent.change(confirm, { target: { value: 'N3w!Passw0rd' } });
    fireEvent.submit(pw.closest('form')!);
    await waitFor(() => expect(h.resetPassword).toHaveBeenCalledWith(mailedToken, 'N3w!Passw0rd'));
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain(mailedToken!);
  });
});
