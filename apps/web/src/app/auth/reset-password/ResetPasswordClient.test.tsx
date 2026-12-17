// @vitest-environment jsdom
/**
 * Storefront "choose a new password": the mailed link carries its one-time token in the #fragment (a link mailed before that
 * change has `?token=` and works until it expires). Either way the token leaves the address bar at once and is kept in memory
 * only; it is posted with the new password, never read back from the URL.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ resetPassword: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { resetPassword: h.resetPassword } }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../../components/StoreLink', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../../components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../contexts/StoreContext', () => ({ useStoreUrl: () => (p: string) => p }));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', isRtl: false, t: (en: string) => en }),
}));

import ResetPasswordClient from './ResetPasswordClient';
import { forgetEmailedToken } from '../../../lib/emailed-token';

const TOKEN = 's1~' + 'cd'.repeat(32);
const STRONG = 'N3w!Passw0rd';

beforeEach(() => {
  h.resetPassword.mockResolvedValue({ success: true, data: { message: 'ok' } });
});
afterEach(() => {
  cleanup();
  forgetEmailedToken();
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

  it('no token on the page: the form stays off and says so', async () => {
    window.history.replaceState(null, '', '/en/auth/reset-password');
    render(<ResetPasswordClient />);
    expect(await screen.findByText(/No reset token found/)).toBeTruthy();
    const inputs = screen.getAllByLabelText(/password/i, { selector: 'input' });
    expect((inputs[0] as HTMLInputElement).disabled).toBe(true);
    expect(h.resetPassword).not.toHaveBeenCalled();
  });
});
