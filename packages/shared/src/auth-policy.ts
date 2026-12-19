/**
 * Password-reset link lifetime, in minutes. ONE number for the API (the token
 * row's `expiresAt`, the email copy) and the Ebda Store pages that tell the
 * merchant how long the link lasts, so the promise on screen can never drift
 * from the behaviour. 15 (S5-2, 2026-09-22 security audit; Ruling
 * EBDA-PWRESET-2): a link outstanding longer is a longer window for a
 * forwarded or intercepted email to take over the account.
 */
export const PASSWORD_RESET_TTL_MINUTES = 15;

/**
 * How long the emailed sign-in code works, as the admin pages promise it. The identity service owns the behaviour
 * (`LOGIN_CODE_TTL_MINUTES`, apps/accounts/src/login-code.ts); tests/unit/promised-link-times.test.ts fails when the two
 * differ.
 */
export const SIGN_IN_CODE_TTL_MINUTES = 10;

/** How long the identity service refuses after too many tries on the confirmation page (`CODE_GUESS`, apps/accounts/src/throttle.ts), pinned by the same test. */
export const CODE_TRIES_WAIT_MINUTES = 15;

/**
 * How a promised time is said on screen: "{n} minutes" below 60 minutes, "{n} hours" from 60 on (whole hours, rounded
 * down so a page never promises more than the link gives). The message picks the word and the plural form from
 * `unit` and `n`; pages pass these two values, never a typed number.
 */
export function promisedTime(minutes: number): { unit: 'minutes' | 'hours'; n: number } {
  return minutes < 60
    ? { unit: 'minutes', n: minutes }
    : { unit: 'hours', n: Math.floor(minutes / 60) };
}

/** How long the "confirm your email" link works, as every page says it (`OTP_TTL_MINUTES.email`, apps/accounts/src/otp.ts), pinned by the same test. */
export const EMAIL_CONFIRM_LINK_TIME = promisedTime(24 * 60);

/**
 * How long after the interactive sign-in (with a second factor) a platform administrator keeps platform-admin power (Ruling
 * ID-15). ONE number for both enforcers: the identity service refuses to mint `pa` for an older session
 * (`apps/accounts/src/app.ts`) and the Store API refuses a `pa` token whose `auth_time` is older
 * (`apps/api/src/middleware/auth.ts`); both answer 401 REAUTH_REQUIRED. 30 days since 2026-12-19 (Ahmad: "Make it longer
 * 30 days"; it was 12 hours). Pinned by tests/unit/platform-admin-reauth-limit.test.ts.
 */
export const PLATFORM_ADMIN_MAX_AUTH_AGE_SECONDS = 30 * 24 * 3600;
