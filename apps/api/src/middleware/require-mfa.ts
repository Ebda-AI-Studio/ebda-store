import { Request, Response, NextFunction } from 'express';
import { withUser } from '@ebda/database';
import { cfBindings } from '../cf/bindings';
import { getAccountState } from '../lib/identity-client';
import { invalidateAccountState } from '../lib/identity-live-cache';
import { AppError } from './error-handler';
import { liveIdentityMemo } from './auth';
import { STEP_UP_MAX_AGE_SECONDS, isLoginRecent } from '../lib/step-up';

/**
 * Enforce MFA enrollment for super_admin users.
 *
 * - Non-super_admin roles (store_admin, customer, …) pass through immediately —
 *   MFA is opt-in for them, not enforced.
 * - For super_admin, reads mfaEnabled from the IDENTITY SERVICE (the authority for accounts, Rulings ID-1/ID-2: the live
 *   answer `authenticate` already fetched this request, else one RPC); only a deployment with no identity binding (Node,
 *   local dev) reads the Postgres `users` row. A Worker with Postgres gone never opens a transaction here.
 *   If not enrolled, returns
 *   403 MFA_SETUP_REQUIRED so the client can redirect to the enrollment page.
 *
 * Placement: mount AFTER `authenticate` (so req.user is populated) on
 * protected admin routers. Do NOT mount on /auth/* or /auth/mfa/* — those are
 * the routes a not-yet-enrolled super_admin must reach to enroll.
 */
export async function requireMfaEnrolled(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  // Only enforce for super_admin; all other roles skip through.
  if (req.user?.role !== 'super_admin') {
    return next();
  }

  try {
    const userId = req.user.userId;
    let mfaEnabled: boolean | undefined;
    const known = liveIdentityMemo(req).value?.account;
    if (known?.mfaEnabled) mfaEnabled = true;
    else if (cfBindings()?.ACCOUNTS) {
      // A kept "not enrolled" can be 30 s old: asked again before refusing, like assertStaffSecondFactor below (row 3499).
      mfaEnabled = (await getAccountState(userId))?.mfaEnabled;
      if (known && mfaEnabled) invalidateAccountState(userId);
    } else if (known) {
      mfaEnabled = false;
    } else {
      // `users` is RLS-scoped to the user itself: read as them.
      const u = await withUser(userId, tx =>
        tx.user.findUnique({ where: { id: userId }, select: { mfaEnabled: true } })
      );
      mfaEnabled = u?.mfaEnabled;
    }

    if (!mfaEnabled) {
      return next(
        new AppError(403, 'MFA_SETUP_REQUIRED', 'Super-admin must enable two-factor auth')
      );
    }

    next();
  } catch (err) {
    next(err);
  }
}

/** How recent the interactive login behind a session must be for a credential-class change (TEN-4). */
// pq-allow(unused-export): test seam, imported by tests/unit/session-role-lifecycle.test.ts
export { STEP_UP_MAX_AGE_SECONDS };

/**
 * TEN-4: a real step-up for credential-class changes (minting keys, staff and provider credentials).
 *
 * `requireMfaEnrolled` only ever bites a super_admin, so a stolen merchant session (cookie, XSS, an unattended laptop) could
 * mint a durable key or add staff with nothing more than the 30-day session. This gate asks for the one thing the identity
 * service already stamps on every token: `auth_time`, the instant of the interactive login (password + the second factor when
 * the account has one) behind the session. Older than {@link STEP_UP_MAX_AGE_SECONDS}, or absent, = 403 STEP_UP_REQUIRED, and
 * the client sends the user through the identity service's sign-in again, which mints a fresh session. 403 and not 401 on
 * purpose: a 401 would make clients try a refresh, which keeps the SAME auth_time and would loop.
 * Not a TOTP prompt per action (that needs an accounts-side endpoint and a UI): a fresh login already includes the factor.
 * Mount AFTER `authenticate`. Tokens that are not identity-service tokens carry no auth_time and are refused (fail closed).
 */
export function requireRecentLogin(req: Request, _res: Response, next: NextFunction): void {
  try {
    assertRecentLogin(req);
  } catch (err) {
    return next(err);
  }
  next();
}

/**
 * The same check as {@link requireRecentLogin}, for a handler that only needs the step-up for SOME of what it can do (PUT
 * /admin/users/:id: a name edit needs none, a role / status change does). Throws the identical 403 STEP_UP_REQUIRED; call it
 * before any write.
 */
export function assertRecentLogin(req: Request): void {
  const authTime = (req as Request & { accountsAuthTime?: number }).accountsAuthTime;
  if (!isLoginRecent(authTime)) {
    throw new AppError(403, 'STEP_UP_REQUIRED', 'Sign in again to confirm this change', {
      stepUp: true,
    });
  }
}

/**
 * AUTH-PASSKEY-1 (canon decision 46): a STAFF member (a non-owner team member) must have an enrolled second factor (TOTP or a
 * passkey, both enrolled through the identity service) before acting on a store. `requireStoreAccess` calls this for the staff
 * branch only; owners and super admins are unchanged (their own gates, above). Enrolment itself needs no new endpoint: the
 * identity service's `/mfa/enroll*` and `/passkey/register*` already take a staff token behind the password step-up and the
 * SECOND_FACTOR throttle. Reads the identity service (the account authority), reusing the answer `authenticate` already fetched
 * this request; fails CLOSED (an unreadable account is a 503 from the client, never a pass). That answer can come from the 30 s
 * account cache, so a "no factor" in it is asked again before anyone is refused: a colleague who has just enrolled was sent back
 * to the security page from every screen for up to 30 s (row 3499). A "has a factor" is used as it is, like before.
 */
export async function assertStaffSecondFactor(
  req: Request | undefined,
  userId: string
): Promise<void> {
  const known = req ? liveIdentityMemo(req).value?.account : undefined;
  let enrolled: boolean;
  if (known && (known.mfaEnabled || known.hasPasskey === true)) enrolled = true;
  else if (cfBindings()?.ACCOUNTS) {
    const a = await getAccountState(userId);
    enrolled = !!a && (a.mfaEnabled || a.hasPasskey === true);
    // The cached copy is behind the account: drop it, so the next requests do not each ask again.
    if (known && enrolled) invalidateAccountState(userId);
  } else if (known) {
    enrolled = false;
  } else {
    // Node / local dev (no identity binding): the Postgres rows, read as the user.
    enrolled = await withUser(userId, async tx => {
      const u = await tx.user.findUnique({ where: { id: userId }, select: { mfaEnabled: true } });
      if (u?.mfaEnabled) return true;
      return (await tx.passkeyCredential.count({ where: { userId } })) > 0;
    });
  }
  if (!enrolled) {
    throw new AppError(
      403,
      'MFA_ENROLLMENT_REQUIRED',
      'Set up two-factor sign-in (an authenticator app or a passkey) before working on this store',
      {
        enrollAt: '/account/security',
        messageEn:
          'Set up two-factor sign-in (an authenticator app or a passkey) before working on this store.',
        messageAr: 'فعّل التحقق بخطوتين (تطبيق مصادقة أو مفتاح مرور) قبل ما تشتغل على المتجر ده.',
      }
    );
  }
}
