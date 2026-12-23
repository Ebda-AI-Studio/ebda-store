/**
 * MFA lost-device recovery (MFA-RECOVERY-24H-1222). For an account that cannot produce an authenticator code and has no unused
 * recovery code (those already work at sign-in, /login/mfa):
 *   0. sign in  - every step needs the FIRST factor: start takes the live challenge /login just handed out for the missing second
 *                 factor and returns a recovery token (256 bits), and the other steps take that token. An address alone reaches
 *                 nothing: a stranger cannot mail the owner, use up a code, or learn whether an account exists (one 401 for all).
 *   1. start    - a code is mailed to the account address (30 min, 5 tries). While a request is already waiting nothing is mailed
 *                 or changed; the answer carries its date, so an owner who left the page comes back to the finish / cancel step.
 *   2. confirm  - the code proves the mailbox. A cancel link is mailed; once that mail is accepted the 24 h clock starts (no mail, no
 *                 clock). The link's secret (256 bits, in the URL fragment, stored as a hash) cancels with no sign-in and does nothing
 *                 else. Any successful MFA sign-in or password reset also cancels.
 *   3. complete - after 24 h (and within the next 24 h), the SAME mailbox code removes the authenticator + recovery codes and
 *                 signs every session out. There is never an instant e-mail-only reset.
 * Super admins are excluded (operator runbook). An account whose second step is a passkey uses the same path, and finishing
 * removes its passkeys with the authenticator (PASSKEY-RECOVERY-1222, awaits the owner of the product).
 * confirm and complete are counted before the code is compared (one guarded statement) and stop for good after 5 wrong codes: that
 * code removes a factor. Cancel has no counter on the request or the account: nobody may use up the owner's way to stop a reset.
 * Everything is single use and audited with no code, secret or hash.
 */
import { errorClass } from './audit-log';
import type { UserRow } from './data';
import { findUserById, revokeAllIfRecoveredStatements } from './data';
import { nowMs, randomCode, randomToken, safeEqual, sha256Hex } from './util';

const RECOVERY_CONFIRM_TTL_MS = 30 * 60_000;
const RECOVERY_WAIT_MS = 24 * 60 * 60_000;
const RECOVERY_WINDOW_MS = 24 * 60 * 60_000;
const MAX_ATTEMPTS = 5;
const RECOVERY_PASSWORD_AGE_MS = 7 * 24 * 60 * 60_000;

/** The account behind a live `mfa` sign-in challenge or `mfa-recovery` token; null for anything else. Consumes nothing. */
async function userOfSecret(
  db: D1Database,
  kind: 'mfa' | 'mfa-recovery',
  secret: string
): Promise<UserRow | null> {
  const row = await db
    .prepare(`SELECT user_id FROM challenges WHERE id = ?1 AND kind = ?2 AND expires_at > ?3`)
    .bind(await sha256Hex(secret), kind, nowMs())
    .first<{ user_id: string }>();
  return row ? findUserById(db, row.user_id) : null;
}

/** When this account's password is old enough to start a reset. A row from before the column counts from its last write. */
function passwordOldEnoughAt(user: UserRow): number {
  const changed = user.password_changed_at ?? Date.parse(user.updated_at);
  return (Number.isFinite(changed) ? changed : nowMs()) + RECOVERY_PASSWORD_AGE_MS; // unreadable date: not old enough
}

type RecoveryRefusal = {
  refused: 'RECOVERY_NEEDS_PASSWORD' | 'RECOVERY_PASSWORD_TOO_NEW';
  /** The date the password becomes old enough; null when it already is. */
  availableFrom: number | null;
};

/**
 * Trade the sign-in challenge (it stays usable for the normal second-factor step) for a recovery token. Only a PASSWORD sign-in
 * whose password is 7 days old may (MFA-RESET-RULE-1222): the mailbox alone, which can also set a new password, is not enough.
 * The reason is told only to the holder of a live challenge; everyone else gets the same null.
 */
export async function openRecovery(
  db: D1Database,
  challenge: string
): Promise<{ user: UserRow; token: string } | RecoveryRefusal | null> {
  const row = await db
    .prepare(`SELECT data FROM challenges WHERE id = ?1 AND kind = 'mfa' AND expires_at > ?2`)
    .bind(await sha256Hex(challenge), nowMs())
    .first<{ data: string }>();
  const user = row ? await userOfSecret(db, 'mfa', challenge) : null;
  if (!row || !user) return null;
  if (await eligibleForRecovery(db, user)) {
    const from = passwordOldEnoughAt(user);
    const availableFrom = from > nowMs() ? from : null;
    if ((JSON.parse(row.data) as { first?: string }).first === 'email')
      return { refused: 'RECOVERY_NEEDS_PASSWORD', availableFrom };
    if (availableFrom !== null) return { refused: 'RECOVERY_PASSWORD_TOO_NEW', availableFrom };
  }
  const token = randomToken();
  await db
    .prepare(
      `INSERT INTO challenges (id, kind, user_id, data, expires_at) VALUES (?1,'mfa-recovery',?2,'{}',?3)`
    )
    .bind(await sha256Hex(token), user.id, nowMs() + RECOVERY_CONFIRM_TTL_MS)
    .run();
  return { user, token };
}

