// @vitest-environment jsdom
/**
 * Credential management with a passkey: when the account has a passkey on this host, a step-up goes through the SHARED step-up
 * dialog (requestStepUp) and the action is retried with NO password (the identity service accepts the passkey-verified session).
 * Cancelling asks nothing more; a server that still refuses falls back to the password form once, never in a loop.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; json: Record<string, unknown> }>,
  optionsRefuses: false,
  outcome: 'confirmed' as 'confirmed' | 'cancelled',
  requestStepUp: vi.fn(),
}));

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('../../lib/accounts', () => {
  class AccountsError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string
    ) {
      super(message);
    }
  }
  return {
    AccountsError,
    accountsToken: async () => ({ access_token: 'tok', expires_at: Date.now() + 60_000 }),
    accountsFetch: async (path: string, init: { json?: Record<string, unknown> }) => {
      h.calls.push({ path, json: init?.json ?? {} });
      if (path === '/passkeys')
        return {
          passkeys: [
            {
              id: 'p1',
              name: 'Laptop',
              rp_id: window.location.hostname,
              backed_up: 0,
              created_at: '2026-11-01T00:00:00Z',
              last_used_at: null,
            },
          ],
        };
      if (path === '/passkey/register/options') {
        if (
          h.optionsRefuses ||
          (init?.json?.password === undefined && h.calls.filter(c => c.path === path).length === 0)
        )
          throw new AccountsError(403, 'STEP_UP_REQUIRED', 'x');
        return { challenge: 'c' };
      }
      if (path === '/passkey/register/verify') return { requiresSignIn: false };
      return { ok: true };
    },
  };
});
vi.mock('../../lib/passkeys', () => ({
  passkeysSupported: () => true,
  isPasskeyCancel: () => false,
  passkeyRegistration: async () => ({ id: 'cred' }),
}));
vi.mock('../../lib/step-up', () => ({ requestStepUp: h.requestStepUp }));

import { ToastProvider } from '@ebda/ui';
import { PasskeysPanel } from './PasskeysPanel';

beforeEach(() => {
  h.calls = [];
  h.optionsRefuses = false;
  h.requestStepUp.mockReset();
  h.requestStepUp.mockImplementation(async () => h.outcome);
  h.outcome = 'confirmed';
});
afterEach(cleanup);

async function clickAdd() {
  render(
    <ToastProvider>
      <PasskeysPanel mfaEnabled={false} />
    </ToastProvider>
  );
  await waitFor(() => expect(screen.getByText('Laptop')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'add' }));
}

describe('PasskeysPanel step-up with a passkey', () => {
  it('confirms through the shared dialog and retries with NO password', async () => {
    await clickAdd();
    await waitFor(() =>
      expect(h.calls.some(c => c.path === '/passkey/register/verify')).toBe(true)
    );
    expect(h.requestStepUp).toHaveBeenCalledTimes(1);
    const options = h.calls.find(c => c.path === '/passkey/register/options')!;
    expect('password' in options.json).toBe(false);
    expect(document.getElementById('passkey-stepup-password')).toBeNull();
  });

  it('cancelling the dialog calls nothing and shows no password form', async () => {
    h.outcome = 'cancelled';
    await clickAdd();
    await waitFor(() => expect(h.requestStepUp).toHaveBeenCalledTimes(1));
    expect(h.calls.some(c => c.path === '/passkey/register/options')).toBe(false);
    expect(document.getElementById('passkey-stepup-password')).toBeNull();
  });

  it('a server that still refuses after the passkey falls back to the password form once (no loop)', async () => {
    h.optionsRefuses = true;
    await clickAdd();
    await waitFor(() => expect(document.getElementById('passkey-stepup-password')).toBeTruthy());
    expect(h.requestStepUp).toHaveBeenCalledTimes(1);
  });
});
