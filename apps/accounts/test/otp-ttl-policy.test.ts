/**
 * Decisions 35 + 36 (Ahmad 2026-11-30): password-reset links live at most 30 minutes and work once; login / second-factor codes
 * live at most 10 minutes. CONFIRM-LINK-24H-1 (Ahmad 2026-12-08): the sign-up confirmation link lives exactly 24 hours. This file FAILS when a lifetime is raised, when a code can be used twice, or when an expired code is
 * accepted. Revoke-is-instant is pinned elsewhere (identity.test.ts 'logout from one product kills the session for all of them').
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { call, fakes, seedUser, testEnv } from './helpers';
import { forgotPasswordFor } from '../src/app';
import { LOGIN_CODE_TTL_MINUTES } from '../src/login-code';
import { issueOtp, OTP_TTL_MINUTES, verifyOtp, type OtpType } from '../src/otp';

const RESET_MAX_MINUTES = 30;
const CODE_MAX_MINUTES = 10;
const CONFIRM_MINUTES = 24 * 60;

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
  it('the constants: reset <= 30, login / second-factor codes <= 10, sign-up confirmation 24 h', () => {
    expect(OTP_TTL_MINUTES.password_reset).toBeLessThanOrEqual(RESET_MAX_MINUTES);
    expect(OTP_TTL_MINUTES.email).toBe(CONFIRM_MINUTES);
    expect(LOGIN_CODE_TTL_MINUTES).toBeLessThanOrEqual(CODE_MAX_MINUTES);
    expect(OTP_TTL_MINUTES.two_factor).toBeLessThanOrEqual(CODE_MAX_MINUTES);
    // a new code type must be classified here on purpose, not slip in with a long default
    expect(Object.keys(OTP_TTL_MINUTES).sort()).toEqual(['email', 'password_reset', 'two_factor']);
  });

  it('the STORED expiry of a freshly issued code of each type obeys the same bound', async () => {
    const u = await seedUser();
    for (const [type, max] of [
      ['password_reset', RESET_MAX_MINUTES],
      ['email', CONFIRM_MINUTES],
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

describe('through the real endpoints, with the clock moved', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const password = 'Confirm!Pass123';
  const later = (from: number, minutes: number) => vi.setSystemTime(from + minutes * 60_000);

  for (const resend of [false, true]) {
    for (const [minutes, status] of [
      [CONFIRM_MINUTES - 1, 200],
      [CONFIRM_MINUTES + 1, 400],
    ] as const) {
      it(`confirmation ${resend ? 'sent again' : 'after sign-up'}: ${minutes} minutes later -> ${status}`, async () => {
        const start = Date.now();
        vi.useFakeTimers({ toFake: ['Date'], now: start });
        const email = `ttl-${crypto.randomUUID().slice(0, 8)}@example.com`;
        await call('/signup', { json: { email, password, firstName: 'Mona' } });
        if (resend) await call('/otp/resend', { json: { email } });
        const mails = fakes.mails.filter(m => m.to === email);
        expect(mails).toHaveLength(resend ? 2 : 1);
        expect(mails.at(-1)!.ttlMinutes).toBe(CONFIRM_MINUTES);
        later(start, minutes);
        const res = await call('/otp/verify', {
          json: { email, code: mails.at(-1)!.code, password },
        });
        expect(res.status).toBe(status);
      });
    }
  }

  for (const [minutes, works] of [
    [9, true],
    [11, false],
  ] as const) {
    it(`sign-in code ${minutes} minutes later: ${works ? 'works' : 'refused'}`, async () => {
      const u = await seedUser();
      const start = Date.now();
      vi.useFakeTimers({ toFake: ['Date'], now: start });
      await call('/login/code/request', { json: { email: u.email, aud: 'store' } });
      const { code } = fakes.mails.filter(m => m.kind === 'login_code').at(-1)!;
      later(start, minutes);
      const res = await call('/login/code/verify', {
        json: { email: u.email, code, aud: 'store' },
      });
      expect(res.ok).toBe(works);
    });
  }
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
