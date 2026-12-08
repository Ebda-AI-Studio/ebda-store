/**
 * A page that promises how long an emailed link or code works must promise what the server does. The sign-up page said
 * "24 hours" for a link that lives 10 minutes. The admin reads the shared constants; the identity service owns the
 * behaviour. Change one without the other and this fails.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EMAIL_CONFIRM_LINK_TTL_MINUTES,
  PASSWORD_RESET_TTL_MINUTES,
  SIGN_IN_CODE_TTL_MINUTES,
} from '../../packages/shared/src/auth-policy'; // the source the admin compiles, not an older build
import { LOGIN_CODE_TTL_MINUTES } from '../../apps/accounts/src/login-code';
import { OTP_TTL_MINUTES } from '../../apps/accounts/src/otp';

const messages = (l: 'ar' | 'en') =>
  JSON.parse(
    readFileSync(join(__dirname, `../../apps/admin/src/i18n/messages/${l}.json`), 'utf8')
  ) as {
    auth: { login: Record<string, string>; forgotPassword?: Record<string, string> };
    onboarding: {
      signup: { sent: Record<string, string> };
      verify: Record<string, string>;
    };
  };

describe('times the admin promises = times the identity service keeps', () => {
  it('email confirmation link', () => {
    expect(EMAIL_CONFIRM_LINK_TTL_MINUTES).toBe(OTP_TTL_MINUTES.email);
  });
  it('password reset link', () => {
    expect(PASSWORD_RESET_TTL_MINUTES).toBe(OTP_TTL_MINUTES.password_reset);
  });
  it('emailed sign-in code', () => {
    expect(SIGN_IN_CODE_TTL_MINUTES).toBe(LOGIN_CODE_TTL_MINUTES);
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
      expect(text).toContain('{minutes');
      expect(text.replace(/=\d+/g, '').replace('6-digit', '').replace('6 أرقام', '')).not.toMatch(
        /\d/
      );
    }
  });
});
