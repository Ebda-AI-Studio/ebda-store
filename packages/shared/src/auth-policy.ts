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
 * How long the link in the "confirm your email" message works, in minutes, as the admin pages promise it. The identity
 * service owns the behaviour (`OTP_TTL_MINUTES.email`, apps/accounts/src/otp.ts); tests/unit/promised-link-times.test.ts
 * fails when the two differ.
 */
export const EMAIL_CONFIRM_LINK_TTL_MINUTES = 10;

/** The same for the emailed sign-in code (`LOGIN_CODE_TTL_MINUTES`, apps/accounts/src/login-code.ts), pinned by the same test. */
export const SIGN_IN_CODE_TTL_MINUTES = 10;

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