export const recoveryUser = (db: D1Database, token: string): Promise<UserRow | null> =>
  userOfSecret(db, 'mfa-recovery', token);

/** A token opened with an old password must not outlive that password (or a finished recovery). */
async function dropRecoveryTokens(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare(`DELETE FROM challenges WHERE user_id = ?1 AND kind = 'mfa-recovery'`)
    .bind(userId)
    .run();
}

/** After a confirm, the page that is still open can also finish: its token lives as long as the request. */
export async function keepRecoveryToken(
  db: D1Database,
  token: string,
  eligibleAt: number
): Promise<void> {
  await db
    .prepare(`UPDATE challenges SET expires_at = ?2 WHERE id = ?1 AND kind = 'mfa-recovery'`)
    .bind(await sha256Hex(token), eligibleAt + RECOVERY_WINDOW_MS)
    .run();
}

/** The 6-digit mailbox code, bound to its request. */
const hashCode = (requestId: string, code: string) =>
  sha256Hex(`mfa-recovery:mailbox:${requestId}:${code}`);
/** Not bound to a request id: the secret is what finds the request. */
const hashCancelSecret = (secret: string) => sha256Hex(`mfa-recovery:cancel-link:${secret}`);

/**
 * Active, verified, with a second factor (authenticator or passkey), and not a platform admin (customers live in the Store,
 * not here).
 */
async function eligibleForRecovery(db: D1Database, user: UserRow): Promise<boolean> {
  if (
    user.status !== 'active' ||
    !user.email_verified ||
    (user.role !== 'store_admin' && user.role !== 'staff')
  )
    return false;
  if (user.mfa_enabled) return true;
  const passkey = await db
    .prepare(`SELECT 1 AS n FROM passkey_credentials WHERE user_id = ?1 LIMIT 1`)
    .bind(user.id)
    .first<{ n: number }>();
  return !!passkey;
}

type AuditEvent =
  | 'mfa_recovery_requested'
  | 'mfa_recovery_confirmed'
  | 'mfa_recovery_cancelled'
  | 'mfa_recovery_completed';

