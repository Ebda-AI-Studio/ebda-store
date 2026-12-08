/**
 * Decisions 35 + 36 (Ahmad 2026-11-30): password-reset links live at most 30 minutes and work once; login / verification codes
 * live at most 10 minutes. This file FAILS when a lifetime is raised, when a code can be used twice, or when an expired code is
 * accepted. Revoke-is-instant is pinned elsewhere (identity.test.ts 'logout from one product kills the session for all of them').
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { env } from 'cloudflare:test';
import { fakes, seedUser, testEnv } from './helpers';
import { forgotPasswordFor } from '../src/app';
import { issueOtp, OTP_TTL_MINUTES, verifyOtp, type OtpType } from '../src/otp';

const RESET_MAX_MINUTES = 30;
const CODE_MAX_MINUTES = 10;

beforeEach(() => {
  fakes.mails.length = 0;
});

const lifetimeMinutes = async (userId: string, type: OtpType) => {
  const row = await env.DB.prepare(
    `SELECT created_at, expires_at FROM verification_tokens WHERE user_id = ?1 AND type = ?2 ORDER BY created_at DESC LIMIT 1`
  )
    .bind(userId, type)
    .first<{ created_at: string; expires_at: string }>();
  return (Date.parse(row!.expires_at) - Date.parse(row!.created_at)) / 60_000;
};

describe('code lifetimes are pinned to Decisions 35 + 36', () => {
  it('the constants: reset <= 30, verification / login / second-factor codes <= 10', () => {
    expect(OTP_TTL_MINUTES.password_reset).toBeLessThanOrEqual(RESET_MAX_MINUTES);
    expect(OTP_TTL_MINUTES.email).toBeLessThanOrEqual(CODE_MAX_MINUTES);
    expect(OTP_TTL_MINUTES.two_factor).toBeLessThanOrEqual(CODE_MAX_MINUTES);
    // a new code type must be classified here on purpose, not slip in with a long default
    expect(Object.keys(OTP_TTL_MINUTES).sort()).toEqual(['email', 'password_reset', 'two_factor']);
  });

  it('the STORED expiry of a freshly issued code of each type obeys the same bound', async () => {
    const u = await seedUser();
    for (const [type, max] of [
      ['password_reset', RESET_MAX_MINUTES],
      ['email', CODE_MAX_MINUTES],
      ['two_factor', CODE_MAX_MINUTES],
    ] as const) {
      expect(await issueOtp(env.DB, u, type)).toMatch(/^\d{6}$/);
      expect(await lifetimeMinutes(u.id, type), type).toBeLessThanOrEqual(max);
    }
  });

  it('a forgot-password mail carries the default reset lifetime (<= 30), never an override', async () => {
    const u = await seedUser();
    await forgotPasswordFor(testEnv() as never, u.email);
    const m = fakes.mails.find(x => x.to === u.email)!;
    expect(m.kind).toBe('password_reset');
    expect(m.ttlMinutes).toBeLessThanOrEqual(RESET_MAX_MINUTES);
  });
});

describe('codes are single use and die at expiry', () => {
  for (const type of ['password_reset', 'email', 'two_factor'] as const) {
    it(`${type}: the second use of an accepted code is refused`, async () => {
      const u = await seedUser();
      const code = (await issueOtp(env.DB, u, type))!;
      expect((await verifyOtp(env.DB, u, type, code)).ok).toBe(true);
      expect((await verifyOtp(env.DB, u, type, code)).ok).toBe(false);
    });

    it(`${type}: the right code is refused once its expiry has passed`, async () => {
      const u = await seedUser();
      const code = (await issueOtp(env.DB, u, type))!;
      await env.DB.prepare(
        `UPDATE verification_tokens SET expires_at = ?2 WHERE user_id = ?1 AND type = ?3`
      )
        .bind(u.id, new Date(Date.now() - 1000).toISOString(), type)
        .run();
      expect((await verifyOtp(env.DB, u, type, code)).ok).toBe(false);
    });
  }
});
