# Credential management accepts a passkey in place of the password (2026-12-01)

Stacked on #1256 (fix/step-up-scope-and-passkey: the passkey step-up endpoints and the shared dialog). Opus ruling: the conservative option from that plan.

Must work: the seven identity endpoints that took the account password in the body (`/passkey/register/options`, `/passkeys/:id/delete`, `/mfa/enroll`, `/mfa/bootstrap/code`, `/mfa/disable`, `/mfa/recovery-codes/regenerate`, `/phone`) accept EITHER the password (as today) OR no password from a session created by a passkey ceremony at most 5 minutes ago. Flows: admin security page, PasskeysPanel add / remove. Must NOT change: a password that is sent is always verified (a fresh passkey session never bypasses a wrong password); every other factor of an endpoint (TOTP code, e-mailed code, enrolment token, the "second-factor session" enrolment policy) is checked exactly as before; a fresh password-only session is not a passkey proof.

## How the session records it

`sessions.amr` (`pwd`, `pwd,otp`, `hwk`) and `sessions.created_at` (the `auth_time` the tokens carry). A passkey sign-in and the #1256 passkey step-up both create a session with `amr = hwk`. `requirePassword(c, user, password, sid)`: `password === undefined` -> look up the caller's own session (`sid` from the bearer, same user, not revoked) and require `hwk` in `amr` and `created_at` within 5 minutes (`PASSKEY_STEP_UP_MAX_AGE_MS`); otherwise the unchanged 403 STEP_UP_REQUIRED. A sent password takes the old throttled path.

## UI

`PasskeysPanel`: on STEP_UP_REQUIRED with a passkey registered for this host it calls the shared `requestStepUp()` (the same `StepUpDialog`, passkey first) and retries the action with no password. Cancel = nothing more is asked. If the server still refuses (the person used the dialog's password fallback, which yields a password session, or the account has TOTP / needs an e-mailed code) the panel's own form opens once, as today; one passkey attempt per action, no loop. No new visible element (the dialog and form are unchanged), so no new tap-target or copy.

## Known limits

An account with TOTP still needs the 6-digit code after the passkey (the second factor is not replaced), so it ends in the panel form once. A first factor for an account with no factor needs the e-mailed code as before.