async function audit(
  db: D1Database,
  event: AuditEvent,
  user: UserRow,
  actor: string,
  detail = '{}'
) {
  await db
    .prepare(
      `INSERT INTO mfa_recovery_audit (event, user_id, email, actor, at, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
    )
    .bind(event, user.id, user.email.toLowerCase(), actor, nowMs(), detail)
    .run();
}

const OPEN = `completed_at IS NULL AND cancelled_at IS NULL`;

/** When the confirmed request of this account can be finished (it may already be past), or null when none is waiting. */
export async function waitingRecovery(db: D1Database, user: UserRow): Promise<number | null> {
  const r = await db
    .prepare(
      `SELECT eligible_at FROM mfa_recovery_requests WHERE user_id = ?1 AND ${OPEN} AND confirmed_at IS NOT NULL AND expires_at > ?2 LIMIT 1`
    )
    .bind(user.id, nowMs())
    .first<{ eligible_at: number }>();
  return r?.eligible_at ?? null;
}

/** Returns the mailbox code to mail, or null when nothing should be sent (not eligible, or a confirmed request is already waiting). */
export async function startRecovery(db: D1Database, user: UserRow): Promise<string | null> {
  if (!(await eligibleForRecovery(db, user))) return null;
  const now = nowMs();
  // A request that is already confirmed (waiting) is never replaced by a "start": restarting would reset the owner's clock or
  // kill their cancel link.
  if ((await waitingRecovery(db, user)) !== null) return null;
  const id = crypto.randomUUID();
  const code = randomCode();
  await db.batch([
    db
      .prepare(
        `UPDATE mfa_recovery_requests SET cancelled_at = ?2, cancelled_reason = 'superseded' WHERE user_id = ?1 AND ${OPEN}`
      )
      .bind(user.id, now),
    db
      .prepare(
        `INSERT INTO mfa_recovery_requests (id, user_id, code_hash, created_at, confirm_expires_at) VALUES (?1, ?2, ?3, ?4, ?5)`
      )
      .bind(id, user.id, await hashCode(id, code), now, now + RECOVERY_CONFIRM_TTL_MS),
  ]);
  await audit(db, 'mfa_recovery_requested', user, 'self');
  return code;
}

/** The newest open request that has not been confirmed yet / that is confirmed and waiting. */
async function openRow(db: D1Database, userId: string, confirmed: boolean): Promise<string | null> {
  const r = await db
    .prepare(
      `SELECT id FROM mfa_recovery_requests WHERE user_id = ?1 AND ${OPEN} AND confirmed_at IS ${
        confirmed ? 'NOT NULL' : 'NULL'
      } ORDER BY created_at DESC LIMIT 1`
    )
    .bind(userId)
    .first<{ id: string }>();
  return r?.id ?? null;
}

/**
 * Mailbox proven: mails the cancel link, and ONLY once that mail was accepted starts the 24 h clock. That mail is how the owner learns
 * of the request and stops it, so without it there is no request: a failed send closes it ('mail-failed'). Null = wrong or dead code.
 */
export async function confirmRecovery(
  db: D1Database,
  user: UserRow | null,
  code: string,
  /** Must reject unless the mail left for the provider. */
  mailCancelLink: (cancelSecret: string) => Promise<void>
): Promise<{ eligibleAt: number } | 'mail-failed' | null> {
  if (!user || !(await eligibleForRecovery(db, user)) || !/^\d{6}$/.test(code)) return null;
  const now = nowMs();
  const id = await openRow(db, user.id, false);
  if (!id) return null;
  // The attempt is claimed BEFORE the comparison: K parallel guesses get at most MAX_ATTEMPTS comparisons in total.
  const row = await db
    .prepare(
      `UPDATE mfa_recovery_requests SET confirm_attempts = confirm_attempts + 1
       WHERE id = ?1 AND ${OPEN} AND confirmed_at IS NULL AND confirm_expires_at > ?2 AND confirm_attempts < ?3 RETURNING code_hash`
    )
    .bind(id, now, MAX_ATTEMPTS)
    .first<{ code_hash: string }>();
  if (!row || !safeEqual(row.code_hash, await hashCode(id, code))) return null;
  const cancelSecret = randomToken(); // 256 bits: it goes into a link, and only its hash is stored
  // Claimed before the send, so a double click mails ONE cancel link. If this instance dies mid-send no clock runs: a new start replaces the row.
  const claimed = await db
    .prepare(
      `UPDATE mfa_recovery_requests SET cancel_hash = ?2
       WHERE id = ?1 AND ${OPEN} AND confirmed_at IS NULL AND cancel_hash IS NULL`
    )
    .bind(id, await hashCancelSecret(cancelSecret))
    .run();
  if ((claimed.meta.changes ?? 0) === 0) return null;
  try {
    await mailCancelLink(cancelSecret);
  } catch (e) {
    // eslint-disable-next-line no-console -- pq-allow(no-console): structured worker log, the error class only (no address, no code)
    console.error(JSON.stringify({ msg: 'recovery cancel mail failed', error: errorClass(e) }));
    await db
      .prepare(
        `UPDATE mfa_recovery_requests SET cancelled_at = ?2, cancelled_reason = 'mail-failed' WHERE id = ?1 AND ${OPEN}`
      )
      .bind(id, nowMs())
      .run();
    await audit(db, 'mfa_recovery_cancelled', user, 'self', '{"by":"mail-failed"}');
    return 'mail-failed';
  }
  const confirmedAt = nowMs(); // the owner gets the full 24 h from the mail
  const eligibleAt = confirmedAt + RECOVERY_WAIT_MS;
  const res = await db
    .prepare(
      `UPDATE mfa_recovery_requests SET confirmed_at = ?2, eligible_at = ?3, expires_at = ?4
       WHERE id = ?1 AND ${OPEN} AND confirmed_at IS NULL`
    )
    .bind(id, confirmedAt, eligibleAt, eligibleAt + RECOVERY_WINDOW_MS)
    .run();
  if ((res.meta.changes ?? 0) === 0) return null;
  await audit(db, 'mfa_recovery_confirmed', user, 'self', JSON.stringify({ eligibleAt }));
  return { eligibleAt };
}

/**
 * The button on the page the cancel mail opens (MFA-CANCEL-LINK-1222). The secret alone finds its request, so there is no sign-in,
 * account or attempt counter that anyone else could use up. One statement: single use, and dead with the request. It only cancels.
 */
export async function cancelRecovery(db: D1Database, secret: string): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE mfa_recovery_requests SET cancelled_at = ?2, cancelled_reason = 'owner'
       WHERE cancel_hash = ?1 AND ${OPEN} AND (expires_at IS NULL OR expires_at > ?2) RETURNING user_id`
    )
    .bind(await hashCancelSecret(secret), nowMs())
    .first<{ user_id: string }>();
  if (!row) return false;
  const user = await findUserById(db, row.user_id);
  if (user) await audit(db, 'mfa_recovery_cancelled', user, 'self', '{"by":"cancel-link"}');
  return true;
}

/**
 * The real owner proved the device (a successful MFA sign-in) or the password was reset: any open request is dead.
 * Audited only when something was actually cancelled.
 */
