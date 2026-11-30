/**
 * The identity calls behind the step-up dialog (Ruling STEP-UP-KEEP-SESSION-1). No new credential path: the SAME identity-service
 * sign-in the login page uses (`accountsLogin` / `accountsLoginMfa`), then the same exchange for the Store API session
 * (`establishApiSession`). It never calls logout: the current session stays valid throughout, and a fresh sign-in simply
 * replaces it (a new identity session carries a fresh `auth_time`).
 *
 * Only the signed-in account can be confirmed: the email is the current user's, and the minted token's subject must equal the
 * current user's id before the Store session is replaced.
 */
import { accountsLogin, accountsLoginMfa, establishApiSession, type AccessGrant } from './accounts';
import { markSessionEvidence, rememberGrant } from './api';

export type ReauthStep =
  | { kind: 'done' }
  | { kind: 'mfa'; challenge: string }
  | { kind: 'passkey-only' };

export class StepUpAccountMismatch extends Error {
  constructor() {
    super('STEP_UP_ACCOUNT_MISMATCH');
    this.name = 'StepUpAccountMismatch';
  }
}

/** The `sub` claim of an identity token (read only to compare accounts; the API verifies the signature). */
export function tokenSubject(token: string): string | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '='));
    const sub = (JSON.parse(json) as { sub?: unknown }).sub;
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}

async function finish(grant: AccessGrant, expectedUserId: string): Promise<ReauthStep> {
  if (tokenSubject(grant.access_token) !== expectedUserId) throw new StepUpAccountMismatch();
  await establishApiSession(grant.access_token);
  markSessionEvidence();
  rememberGrant(grant);
  return { kind: 'done' };
}

export async function reauthWithPassword(
  email: string,
  password: string,
  expectedUserId: string
): Promise<ReauthStep> {
  const result = await accountsLogin(email, password);
  if (result.mfaRequired) return { kind: 'mfa', challenge: result.challenge };
  // A platform admin whose first factor is a passkey: the server created no session; the dialog says where to confirm.
  if (result.secondFactorRequired) return { kind: 'passkey-only' };
  return finish(result, expectedUserId);
}

export async function reauthWithMfa(
  challenge: string,
  code: string,
  expectedUserId: string
): Promise<ReauthStep> {
  return finish(await accountsLoginMfa(challenge, code), expectedUserId);
}
