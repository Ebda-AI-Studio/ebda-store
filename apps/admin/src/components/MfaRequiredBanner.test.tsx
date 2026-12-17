// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  role: 'staff' as string,
  me: vi.fn(),
  passkeys: vi.fn(),
  path: '/stores/s1/orders',
}));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1', role: h.role } }) }));
vi.mock('next/navigation', () => ({ usePathname: () => h.path }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...r }: { href: string; children: unknown }) => (
    <a href={href} {...r}>
      {children as never}
    </a>
  ),
}));
vi.mock('@/lib/api', () => ({ apiGetQuiet: h.me }));
vi.mock('@/lib/accounts', () => ({
  accountsToken: async () => ({ access_token: 't' }),
  accountsFetch: h.passkeys,
}));

import { MfaRequiredBanner } from './MfaRequiredBanner';

const MFA_BANNER_DISMISS_KEY = 'ebda.mfaRequiredBanner.dismissed';
const meWith = (mfaEnabled: boolean) => ({ data: { user: { mfaEnabled } }, error: null });

beforeEach(() => {
  h.role = 'staff';
  h.path = '/stores/s1/orders';
  h.me.mockResolvedValue(meWith(false));
  h.passkeys.mockResolvedValue({ passkeys: [] });
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('MfaRequiredBanner', () => {
  it('shows the staff message with a link to /account/security when there is no second factor', async () => {
    render(<MfaRequiredBanner />);
    await screen.findByText('bodyStaff');
    expect(screen.getByText('cta').getAttribute('href')).toBe('/account/security');
  });

  it('tells an owner in one compact line, not the full card, with 44 px targets', async () => {
    h.role = 'store_admin';
    render(<MfaRequiredBanner />);
    await screen.findByText('bodyOwner');
    expect(screen.queryByText('bodyStaff')).toBeNull();
    expect(screen.queryByText('title')).toBeNull();
    expect(screen.getByTestId('mfa-required-banner').getAttribute('data-compact')).toBe('true');
    expect(screen.getByText('cta').className).toContain('min-h-11');
  });

  it('does not show for an enrolled user (authenticator app)', async () => {
    h.me.mockResolvedValue(meWith(true));
    render(<MfaRequiredBanner />);
    await waitFor(() => expect(h.me).toHaveBeenCalled());
    expect(screen.queryByTestId('mfa-required-banner')).toBeNull();
    expect(h.passkeys).not.toHaveBeenCalled();
  });

  it('does not show for a user whose second factor is a passkey', async () => {
    h.passkeys.mockResolvedValue({ passkeys: [{ id: 'p1' }] });
    render(<MfaRequiredBanner />);
    await waitFor(() => expect(h.passkeys).toHaveBeenCalled());
    expect(screen.queryByTestId('mfa-required-banner')).toBeNull();
  });

  it('never shows when the lookup fails (unknown is not "missing")', async () => {
    h.me.mockResolvedValue({ data: null, error: { message: 'x' } });
    render(<MfaRequiredBanner />);
    await waitFor(() => expect(h.me).toHaveBeenCalled());
    expect(screen.queryByTestId('mfa-required-banner')).toBeNull();
  });

  it('does not show for a customer or super admin role', async () => {
    h.role = 'super_admin';
    render(<MfaRequiredBanner />);
    await Promise.resolve();
    expect(h.me).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mfa-required-banner')).toBeNull();
  });

  it('dismiss hides it for the session only and the link is gone with it, not the enrol path elsewhere', async () => {
    const { unmount } = render(<MfaRequiredBanner />);
    fireEvent.click(await screen.findByText('dismiss'));
    expect(screen.queryByTestId('mfa-required-banner')).toBeNull();
    expect(window.sessionStorage.getItem(MFA_BANNER_DISMISS_KEY)).toBe('1');
    unmount();
    render(<MfaRequiredBanner />);
    await waitFor(() => expect(h.me).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('mfa-required-banner')).toBeNull();
    window.sessionStorage.clear();
    cleanup();
    render(<MfaRequiredBanner />);
    await screen.findByText('cta');
  });

  it('is not repeated on the security page itself', async () => {
    h.path = '/account/security';
    render(<MfaRequiredBanner />);
    await waitFor(() => expect(h.me).toHaveBeenCalled());
    expect(screen.queryByTestId('mfa-required-banner')).toBeNull();
  });
});

describe('mount', () => {
  it('is rendered by AdminLayout (removing the mount fails this)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('apps/admin/src/components/AdminLayout.tsx', 'utf8');
    expect(src).toMatch(/<MfaRequiredBanner \/>/);
  });
});
