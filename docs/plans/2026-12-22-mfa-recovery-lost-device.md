# MFA recovery for a lost device (register row 516, last of the 9 super-admin-only capabilities)

Status: PLAN ONLY. Auth: Ahmad decides (needs-ahmad). No code in this PR.

## Findings on main (72c5a98af9)

- `apps/api/src/routes/mfa.routes.ts`: enroll/begin, enroll/verify, verify (TOTP or one of the backup codes), disable (needs a current TOTP code, revokes all sessions).
- A merchant, staff or super-admin (role != customer, no storeId) is identity-managed: `rejectIdentityManaged` (`middleware/auth.ts:768`) answers 409 `USE_IDENTITY_SERVICE` on these routes. Their MFA lives in the identity service (`accounts.ebda.app`, rulings ID-1/ID-2), not in this repo. `lib/identity-client.ts` has no MFA reset call.
- So "lost device AND no backup code" has no self-service path for a merchant: today a super admin has to intervene.

## Decision for Ahmad

Where does the path live? Recommendation: in the identity service (the source of truth), with this repo only surfacing it. Adding a second reset path in Store would touch a profile row the identity service ignores (the exact failure `rejectIdentityManaged` documents).

## Proposed flow (identity service owns it; Store changes are thin)

1. Sign-in screen "I lost my device" -> `POST /auth/mfa/recovery/start {email}` (public, always 202, same body for unknown email: no enumeration).
2. Email a single-use link (token hashed at rest, 30 min TTL) to the VERIFIED account email. Clicking it proves mailbox control, which is factor 1 of 2.
3. Factor 2, in order of preference: (a) an unused backup (recovery) code; (b) if none, a 24 h cooling-off: the account is told by email (and the old session list is notified) and the reset only completes after the delay unless the real owner cancels from the email. No instant email-only reset (a mailbox compromise would otherwise bypass MFA).
4. On completion: clear TOTP secret + backup codes, revoke every session and refresh token (`revokeIdentityUser`), force new enrolment at next sign-in, send a "your two-step sign-in was reset" email.
5. Super-admin accounts are excluded from self-service (they use the operator runbook).

## Rate limits and abuse

- start: 3 / hour / email and 10 / hour / IP (limiter keyed on the normalised email so a sprayed list cannot probe); finish: 5 failed / 15 min / token, then the token is burned.
- Tokens single-use, bound to user id + a `tokenVersion`; any password change, new session or successful sign-in with MFA voids a pending recovery.
- Impersonated sessions (`rejectImpersonated`) can never start or finish one.

## Audit

- One `auth.mfa_recovery.{requested,email_verified,code_used,cooling_off_started,cancelled,completed}` row each (userId, ip hash, user agent hash, no token, no email body), visible in the existing audit viewer (every table needs a viewer). Alert (P1 info) on > 3 completions per day platform-wide.

## Tests (written first, on workerd + D1 where it runs in the Worker)

- unknown email returns the same 202 and sends nothing; known email sends exactly one mail.
- token is single-use, expires at 30 min, voided by a password change.
- no backup code -> reset does NOT complete before 24 h; the owner's cancel link stops it.
- completion revokes all sessions and clears secret + codes; next sign-in forces enrolment.
- limiter: 4th start in an hour is 429; impersonated session is refused; super_admin is refused.
- mutation: delete the cooling-off check and the "no instant reset" test goes red.

## Slices after approval

1. Identity service: endpoints, token table, mails, audit rows (outside this repo).
2. Store: sign-in "I lost my device" link + admin copy (EN + AR in `en.json`/`ar.json`, 48 px targets), client call, e2e.
3. Operator runbook entry for super admins.

## Not decided here (Ahmad)

- 24 h cooling-off vs. a manual super-admin approval as factor 2 when no backup code exists.
- Whether store customers (HS256, in-Store MFA) get the same flow now or later; they already can disable MFA only with a code.

## Decisions recorded (Ahmad, 12-22)

- MFA-RECOVERY-24H-1222: the factor when there is no recovery code is the 24 h wait (no manual approval). Built in `apps/accounts` (the identity service lives in this repo): `src/mfa-recovery.ts`, routes `POST /mfa/recovery/{start,confirm,cancel,complete}`, migration `0010_mfa_recovery.sql`, tests `test/mfa-recovery.test.ts`; mails `mfa_recovery` + `mfa_recovery_cancel` in `apps/api` (`email-templates/mfa-recovery.ts`, `identity-directory.ts`).
- Audit rows live in their own table, `mfa_recovery_audit` (same shape as `admin_audit`): widening `admin_audit`'s event CHECK needs a table rebuild, which is not expand-only. PDPL export and erasure cover both tables; `bootstrap-super-admin.mjs --show-audit` still reads `admin_audit` only (super admins are excluded from recovery).
- Changes from the first sketch: the SAME 6-digit mailbox code starts the clock (confirm) and finishes the reset (complete, 24 h to 48 h after confirm); the cancel mail goes out at confirm (see MFA-CANCEL-LINK-1222 below); completion reuses the existing "MFA disabled" notice. A bare "start" never replaces a waiting request. A sign-in with an authenticator, recovery code or passkey, enrolling a new passkey or authenticator, turning two-step sign-in off, or a password reset cancels a waiting request. The reset itself leaves passkeys alone (their own factor). Backup codes already work at `/login/mfa`, so only the no-code case is new.
- Known limit, same as password reset: a mailbox attacker also receives the cancel link. The 24 h wait + notices + cancel on any device sign-in is the mitigation; a second channel (SMS to the account phone) is a possible later step.
- The sign-in page screens ("Lost your device?", `apps/accounts/src/sign-in-page.ts`, EN + AR) are built; the look needs Ahmad.
- No step takes an email: start takes the challenge of a password sign-in (MFA-RESET-RULE-1222) and returns a recovery token; confirm and complete take that token. An address alone gets one identical 401.
- Start on a request that is already waiting answers with its date (no mail, no new clock), so an owner who left the page comes back to finish.
- MFA-CANCEL-LINK-1222 (replaces the 6-digit cancel code above): the cancel mail has a button. Its link carries a 256-bit secret in the URL fragment (stored only as a hash); opening it only asks "Cancel the request?", and the button's POST cancels. No sign-in, single use, dies with the request, cancels and nothing else. Only misses are rate limited, per address; the right secret is never refused. A mailbox holder gains nothing new (a password reset already cancels with the mailbox alone).
- MFA-RESET-RULE-1222: only a PASSWORD sign-in can start (a mailed sign-in code cannot), and the password must be at least 7 days old; then the 24 h wait. `users.password_changed_at` (migration `0011`, set by a trigger on every password write) says since when; a row from before it counts from `updated_at`, which can only make a password look newer than it is. A password change after the start stops the finish.
- The 5-try cap on the mailbox code stays.
- The 24 h clock starts only after the cancel mail was accepted for sending; if it cannot be sent the request is closed.

## Store customers (MFA-RECOVERY-CUSTOMERS-1222): ships WITH customer MFA

Ahmad: "store customers get the same flow." Today there is nothing for it to recover: `mfa.routes.ts` `refuseMfaOnDoStore` refuses customer TOTP on every DO store (ruling NZ-ACCT-1; Postgres is gone), so a shopper cannot enrol a second factor. Recovery for customers therefore ships TOGETHER with customer MFA on the DO (enrol, verify, backup codes, disable), reusing this flow's shape (mailbox code, 24 h wait, cancel link, audit, sessions revoked), so no dead code lands now. Customer MFA on the DO is its own plan and a separate auth PR; this one stays merchants/staff only.
