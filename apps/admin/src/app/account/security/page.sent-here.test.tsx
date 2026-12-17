// @vitest-environment jsdom
/** Row 3355: a user sent to /account/security by "set up two-factor first" is told why, once, in the page language. */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MFA_REDIRECT_NOTE_KEY } from '../../../lib/mfa-redirect-note';

vi.mock('../../../lib/auth', () => ({
  useAuth: () => ({ user: { role: 'store_admin' }, logout: async () => undefined }),
}));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('@ebda/ui', async original => {
  const toast = { success: () => undefined, error: () => undefined };
  return { ...(await original<object>()), useToast: () => toast };
});
vi.mock('../../../lib/api', () => ({
  apiGet: async () => ({ data: { user: { mfaEnabled: false, mfaEnrolledAt: null } } }),
}));
vi.mock('../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../components/legal/LegalAcceptancesPanel', () => ({
  LegalAcceptancesPanel: () => null,
}));
vi.mock('../../../components/account/PhonePanel', () => ({ PhonePanel: () => null }));
vi.mock('../../../components/account/RecoveryCodesPanel', () => ({
  RecoveryCodesPanel: () => null,
}));
vi.mock('../../../components/account/PasskeysPanel', () => ({ PasskeysPanel: () => null }));
vi.mock('../../../components/account/CloseAccountPanel', () => ({
  CloseAccountPanel: () => null,
}));

import SecurityPage from './page';

beforeEach(() => window.sessionStorage.clear());
afterEach(cleanup);

describe('sent to the security page', () => {
  it('says why once when the redirect set the note', async () => {
    window.sessionStorage.setItem(MFA_REDIRECT_NOTE_KEY, '1');
    const { unmount } = render(<SecurityPage />);
    expect((await screen.findByRole('status')).textContent).toBe('mfaSentHere');
    expect(window.sessionStorage.getItem(MFA_REDIRECT_NOTE_KEY)).toBeNull();
    unmount();
    render(<SecurityPage />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
