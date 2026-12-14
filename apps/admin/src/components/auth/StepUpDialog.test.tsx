// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const m = vi.hoisted(() => ({
  accountsLogin: vi.fn(),
  accountsLoginMfa: vi.fn(),
  accountsLogout: vi.fn(),
  establishApiSession: vi.fn(),
  accountsRevokeOwnSession: vi.fn(),
  accountsToken: vi.fn(),
  passkeysSupported: vi.fn(() => false),
  hasPasskeyHere: vi.fn(),
  passkeyStepUpAssertion: vi.fn(),
  user: { id: 'u1', email: 'owner@shop.co' } as { id: string; email: string } | null,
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
  accountsRevokeOwnSession: m.accountsRevokeOwnSession,
  accountsToken: m.accountsToken,
  establishApiSession: m.establishApiSession,
}));
vi.mock('../../lib/passkeys', () => ({
  passkeysSupported: m.passkeysSupported,
  hasPasskeyHere: m.hasPasskeyHere,
  passkeyStepUpAssertion: m.passkeyStepUpAssertion,
  isPasskeyCancel: (e: unknown) => (e as { name?: string } | null)?.name === 'NotAllowedError',
}));
vi.mock('../../lib/api', () => ({
  rememberGrant: m.rememberGrant,
  markSessionEvidence: m.markSessionEvidence,
}));
vi.mock('../../lib/auth', () => ({
  useAuth: () => ({ user: m.user }),
}));
vi.mock('../../i18n/useT', () => ({
  useT: (ns: string) => (k: string) => `${ns}.${k}`,
}));

import { StepUpDialog } from './StepUpDialog';
import { requestStepUp, resetStepUpForTests } from '../../lib/step-up';

