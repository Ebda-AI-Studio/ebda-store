// @vitest-environment jsdom
/** Every sign-out on the security page is forced: an unsaved form elsewhere on screen can never hold it back. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ logout: vi.fn(async () => undefined) }));

vi.mock('../../../lib/auth', () => ({
  useAuth: () => ({ user: { role: 'store_admin' }, logout: h.logout }),
}));
vi.mock('@/i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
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
vi.mock('../../../components/account/PasskeysPanel', () => ({
  PasskeysPanel: ({ onSignInAgain }: { onSignInAgain: () => void }) => (
    <button onClick={onSignInAgain}>passkey-added</button>
  ),
}));
vi.mock('../../../components/account/CloseAccountPanel', () => ({
  CloseAccountPanel: ({ onClosed }: { onClosed: () => void }) => (
    <button onClick={onClosed}>account-closed</button>
  ),
}));

import SecurityPage from './page';

beforeEach(() => h.logout.mockClear());
afterEach(cleanup);

describe('security page sign-outs', () => {
  it.each(['passkey-added', 'account-closed'])('%s signs out with force', async name => {
    render(<SecurityPage />);
    fireEvent.click(await screen.findByRole('button', { name }));
    expect(h.logout).toHaveBeenCalledTimes(1);
    expect(h.logout).toHaveBeenCalledWith({ force: true });
  });

  it('no sign-out on this page can be declined', () => {
    const src = readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
    const calls = src.match(/\blogout\([^)]*\)/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(calls.filter(c => c !== 'logout({ force: true })')).toEqual([]);
  });
});
