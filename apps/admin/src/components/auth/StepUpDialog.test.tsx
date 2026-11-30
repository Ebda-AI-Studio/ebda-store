// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const m = vi.hoisted(() => ({
  accountsLogin: vi.fn(),
  accountsLoginMfa: vi.fn(),
  accountsLogout: vi.fn(),
  establishApiSession: vi.fn(),
  rememberGrant: vi.fn(),
  markSessionEvidence: vi.fn(),
  FakeAccountsError: class extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string
    ) {
      super(message);
    }
  },
}));
const FakeAccountsError = m.FakeAccountsError;
vi.mock('../../lib/accounts', () => ({
  get AccountsError() {
    return m.FakeAccountsError;
  },
  accountsLogin: m.accountsLogin,
  accountsLoginMfa: m.accountsLoginMfa,
  accountsLogout: m.accountsLogout,
  establishApiSession: m.establishApiSession,
}));
vi.mock('../../lib/api', () => ({
  rememberGrant: m.rememberGrant,
  markSessionEvidence: m.markSessionEvidence,
}));
vi.mock('../../lib/auth', () => ({
  useAuth: () => ({ user: { id: 'u1', email: 'owner@shop.co' } }),
}));
vi.mock('../../i18n/useT', () => ({
  useT: (ns: string) => (k: string) => `${ns}.${k}`,
}));

import { StepUpDialog } from './StepUpDialog';
import { requestStepUp, resetStepUpForTests } from '../../lib/step-up';

const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub })).replace(/=/g, '')}.s`;
const grant = (sub: string) => ({ access_token: jwt(sub), expires_at: Date.now() + 900_000 });

beforeEach(() => {
  resetStepUpForTests();
  [
    m.accountsLogin,
    m.accountsLoginMfa,
    m.accountsLogout,
    m.establishApiSession,
    m.rememberGrant,
    m.markSessionEvidence,
  ].forEach(f => f.mockReset());
});
afterEach(cleanup);

function open() {
  render(<StepUpDialog />);
  let p!: Promise<string>;
  act(() => {
    p = requestStepUp();
  });
  return p;
}

describe('StepUpDialog', () => {
  it('cancel closes with no identity call at all: no login, no logout, no revoke', async () => {
    const outcome = open();
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.notNow' }));
    await expect(outcome).resolves.toBe('cancelled');
    expect(screen.queryByRole('dialog')).toBeNull();
    for (const f of [m.accountsLogin, m.accountsLoginMfa, m.accountsLogout, m.establishApiSession])
      expect(f).not.toHaveBeenCalled();
  });

  it('Escape cancels the same way', async () => {
    const outcome = open();
    fireEvent.keyDown(document, { key: 'Escape' });
    await expect(outcome).resolves.toBe('cancelled');
    expect(m.accountsLogout).not.toHaveBeenCalled();
  });

  it('password success: the current account is re-confirmed, the API session is replaced, never a logout', async () => {
    m.accountsLogin.mockResolvedValue(grant('u1'));
    m.establishApiSession.mockResolvedValue({});
    const outcome = open();
    fireEvent.change(screen.getByLabelText('auth.stepUp.password'), {
      target: { value: 'pw-123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.confirm' }));
    await expect(outcome).resolves.toBe('confirmed');
    expect(m.accountsLogin).toHaveBeenCalledWith('owner@shop.co', 'pw-123456');
    expect(m.establishApiSession).toHaveBeenCalledTimes(1);
    expect(m.rememberGrant).toHaveBeenCalledTimes(1);
    expect(m.accountsLogout).not.toHaveBeenCalled();
  });

  it('an account with a second factor asks for the code, then confirms', async () => {
    m.accountsLogin.mockResolvedValue({ mfaRequired: true, challenge: 'ch1' });
    m.accountsLoginMfa.mockResolvedValue(grant('u1'));
    m.establishApiSession.mockResolvedValue({});
    const outcome = open();
    fireEvent.change(screen.getByLabelText('auth.stepUp.password'), {
      target: { value: 'pw-123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.confirm' }));
    const code = await screen.findByLabelText('auth.stepUp.code');
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.confirm' }));
    await expect(outcome).resolves.toBe('confirmed');
    expect(m.accountsLoginMfa).toHaveBeenCalledWith('ch1', '123456');
    expect(m.accountsLogout).not.toHaveBeenCalled();
  });

  it('a token for a DIFFERENT account is refused: the Store session is not replaced and the prompt stays open', async () => {
    m.accountsLogin.mockResolvedValue(grant('someone-else'));
    const outcome = open();
    let settled = false;
    void outcome.then(() => (settled = true));
    fireEvent.change(screen.getByLabelText('auth.stepUp.password'), {
      target: { value: 'pw-123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.confirm' }));
    await screen.findByRole('alert');
    expect(m.establishApiSession).not.toHaveBeenCalled();
    expect(m.accountsLogout).not.toHaveBeenCalled();
    expect(settled).toBe(false);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('a wrong password shows our sentence and keeps the prompt (and the session) open', async () => {
    m.accountsLogin.mockRejectedValue(new FakeAccountsError(401, 'INVALID_CREDENTIALS', 'raw'));
    open();
    fireEvent.change(screen.getByLabelText('auth.stepUp.password'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.confirm' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('auth.login.invalidCredentials');
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    expect(m.accountsLogout).not.toHaveBeenCalled();
  });
});