export async function cancelOpenRecovery(
  db: D1Database,
  user: UserRow,
  reason: 'mfa-signin' | 'password-reset' | 'factor-enrolled' | 'mfa-disabled'
): Promise<void> {
  const res = await db
    .prepare(
      `UPDATE mfa_recovery_requests SET cancelled_at = ?2, cancelled_reason = ?3 WHERE user_id = ?1 AND ${OPEN}`
    )
    .bind(user.id, nowMs(), reason)
    .run();
  await dropRecoveryTokens(db, user.id);
  if ((res.meta.changes ?? 0) > 0)
    await audit(db, 'mfa_recovery_cancelled', user, 'self', JSON.stringify({ by: reason }));
}

type CompleteResult =
  | { status: 'done'; passkeys: number }
  | { status: 'waiting'; eligibleAt: number }
  | { status: 'invalid' };

/** After the wait: the same mailbox code removes the authenticator and recovery codes and ends every session. */
export async function completeRecovery(
  db: D1Database,
  user: UserRow | null,
  code: string
): Promise<CompleteResult> {
  const invalid: CompleteResult = { status: 'invalid' };
  if (!user || !(await eligibleForRecovery(db, user)) || !/^\d{6}$/.test(code)) return invalid;
  const now = nowMs();
  const id = await openRow(db, user.id, true);
  if (!id) return invalid;
  const row = await db
    .prepare(
      `UPDATE mfa_recovery_requests SET complete_attempts = complete_attempts + 1
       WHERE id = ?1 AND ${OPEN} AND expires_at > ?2 AND complete_attempts < ?3 RETURNING code_hash, eligible_at, created_at`
    )
    .bind(id, now, MAX_ATTEMPTS)
    .first<{ code_hash: string; eligible_at: number; created_at: number }>();
  if (!row || !safeEqual(row.code_hash, await hashCode(id, code))) return invalid;
  // The password that started this is gone (by whatever path wrote it): the reset dies with it.
  if (user.password_changed_at !== null && user.password_changed_at >= row.created_at)
    return invalid;
  if (now < row.eligible_at) {
    // right code, too early: not a failed guess, so give the attempt back
    await db
      .prepare(
        `UPDATE mfa_recovery_requests SET complete_attempts = complete_attempts - 1 WHERE id = ?1`
      )
      .bind(id)
      .run();
    return { status: 'waiting', eligibleAt: row.eligible_at };
  }
  // One batch: the user row changes only if the request is STILL open, eligible and unexpired at this instant, and the sign-out and
  // the audit row go with it. A worker that stops here has done all of it or none.
  const [reset, closed, passkeys] = await db.batch([
    db
      .prepare(
        `UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_backup_codes = '[]', mfa_enrolled_at = NULL, mfa_last_step = NULL
         WHERE id = ?1 AND EXISTS (SELECT 1 FROM mfa_recovery_requests r WHERE r.id = ?2 AND ${OPEN} AND eligible_at <= ?3 AND expires_at > ?3
           AND (users.password_changed_at IS NULL OR users.password_changed_at < r.created_at))`
      )
      .bind(user.id, id, now),
    db
      .prepare(
        `UPDATE mfa_recovery_requests SET completed_at = ?2 WHERE id = ?1 AND ${OPEN} AND eligible_at <= ?2 AND expires_at > ?2
         AND EXISTS (SELECT 1 FROM users u WHERE u.id = mfa_recovery_requests.user_id
           AND (u.password_changed_at IS NULL OR u.password_changed_at < mfa_recovery_requests.created_at))`
      )
      .bind(id, now),
    // the lost device held the passkeys too: left in place they would be the only factor, and the password could not sign in
    db
      .prepare(
        `DELETE FROM passkey_credentials WHERE user_id = ?1 AND EXISTS (SELECT 1 FROM mfa_recovery_requests WHERE id = ?2 AND completed_at = ?3)`
      )
      .bind(user.id, id, now),
    ...revokeAllIfRecoveredStatements(db, user.id, 'mfa-recovery', id, now),
    db
      .prepare(
        `INSERT INTO mfa_recovery_audit (event, user_id, email, actor, at, detail)
         SELECT 'mfa_recovery_completed', ?1, ?2, 'self', ?3, '{}' WHERE EXISTS (SELECT 1 FROM mfa_recovery_requests WHERE id = ?4 AND completed_at = ?3)`
      )
      .bind(user.id, user.email.toLowerCase(), now, id),
  ]);
  if ((reset.meta.changes ?? 0) === 0 || (closed.meta.changes ?? 0) === 0) return invalid;
  // left over, they open nothing: the request they belong to is closed
  await dropRecoveryTokens(db, user.id);
  return { status: 'done', passkeys: passkeys.meta.changes ?? 0 };
}