const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub })).replace(/=/g, '')}.s`;
const grant = (sub: string) => ({ access_token: jwt(sub), expires_at: Date.now() + 900_000 });
/** The prompt was answered: the last step, which makes the session, gives a grant for this account. */
const passkeyGives = (sub: string) =>
  m.passkeyStepUpAssertion.mockImplementation(
    (_bearer: string, finish: (verify: () => Promise<unknown>) => unknown) =>
      finish(async () => grant(sub))
  );

beforeEach(() => {
  resetStepUpForTests();
  [
    m.accountsLogin,
    m.accountsLoginMfa,
    m.accountsLogout,
    m.establishApiSession,
    m.accountsRevokeOwnSession,
    m.rememberGrant,
    m.markSessionEvidence,
    m.accountsToken,
    m.hasPasskeyHere,
    m.passkeyStepUpAssertion,
  ].forEach(f => f.mockReset());
  m.passkeysSupported.mockReturnValue(false);
  m.user = { id: 'u1', email: 'owner@shop.co' };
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
    expect(m.accountsLogin).toHaveBeenCalledWith(
      'owner@shop.co',
      'pw-123456',
      expect.any(AbortSignal)
    );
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
    expect(m.accountsLoginMfa).toHaveBeenCalledWith('ch1', '123456', expect.any(AbortSignal));
    expect(m.accountsLogout).not.toHaveBeenCalled();
  });

  it('a token for a DIFFERENT account is refused: the Store session is not replaced and the prompt stays open', async () => {
    m.accountsLogin.mockResolvedValue(grant('someone-else'));
    m.accountsRevokeOwnSession.mockResolvedValue({});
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

  it('a mismatched token discards THAT session (revoke with its own bearer), never logs out, never replaces the Store session', async () => {
    const other = grant('someone-else');
    m.accountsLogin.mockResolvedValue(other);
    m.accountsRevokeOwnSession.mockResolvedValue({});
    open();
    fireEvent.change(screen.getByLabelText('auth.stepUp.password'), {
      target: { value: 'pw-123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.confirm' }));
    await screen.findByRole('alert');
    expect(m.accountsRevokeOwnSession).toHaveBeenCalledTimes(1);
    expect(m.accountsRevokeOwnSession).toHaveBeenCalledWith(other.access_token);
    expect(m.establishApiSession).not.toHaveBeenCalled();
    expect(m.accountsLogout).not.toHaveBeenCalled();
  });

  it('a second-factor-only account shows the passkey note and never touches the Store session', async () => {
    m.accountsLogin.mockResolvedValue({ secondFactorRequired: true });
    open();
    fireEvent.change(screen.getByLabelText('auth.stepUp.password'), {
      target: { value: 'pw-123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.confirm' }));
    await screen.findByText('auth.stepUp.passkeyOnly');
    expect(m.establishApiSession).not.toHaveBeenCalled();
    expect(m.accountsLogout).not.toHaveBeenCalled();
  });

  it('a double submit in the same tick makes ONE sign-in call', async () => {
    m.accountsLogin.mockResolvedValue(grant('u1'));
    m.establishApiSession.mockResolvedValue({});
    const outcome = open();
    fireEvent.change(screen.getByLabelText('auth.stepUp.password'), {
      target: { value: 'pw-123456' },
    });
    const form = screen.getByRole('dialog');
    fireEvent.submit(form);
    fireEvent.submit(form);
    await expect(outcome).resolves.toBe('confirmed');
    expect(m.accountsLogin).toHaveBeenCalledTimes(1);
  });

  it('with nobody signed in the dialog is NOT the host: a step-up settles cancelled at once, no invisible prompt', async () => {
    m.user = null;
    render(<StepUpDialog />);
    await expect(requestStepUp()).resolves.toBe('cancelled');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('when the signed-in user goes away while the prompt is open, it settles cancelled', async () => {
    const { rerender } = render(<StepUpDialog />);
    let p!: Promise<string>;
    act(() => {
      p = requestStepUp();
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
    m.user = null;
    rerender(<StepUpDialog />);
    await expect(p).resolves.toBe('cancelled');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  describe('passkey step-up', () => {
    beforeEach(() => {
      m.passkeysSupported.mockReturnValue(true);
      m.accountsToken.mockResolvedValue(grant('u1'));
    });

    it('an account with a passkey on this host is offered the passkey FIRST; the password is the fallback behind a button', async () => {
      m.hasPasskeyHere.mockResolvedValue(true);
      open();
      await screen.findByRole('button', { name: 'auth.stepUp.confirmPasskey' });
      expect(screen.queryByLabelText('auth.stepUp.password')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.usePassword' }));
      expect(screen.getByLabelText('auth.stepUp.password')).toBeTruthy();
    });

    it('confirming with the passkey replaces the Store session for the same account (no password, no logout)', async () => {
      m.hasPasskeyHere.mockResolvedValue(true);
      passkeyGives('u1');
      m.establishApiSession.mockResolvedValue({});
      const outcome = open();
      fireEvent.click(await screen.findByRole('button', { name: 'auth.stepUp.confirmPasskey' }));
      await expect(outcome).resolves.toBe('confirmed');
      expect(m.passkeyStepUpAssertion).toHaveBeenCalledWith(
        grant('u1').access_token,
        expect.any(Function)
      );
      expect(m.accountsLogin).not.toHaveBeenCalled();
      expect(m.establishApiSession).toHaveBeenCalledTimes(1);
      expect(m.accountsLogout).not.toHaveBeenCalled();
    });

    it('a passkey grant for a DIFFERENT account is refused and discarded', async () => {
      m.hasPasskeyHere.mockResolvedValue(true);
      passkeyGives('someone-else');
      m.accountsRevokeOwnSession.mockResolvedValue({});
      open();
      fireEvent.click(await screen.findByRole('button', { name: 'auth.stepUp.confirmPasskey' }));
      await screen.findByRole('alert');
      expect(m.establishApiSession).not.toHaveBeenCalled();
      expect(m.accountsRevokeOwnSession).toHaveBeenCalledTimes(1);
    });

    it('dismissing the browser prompt is not an error and keeps the dialog; a refusal shows our sentence', async () => {
      m.hasPasskeyHere.mockResolvedValue(true);
      m.passkeyStepUpAssertion.mockRejectedValueOnce(
        Object.assign(new Error('x'), { name: 'NotAllowedError' })
      );
      open();
      fireEvent.click(await screen.findByRole('button', { name: 'auth.stepUp.confirmPasskey' }));
      await waitFor(() => expect(m.passkeyStepUpAssertion).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('alert')).toBeNull();
      m.passkeyStepUpAssertion.mockRejectedValueOnce(new Error('PASSKEY_AUTH_FAILED'));
      fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.confirmPasskey' }));
      expect((await screen.findByRole('alert')).textContent).toBe('auth.stepUp.passkeyFailed');
      expect(screen.getByRole('dialog')).toBeTruthy();
    });

    it('no passkey on this host: straight to the password form, no passkey button', async () => {
      m.hasPasskeyHere.mockResolvedValue(false);
      open();
      await screen.findByLabelText('auth.stepUp.password');
      expect(screen.queryByRole('button', { name: 'auth.stepUp.confirmPasskey' })).toBeNull();
    });

    it('a passkey-first account that typed its password is moved to the passkey instead of a dead end', async () => {
      m.hasPasskeyHere.mockResolvedValue(false);
      m.accountsLogin.mockResolvedValue({ secondFactorRequired: true });
      open();
      fireEvent.change(await screen.findByLabelText('auth.stepUp.password'), {
        target: { value: 'pw-123456' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.confirm' }));
      await screen.findByRole('button', { name: 'auth.stepUp.confirmPasskey' });
      expect(m.establishApiSession).not.toHaveBeenCalled();
    });
  });
});

describe('StepUpDialog: a confirmation that comes after the prompt timed out', () => {
  it('the refused change was already given up, so the dialog says plainly to press the button again, never "carry on" silently', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      m.accountsLogin.mockResolvedValue(grant('u1'));
      m.establishApiSession.mockResolvedValue({});
      const outcome = open();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * 60_000 + 1);
      });
      await expect(outcome).resolves.toBe('cancelled');
      fireEvent.change(screen.getByLabelText('auth.stepUp.password'), {
        target: { value: 'pw-123456' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'auth.stepUp.confirm' }));
      await screen.findByTestId('stepup-expired');
      expect(screen.getByTestId('stepup-expired').textContent).toBe('auth.stepUp.expired');
    } finally {
      vi.useRealTimers();
    }
  });
});
