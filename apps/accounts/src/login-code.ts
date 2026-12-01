/**
 * E-mail sign-in codes (canon decision 46). Same mechanics as otp.ts, in their own table (migration 0008) so a sign-in code is
 * structurally unable to answer an enrolment, step-up or reset proof. 6 digits, hashed at rest, 5 tries, single use, 10 minutes.
 */
import type { UserRow } from './data';
import { iso, nowMs, randomCode, safeEqual, sha256Hex } from './util';

/** Decision 36: login codes live at most 10 minutes (pinned by test/otp-ttl-policy.test.ts). */
export const LOGIN_CODE_TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;
export const MAX_LOGIN_CODES_PER_15_MIN = 3;

const hashCode = (userId: string, code: string) => sha256Hex(`login-code:${userId}:${code}`);

/**
 * Issue a code. Returns the plain code to mail, or null over the send cap. Cap-first and atomic (one D1 batch): the new row is
 * inserted INACTIVE, becomes active only if the sends in the window are still under the cap, and only then are older codes
 * invalidated, so a burst cannot slip past the cap and "resend" spam cannot kill the code the owner holds.
 */
export async function issueLoginCode(
  db: D1Database,
  user: Pick<UserRow, 'id'>
): Promise<string | null> {
  const code = randomCode();
  const now = nowMs();
  const id = crypto.randomUUID();
  const res = await db.batch([
    db
      .prepare(
        `INSERT INTO login_codes (id, token, user_id, expires_at, used_at, created_at, sent) VALUES (?1,?2,?3,?4,?5,?5,0)`
      )
      .bind(
        id,
        await hashCode(user.id, code),
        user.id,
        iso(now + LOGIN_CODE_TTL_MINUTES * 60_000),
        iso(now)
      ),
    db
      .prepare(
        `UPDATE login_codes SET sent = 1, used_at = NULL
         WHERE id = ?1 AND (SELECT count(*) FROM login_codes WHERE user_id = ?2 AND sent = 1 AND created_at > ?3) < ?4`
      )
      .bind(id, user.id, iso(now - 15 * 60_000), MAX_LOGIN_CODES_PER_15_MIN),
    db
      .prepare(
        `UPDATE login_codes SET used_at = ?3
         WHERE user_id = ?1 AND used_at IS NULL AND id != ?2 AND (SELECT sent FROM login_codes WHERE id = ?2) = 1`
      )
      .bind(user.id, id, iso(now)),
    db.prepare(`DELETE FROM login_codes WHERE id = ?1 AND sent = 0`).bind(id),
  ]);
  return (res[1].meta.changes ?? 0) === 1 ? code : null;
}

/** Consumes the code on success. A wrong guess counts against the live code; the 5th burns it. */
export async function verifyLoginCode(
  db: D1Database,
  user: Pick<UserRow, 'id'>,
  code: string
): Promise<boolean> {
  if (!/^\d{6}$/.test(code ?? '')) return false;
  const live = await db
    .prepare(
      `SELECT id FROM login_codes WHERE user_id = ?1 AND used_at IS NULL AND sent = 1 AND expires_at > ?2 ORDER BY created_at DESC LIMIT 1`
    )
    .bind(user.id, iso())
    .first<{ id: string }>();
  if (!live) return false;
  // The attempt is claimed atomically BEFORE the comparison (parallel guesses share the 5-try budget).
  const row = await db
    .prepare(
      `UPDATE login_codes SET attempts = attempts + 1 WHERE id = ?1 AND used_at IS NULL AND attempts < ?2 RETURNING token, attempts`
    )
    .bind(live.id, MAX_ATTEMPTS)
    .first<{ token: string; attempts: number }>();
  if (!row) return false;
  if (!safeEqual(row.token, await hashCode(user.id, code))) {
    if (row.attempts >= MAX_ATTEMPTS)
      await db
        .prepare(`UPDATE login_codes SET used_at = ?2 WHERE id = ?1 AND used_at IS NULL`)
        .bind(live.id, iso())
        .run();
    return false;
  }
  const res = await db
    .prepare(`UPDATE login_codes SET used_at = ?2 WHERE id = ?1 AND used_at IS NULL`)
    .bind(live.id, iso())
    .run();
  return (res.meta.changes ?? 0) === 1;
}
