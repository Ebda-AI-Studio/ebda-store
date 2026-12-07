/**
 * The identity calls behind the step-up dialog (Ruling STEP-UP-KEEP-SESSION-1). No new credential path: the SAME identity-service
 * sign-in the login page uses (`accountsLogin` / `accountsLoginMfa`), then the same exchange for the Store API session
 * (`establishApiSession`). It never calls logout: the current session stays valid throughout, and a fresh sign-in simply
 * replaces it (a new identity session carries a fresh `auth_time`).
 *
 * Only the signed-in account can be confirmed: the email is the current user's, and the minted token's subject must equal the
 * current user's id before the Store session is replaced.
 */
import {
  accountsLogin,
  accountsLoginMfa,
  accountsRevokeOwnSession,
  accountsToken,
  establishApiSession,
  type AccessGrant,
} from './accounts';
import { hasPasskeyHere, passkeyStepUpAssertion, passkeysSupported } from './passkeys';
import { tokenSubject } from './token-claims';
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

async function finish(grant: AccessGrant, expectedUserId: string): Promise<ReauthStep> {
  if (tokenSubject(grant.access_token) !== expectedUserId) {
    // The identity sign-in already set ITS cookie for the other account. Discard that session (the bearer's own, nothing else)
    // so no later refresh can re-establish the Store session for it; the Store session was never touched.
    await accountsRevokeOwnSession(grant.access_token).catch(() => undefined);
    throw new StepUpAccountMismatch();
  }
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

/**
 * Does this browser + account offer the passkey way to confirm? The dialog offers the passkey FIRST when it does, the password as
 * the fallback. Any failure to find out reads as "no": the password path is always there.
 */
export async function passkeyStepUpAvailable(): Promise<boolean> {
  if (!passkeysSupported()) return false;
  try {
    return await hasPasskeyHere((await accountsToken()).access_token);
  } catch {
    return false;
  }
}

/** Re-confirm with a passkey (UV required server-side). Same subject check and Store-session exchange as the password path. */
export async function reauthWithPasskey(expectedUserId: string): Promise<ReauthStep> {
  const grant = await passkeyStepUpAssertion((await accountsToken()).access_token);
  return finish(grant, expectedUserId);
}
