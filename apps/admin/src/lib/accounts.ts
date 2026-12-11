/**
 * Browser client for the shared identity service (accounts.ebda.app, Rulings ID-1/ID-2).
 *
 * The identity service owns the credentials and the long-lived session (a host-only HttpOnly cookie on accounts.ebda.app);
 * this app only ever holds a 5-minute access token for the Store (`aud=store`). After each sign-in or silent refresh the
 * token is exchanged for the Store API's own HttpOnly cookie with `POST /auth/session`, so every existing request keeps
 * working unchanged. No password or refresh token is ever stored in JS.
 */
import { resolveErrorMessage } from './error-messages';

/** English service text never reaches an Arabic sign-in screen: map by code / status (UX:S-5). */
function accountsMessage(status: number, code: string, serverMessage: string): string {
  const rtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  return resolveErrorMessage({ code, status, serverMessage, locale: rtl ? 'ar' : 'en' });
}

export const accountsUrl = (): string =>
  (process.env.NEXT_PUBLIC_ACCOUNTS_URL || 'https://accounts.ebda.app').replace(/\/$/, '');

export class AccountsError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'AccountsError';
  }
}

type Envelope<T> = { success?: boolean; data?: T; error?: { code?: string; message?: string } };

export async function accountsFetch<T>(
  path: string,
  init: {
    method?: 'GET' | 'POST';
    json?: unknown;
    bearer?: string;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const res = await fetch(`${accountsUrl()}${path}`, {
    method: init.method ?? (init.json !== undefined ? 'POST' : 'GET'),
    credentials: 'include',
    headers: {
      ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(init.bearer ? { Authorization: `Bearer ${init.bearer}` } : {}),
    },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
    signal: init.signal,
  });
  let body: Envelope<T> = {};
  try {
    body = (await res.json()) as Envelope<T>;
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok || body.success === false)
    throw new AccountsError(
      res.status,
      body.error?.code ?? 'REQUEST_FAILED',
      accountsMessage(
        res.status,
        body.error?.code ?? 'REQUEST_FAILED',
        body.error?.message ?? 'Request failed'
      )
    );
  return body.data as T;
}

export interface AccessGrant {
  access_token: string;
  expires_at: number;
}
export type LoginResult =
  | ({
      mfaRequired?: false;
      mfaEnrollmentRequired?: boolean;
      secondFactorRequired?: false;
    } & AccessGrant)
  | { mfaRequired: true; challenge: string }
  /** A platform admin with a passkey signing in by password alone: the server created NO session. */
  | { secondFactorRequired: true; mfaRequired?: false };

export const accountsLogin = (
  email: string,
  password: string,
  signal: AbortSignal
): Promise<LoginResult> =>
  accountsFetch('/login', { json: { email, password, aud: 'store' }, signal });

/**
 * E-mail sign-in code (canon decision 46). The request is blind: the same 202 whether or not the address is a merchant owner.
 * Verify answers exactly like password sign-in: a session, or an MFA challenge when the account has an authenticator.
 */
export const accountsLoginCodeRequest = (email: string): Promise<unknown> =>
  accountsFetch('/login/code/request', { json: { email, aud: 'store' } });

export const accountsLoginCodeVerify = (
  email: string,
  code: string,
  signal: AbortSignal
): Promise<LoginResult> =>
  accountsFetch('/login/code/verify', {
    json: { email, code: code.trim(), aud: 'store' },
    signal,
  });

/** A 6 digit value is a TOTP code, anything else is treated as a backup code. */
export const accountsLoginMfa = (
  challenge: string,
  value: string,
  signal: AbortSignal
): Promise<AccessGrant> =>
  accountsFetch('/login/mfa', {
    json: /^\d{6}$/.test(value.trim())
      ? { challenge, code: value.trim() }
      : { challenge, backupCode: value.trim() },
    signal,
  });

/** A fresh Store access token for the current accounts session, or throws AccountsError(401 NO_SESSION) when signed out. */
export const accountsToken = (signal: AbortSignal): Promise<AccessGrant> =>
  accountsFetch('/token?aud=store', { signal });

export const accountsLogout = (bearer?: string, signal?: AbortSignal): Promise<unknown> =>
  accountsFetch('/logout', { json: {}, bearer, signal });

/**
 * Revoke the session the given bearer belongs to (accounts POST /revoke with no sid = that bearer's own session). Used only to
 * discard a sign-in that turned out to be for a different account than the one on screen; never for the current session.
 */
export const accountsRevokeOwnSession = (bearer: string): Promise<unknown> =>
  accountsFetch('/revoke', { json: {}, bearer });

/** Exchange an access token for the Store API cookie; resolves to the Store profile and the token's expiry. */
export async function establishApiSession<U = unknown>(
  accessToken: string,
  signal: AbortSignal
): Promise<U> {
  const res = await fetch(
    `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'}/api/v1/auth/session`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal,
    }
  );
  if (res.status === 429)
    throw new AccountsError(429, 'THROTTLED', accountsMessage(429, 'RATE_LIMITED', 'Rate limited'));
  const body = (await res.json().catch(() => ({}))) as Envelope<{ user: U }>;
  if (!res.ok || !body.data)
    throw new AccountsError(
      res.status,
      body.error?.code ?? 'SESSION_FAILED',
      accountsMessage(
        res.status,
        body.error?.code ?? 'SESSION_FAILED',
        body.error?.message ?? 'Session failed'
      )
    );
  return body.data.user;
}
