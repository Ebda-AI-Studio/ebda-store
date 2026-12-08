/**
 * A page that promises how long an emailed link or code works must promise what the server does. The sign-up page said
 * "24 hours" for a link that lives 10 minutes. The admin reads the shared constants; the identity service owns the
 * behaviour. Change one without the other and this fails.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IntlMessageFormat } from 'intl-messageformat';
import {
  CODE_TRIES_WAIT_MINUTES,
  EMAIL_CONFIRM_LINK_TIME,
  PASSWORD_RESET_TTL_MINUTES,
  SIGN_IN_CODE_TTL_MINUTES,
  promisedTime,
} from '../../packages/shared/src/auth-policy'; // the source the admin compiles, not an older build
import { LOGIN_CODE_TTL_MINUTES } from '../../apps/accounts/src/login-code';
import { OTP_TTL_MINUTES } from '../../apps/accounts/src/otp';
import { CODE_GUESS, WINDOW_MS } from '../../apps/accounts/src/throttle';

const messages = (l: 'ar' | 'en') =>
  JSON.parse(
    readFileSync(join(__dirname, `../../apps/admin/src/i18n/messages/${l}.json`), 'utf8')
  ) as {
    auth: { login: Record<string, string>; forgotPassword?: Record<string, string> };
    onboarding: {
      signup: { sent: Record<string, string> };
      verify: Record<string, string>;
      flow: { verifyGate: Record<string, string> };
    };
  };

describe('times the admin promises = times the identity service keeps', () => {
  it('email confirmation link', () => {
    expect(EMAIL_CONFIRM_LINK_TIME).toEqual(promisedTime(OTP_TTL_MINUTES.email));
  });
  it('password reset link', () => {
    expect(PASSWORD_RESET_TTL_MINUTES).toBe(OTP_TTL_MINUTES.password_reset);
  });
  it('emailed sign-in code', () => {
    expect(SIGN_IN_CODE_TTL_MINUTES).toBe(LOGIN_CODE_TTL_MINUTES);
  });
  it('the wait after too many tries on the confirmation page', () => {
    expect(CODE_TRIES_WAIT_MINUTES * 60_000).toBe(CODE_GUESS.windowMs ?? WINDOW_MS);
  });
  it.each([
    ['en', 'Wait 15 minutes,'],
    ['ar', 'استنى 15 دقيقة،'],
  ] as const)('%s: says that wait, and no time for the resend limit', (l, wait) => {
    const { verify, flow } = messages(l).onboarding;
    expect(
      new IntlMessageFormat(verify.rateLimited, l).format(promisedTime(CODE_TRIES_WAIT_MINUTES))
    ).toContain(wait);
    for (const text of [verify.resendLimited, flow.verifyGate.rateLimited])
      expect(text).not.toMatch(/minute|دقيقة|\d/);
  });

  it.each(['ar', 'en'] as const)('%s: these texts take the minutes, they never type them', l => {
    const m = messages(l);
    const texts = [
      m.onboarding.signup.sent.body,
      m.onboarding.signup.sent.resent,
      m.onboarding.verify.invalid,
      m.onboarding.verify.resent,
      m.onboarding.verify.wrongPassword,
      m.auth.login.codeSubtitle,
    ];
    for (const text of texts) {
      expect(text).toContain('{unit, select');
      expect(text.replace(/=\d+/g, '').replace('6-digit', '').replace('6 أرقام', '')).not.toMatch(
        /\d/
      );
    }
  });
});

describe('the time text says minutes below 60 and hours from 60 on', () => {
  const say = (l: 'ar' | 'en', minutes: number) => {
    const m = messages(l);
    return new IntlMessageFormat(m.onboarding.signup.sent.resent, l).format({
      ...promisedTime(minutes),
    }) as string;
  };

  it('picks the unit from the number of minutes', () => {
    expect(promisedTime(10)).toEqual({ unit: 'minutes', n: 10 });
    expect(promisedTime(59)).toEqual({ unit: 'minutes', n: 59 });
    expect(promisedTime(60)).toEqual({ unit: 'hours', n: 1 });
    expect(promisedTime(1440)).toEqual({ unit: 'hours', n: 24 });
    expect(promisedTime(90)).toEqual({ unit: 'hours', n: 1 });
  });

  it("the page text for today's constant carries the number the constant says", () => {
    const t = EMAIL_CONFIRM_LINK_TIME;
    const word = t.unit === 'hours' ? /hour/ : /minute/;
    expect(say('en', OTP_TTL_MINUTES.email)).toMatch(new RegExp(`${t.n} ${word.source}`));
  });

  it('English: 1 and many, minutes and hours', () => {
    expect(say('en', 1)).toContain('works for 1 minute.');
    expect(say('en', 10)).toContain('works for 10 minutes.');
    expect(say('en', 60)).toContain('works for 1 hour.');
    expect(say('en', 1440)).toContain('works for 24 hours.');
  });

  it('Arabic: one, two, few (3-10), many (11+), minutes and hours', () => {
    const tail = (minutes: number) => say('ar', minutes).match(/شغال لمدة (.*?)\./)?.[1];
    expect(tail(1)).toBe('دقيقة');
    expect(tail(2)).toBe('دقيقتين');
    expect(tail(5)).toBe('5 دقايق');
    expect(tail(10)).toBe('10 دقايق');
    expect(tail(15)).toBe('15 دقيقة');
    expect(tail(60)).toBe('ساعة');
    expect(tail(120)).toBe('ساعتين');
    expect(tail(180)).toBe('3 ساعات');
    expect(tail(10 * 60)).toBe('10 ساعات');
    expect(tail(24 * 60)).toBe('24 ساعة');
  });
});
