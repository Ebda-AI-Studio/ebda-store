// @vitest-environment jsdom
/**
 * Storefront "choose a new password": the mailed link carries its one-time token in the #fragment (a link mailed before that
 * change has `?token=` and works until it expires). Either way the token leaves the address bar at once and is kept in memory
 * only; it is posted with the new password, never read back from the URL.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';

const h = vi.hoisted(() => ({ resetPassword: vi.fn(), lang: 'en' as 'en' | 'ar' }));
vi.mock('@/lib/api', () => ({ api: { resetPassword: h.resetPassword } }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../../components/StoreLink', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock('../../../components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../contexts/StoreContext', () => ({ useStoreUrl: () => (p: string) => p }));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: h.lang,
    isRtl: h.lang === 'ar',
    t: (en: string, ar: string) => (h.lang === 'ar' ? ar : en),
  }),
}));

import ResetPasswordClient from './ResetPasswordClient';
import { resetEmailedTokenState } from '../../../lib/emailed-token';

const TOKEN = 's1~' + 'cd'.repeat(32);
const STRONG = 'N3w!Passw0rd';

beforeEach(() => {
  h.resetPassword.mockResolvedValue({ success: true, data: { message: 'ok' } });
});
afterEach(() => {
  cleanup();
  h.lang = 'en';
  resetEmailedTokenState();
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});

async function submitNewPassword() {
  const [pw, confirm] = await waitFor(() => {
    const inputs = screen.getAllByLabelText(/password/i, { selector: 'input' });
    expect(inputs).toHaveLength(2);
    expect((inputs[0] as HTMLInputElement).disabled).toBe(false);
    return inputs;
  });
  fireEvent.change(pw, { target: { value: STRONG } });
  fireEvent.change(confirm, { target: { value: STRONG } });
  fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
}

describe('storefront reset password link', () => {
  it('the #fragment token resets the password and the address bar is clean once the page has read it', async () => {
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    render(<ResetPasswordClient />);
    await submitNewPassword();
    await waitFor(() => expect(h.resetPassword).toHaveBeenCalledWith(TOKEN, STRONG));
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.location.hash).toBe('');
    expect(await screen.findByText('Password reset successfully')).toBeTruthy();
  });

  it('a link mailed before the move (?token=) still works, and leaves the address bar at once', async () => {
    window.history.replaceState(null, '', `/en/auth/reset-password?token=${TOKEN}`);
    render(<ResetPasswordClient />);
    await submitNewPassword();
    await waitFor(() => expect(h.resetPassword).toHaveBeenCalledWith(TOKEN, STRONG));
    expect(window.location.search).toBe('');
    expect(window.location.href).not.toContain(TOKEN);
  });

  it('the server HTML is usable: the fields are not disabled before the page scripts run', () => {
    const html = renderToString(<ResetPasswordClient />);
    expect(html).toContain('type="password"');
    // the attribute, not the `disabled:` utility classes
    expect(html).not.toMatch(/<input[^>]*"\s+disabled(=|\s|\/|>)/);
    expect(html).not.toMatch(/<input[^>]*\sdisabled=/);
  });

  it('a password over 128 characters is refused on the reset form with a sentence, and nothing is sent', async () => {
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    render(<ResetPasswordClient />);
    const long = 'Aa1!' + 'x'.repeat(126); // 130 characters, all five rules met
    const [pw, confirm] = await waitFor(() => {
      const inputs = screen.getAllByLabelText(/password/i, { selector: 'input' });
      expect((inputs[0] as HTMLInputElement).disabled).toBe(false);
      return inputs;
    });
    fireEvent.change(pw, { target: { value: long } });
    fireEvent.change(confirm, { target: { value: long } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText(/at most 128 characters/)).toBeTruthy();
    expect(h.resetPassword).not.toHaveBeenCalled();
  });

  it('no token on the page: no form at all, only the notice and the way to ask for a new link', async () => {
    window.history.replaceState(null, '', '/en/auth/reset-password');
    render(<ResetPasswordClient />);
    expect(await screen.findByText(/No reset token found/)).toBeTruthy();
    expect(screen.queryAllByLabelText(/password/i, { selector: 'input' })).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Reset Password/i })).toBeNull();
    expect(screen.getByRole('link', { name: 'Ask for a new link' }).getAttribute('href')).toBe(
      '/auth/forgot-password'
    );
    expect(screen.queryByText('Back to sign in')).toBeNull();
    expect(h.resetPassword).not.toHaveBeenCalled();
  });

  it('from the no-token view, a new link opened in the same tab brings the form back and resets with that token', async () => {
    window.history.replaceState(null, '', '/en/auth/reset-password');
    render(<ResetPasswordClient />);
    expect(await screen.findByText(/No reset token found/)).toBeTruthy();
    const NEXT = 's1~' + 'cd'.repeat(32);
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${NEXT}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(screen.queryByText(/No reset token found/)).toBeNull());
    expect(screen.getAllByLabelText(/password/i, { selector: 'input' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Reset Password/i })).toBeTruthy();
    await submitNewPassword();
    await waitFor(() => expect(h.resetPassword).toHaveBeenCalledWith(NEXT, STRONG));
  });

  it('the links on the page are tall enough to tap (44 px)', async () => {
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    render(<ResetPasswordClient />);
    for (const name of ['Back to sign in', 'Request password reset'])
      expect(screen.getByRole('link', { name }).className).toContain('min-h-[44px]');
  });
});

describe('a page reloaded without its link', () => {
  it.each([
    ['en', /Open the link from your password reset email again/],
    ['ar', /افتح الرابط من إيميل تغيير كلمة المرور تاني/],
  ] as const)(
    'tells the shopper in %s to open the link from the email again',
    async (lang, text) => {
      h.lang = lang;
      window.history.replaceState(null, '', '/en/auth/reset-password');
      render(<ResetPasswordClient />);
      expect(await screen.findByText(text)).toBeTruthy();
    }
  );
});

describe('storefront reset password: review points 1 and 2 of #1532', () => {
  it('an error shown in English changes to Arabic when the language is switched, in place', async () => {
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    const view = render(<ResetPasswordClient />);
    const [pw, confirm] = await waitFor(() => {
      const inputs = screen.getAllByLabelText(/password/i, { selector: 'input' });
      expect((inputs[0] as HTMLInputElement).disabled).toBe(false);
      return inputs;
    });
    fireEvent.change(pw, { target: { value: STRONG } });
    fireEvent.change(confirm, { target: { value: `${STRONG}x` } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('Passwords do not match.')).toBeTruthy();
    h.lang = 'ar';
    view.rerender(<ResetPasswordClient />);
    expect(screen.getByText('كلمة المرور وتأكيدها مش زي بعض.')).toBeTruthy();
    expect(screen.queryByText('Passwords do not match.')).toBeNull();
  });

  it('a new link opened in the same tab replaces the token (hashchange) and the bar is cleaned', async () => {
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    render(<ResetPasswordClient />);
    await waitFor(() => expect(window.location.hash).toBe(''));
    const NEXT = 's1~' + 'ef'.repeat(32);
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${NEXT}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(window.location.hash).toBe(''));
    await submitNewPassword();
    await waitFor(() => expect(h.resetPassword).toHaveBeenCalledWith(NEXT, STRONG));
    expect(window.location.href).not.toContain(NEXT);
  });
});

describe('storefront reset password: a second link in the same tab (review of #1538)', () => {
  const NEXT = 's1~' + 'ef'.repeat(32);
  async function pasteLink(token: string) {
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${token}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(window.location.hash).toBe(''));
  }
  const fields = () =>
    screen.getAllByLabelText(/password/i, { selector: 'input' }) as HTMLInputElement[];

  it('a new link after a successful reset shows the form again, with empty password fields', async () => {
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    render(<ResetPasswordClient />);
    await submitNewPassword();
    expect(await screen.findByText('Password reset successfully')).toBeTruthy();
    await pasteLink(NEXT);
    await waitFor(() => expect(screen.queryByText('Password reset successfully')).toBeNull());
    expect(fields().map(i => i.value)).toEqual(['', '']);
    await submitNewPassword();
    await waitFor(() => expect(h.resetPassword).toHaveBeenLastCalledWith(NEXT, STRONG));
  });

  it('a late refusal of link A does not show on link B, and B stays usable', async () => {
    let refuse!: () => void;
    h.resetPassword.mockImplementationOnce(
      () => new Promise(r => (refuse = () => r({ success: false, error: { message: 'old link' } })))
    );
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    render(<ResetPasswordClient />);
    await submitNewPassword(); // A is in flight
    await pasteLink(NEXT);
    refuse();
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByText('old link')).toBeNull();
    expect(screen.queryByText('Failed to reset password')).toBeNull();
    await waitFor(() => expect((fields()[0] as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(fields()[0], { target: { value: STRONG } });
    fireEvent.change(fields()[1], { target: { value: STRONG } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    await waitFor(() => expect(h.resetPassword).toHaveBeenLastCalledWith(NEXT, STRONG));
  });

  it('a late SUCCESS of link A is shown: the password has changed and link B is dead by then', async () => {
    let accept!: () => void;
    // the server as it really answers: A succeeds, and any later use of B is refused
    h.resetPassword.mockImplementation((token: string) =>
      token === TOKEN
        ? new Promise(r => (accept = () => r({ success: true, data: { message: 'ok' } })))
        : Promise.resolve({ success: false, error: { code: 'TOKEN_INVALID', message: 'Invalid' } })
    );
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    render(<ResetPasswordClient />);
    await submitNewPassword(); // A is in flight
    await pasteLink(NEXT);
    accept();
    expect(await screen.findByText('Password reset successfully')).toBeTruthy();
    expect(h.resetPassword).toHaveBeenCalledTimes(1); // B was never posted: nothing for the shopper to retry
  });

  // B is never POSTED here (the page does not send a second token while A is in flight), so nothing of B is "refused": the test
  // checks that no refusal text of ANY kind replaces the success. It takes both links to belong to the same account, which is
  // what a second reset request produces.
  it('after A succeeded late, no refusal text replaces "reset successfully"', async () => {
    let accept!: () => void;
    h.resetPassword.mockImplementation((token: string) =>
      token === TOKEN
        ? new Promise(r => (accept = () => r({ success: true, data: { message: 'ok' } })))
        : Promise.resolve({ success: false, error: { code: 'TOKEN_INVALID', message: 'Invalid' } })
    );
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    render(<ResetPasswordClient />);
    await submitNewPassword();
    await pasteLink(NEXT);
    accept();
    expect(await screen.findByText('Password reset successfully')).toBeTruthy();
    expect(screen.queryByText(/invalid|expired/i)).toBeNull();
  });
});

describe("an expired or used reset link (TOKEN_INVALID) speaks the shopper's language", () => {
  it('shows an English sentence, not the server text, and follows the language switch in place', async () => {
    h.resetPassword.mockResolvedValue({
      success: false,
      error: { code: 'TOKEN_INVALID', message: 'Invalid or expired reset token' },
    });
    window.history.replaceState(null, '', `/en/auth/reset-password#token=${TOKEN}`);
    const view = render(<ResetPasswordClient />);
    await submitNewPassword();
    expect(
      await screen.findByText('This reset link has expired or was already used. Request a new one.')
    ).toBeTruthy();
    expect(screen.queryByText('Invalid or expired reset token')).toBeNull();
    h.lang = 'ar';
    view.rerender(<ResetPasswordClient />);
    expect(
      screen.getByText('رابط تغيير كلمة المرور ده انتهى أو اتستخدم. اطلب رابط جديد.')
    ).toBeTruthy();
  });
});
