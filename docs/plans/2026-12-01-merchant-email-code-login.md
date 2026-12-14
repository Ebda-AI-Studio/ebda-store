# Merchant sign-in by e-mail code (AUTH-PASSKEY-1, canon decision 46) - A3

## What is left (main + live read-only)

Decision 46: merchants sign in with a passkey or an e-mail code (no WhatsApp OTP); staff and admins with a passkey or authenticator.
On main: passkey sign-in exists and is live (`/passkey/login/*`, #105); no WhatsApp login path remains (#1170); staff second-factor
enrolment is enforced (#1191); step-up before payouts, role changes, refunds, impersonation is done (#1176, #1221, #1222, #1256).
`https://accounts.ebda.app/sign-in` 302s to `https://store.ebda.app/login` (200). Missing: the **e-mail code sign-in itself**. Today a
merchant who has no passkey can only sign in with the password (plus TOTP if enrolled); the e-mail code exists only as a proof for
enrolment and step-up. This plan builds the backend half; the sign-in page (UI) is a separate follow-up PR (visual work needs the
impeccable pass and Ahmad's side-by-side, rule M06).

## Scope (this PR: identity service only)

- `POST /login/code/request {email, aud}`: always 202 `sent_if_registered` (no enumeration). Issues a 6-digit `login` code, 10 min
  (Decision 36), mailed through the existing sender. Eligible = active, verified, role `store_admin`. Never `staff`, never
  `super_admin` (those keep passkey / authenticator), never an unverified or suspended account.
- `POST /login/code/verify {email, code, aud}`: single use, 5 tries, then the same session creation as a password login.
  If the account has TOTP enabled the response is the existing MFA challenge (code replaces the password, TOTP stays the second
  factor; amr `email,otp`).
- Storage for the `login` code: a dedicated store, NOT a reuse of `two_factor`, so an e-mailed login code can never answer an
  enrolment / step-up proof and the reverse. Two options (D07-021 expand-only decides; see "Storage options").

## Storage options (sketch, no code)

**Option B (recommended, expand-only): new table `login_codes`, migration `0008_login_codes.sql` (additive).**
Columns: `id` PK, `token` UNIQUE (sha256 of `otp:login:<user>:<code>`), `user_id` FK users ON DELETE CASCADE, `expires_at`, `used_at`,
`created_at`, `attempts` default 0, `sent` default 1; index on `(user_id)`. No `pending` column (login codes carry no signup data).
Code: `issueOtp` / `verifyOtp` stay as they are for the three existing types; a new `login-code.ts` offers `issueLoginCode` /
`verifyLoginCode` with the same shape (cap-first insert inactive, activate only under the 3 per 15 min cap, then kill older codes, all
one D1 batch; verify claims the attempt with a guarded UPDATE ... RETURNING before comparing, then compare-and-set `used_at`). The SQL
is duplicated on purpose rather than parameterising a table name in `otp.ts`, so the existing types and their tests are untouched.
Cost: ~80 lines of duplicated claim/cap logic, pinned by the same style of tests. Rollback: nothing existing changes; the new routes
simply stop being called. Account erasure: the FK cascade removes the rows; add the table to the erase list in `data.ts` check.
TTL policy test: gains `LOGIN_CODE_TTL_MINUTES <= 10` next to `OTP_TTL_MINUTES`.

**Option A (not recommended): rebuild `verification_tokens` to widen its `type` CHECK to include `'login'`.**
Create `verification_tokens_new`, copy rows, drop the old table, rename, recreate the `(user_id, type)` index; no inbound foreign keys.
Smallest code change (`OtpType` gains `login`, `OTP_TTL_MINUTES.login = 10`, one more branch) but it is a drop-and-recreate on a live
table: not expand-only (D07-021), a window where in-flight codes could be lost, and it needs a label.

Either way the routes, threat model, tests and step-up behaviour below are identical.

## Threat model

- Mailbox compromise = account takeover for a code-only merchant. Mitigation: a code session is weak by design. Its access token
  carries NO `auth_time`, so every Store API step-up guard (`requireRecentLogin`: payouts, keys, payment credentials, staff
  changes, assistant money tools, refunds) fails closed with 403 STEP_UP_REQUIRED and the existing dialog asks for the password or a
  passkey, which mints a fresh session. A merchant who also enrolled TOTP gets code + TOTP and a normal fresh `auth_time`.
- Guessing: 6 digits, 5 tries per code, a per-account and per-IP throttle counted BEFORE the check (same `hit` mechanism as login),
  send cap 3 per 15 min (`issueOtp`), a new code kills the old one. Request is throttled per IP and per e-mail.
- Enumeration: request is uniform (202, same body, same work shape); verify answers one generic 401 INVALID_CODE for unknown, wrong,
  expired, ineligible.
- Pre-hijacking: an unverified account never receives a login code (its e-mail proof is the signup code).
- Replay / race: the existing `verifyOtp` claim-then-compare and used_at compare-and-set (two parallel verifies: one wins).
- Session: `amr = 'email'`; `hasSecondFactor` stays false, so no `pa`, and a super admin can never be minted this way.

### Honest comparison with today (Opus addition c)

A mailbox compromise ALREADY allows a password reset today (`/password/forgot` mails a code that sets a new password, and a reset
session is a password session with a fresh `auth_time`). A code-only session is strictly weaker than that: no `auth_time`, no
credential change without the password or a <5-min passkey session. So this adds no new takeover path as long as the credential
rule below holds; what it adds is a way into the dashboard (read, ordinary edits) for whoever holds the mailbox, which a reset
already gave them with more power. It does not remove the password; a merchant can still use it.

### Credential management rule (Opus addition a)

Every credential endpoint goes through `requirePassword`: with a password sent it is checked (throttled); with none, only a session
whose `amr` has `hwk` and is <5 min old passes (#1258). It never looks at `auth_time`, so changing the auth_time logic later cannot
open it. A code session (`amr` email) has neither, so it is refused 403 STEP_UP_REQUIRED on: MFA enrol, MFA enrol code, recovery
codes regenerate, MFA disable, phone change, passkey add, passkey remove. A test per endpoint (no password and a wrong password).
Password change is not an identity-service endpoint: the Store API `/auth/change-password` re-asks the CURRENT password, so a code
session cannot use it without knowing it. I found no merchant e-mail-change endpoint in the identity service; the Store API side was
not audited beyond `/auth/change-password` and is listed under Not verified.

### Request limiter (Opus addition b)

`/login/code/request` copies `/password/forgot`: per-IP and per-address counters keyed on what the caller TYPED, never on whether the
account exists; always 202 with the same body; the lookup, the code and the send run in `waitUntil` after the response. A workerd
test sends 5 requests for a known and an unknown address and requires identical statuses and bodies, 429 on the 4th for both.

### Decisions taken

Storage: Option B (a new `login_codes` table, Opus ruling). Staff excluded, UI in a separate PR (Opus ruling).

## Step-up interaction (the one design decision to review)

`mintFor` stamps `auth_time` from the session creation. For a session whose `amr` has none of `pwd`, `otp`, `hwk` it omits
`auth_time`. Refresh keeps the same rule, because it re-mints from the stored session `amr`. The API needs no change: `isLoginRecent`
already fails closed on a missing claim.

### Store API profile phone (Opus ruling 2, 2026-12-01)

`PUT /auth/me` accepts `phone` with no step-up. The profile phone is a protected identifier (WhatsApp and account messages go there;
clearing it revokes the tied consent), so a code-only or stale session must not change it. Handler-level `assertRecentLogin` fires
only when the phone actually changes (set, change or clear; `profilePhoneNeedsStepUp` in lib/step-up.ts, #1256 pattern); a name-only
edit, or the unchanged phone echoed back, stays free. Applies to merchant, staff and admin sessions (identity tokens); shopper
(`customer`) sessions sign in on their store and carry no `auth_time`, so they are out of scope (follow-up to decide). Test:
workers-test/profile-phone-step-up.test.ts.

## Tests (workerd + D1 for accounts)

1. Eligible merchant: request mails one 6-digit code with ttl <= 10; verify returns a session; token has NO `auth_time`; a second
   verify with the same code is 401.
2. Ineligible (unknown, staff, super_admin, suspended, unverified): request still 202, nothing mailed; verify 401 generic.
3. Wrong code x5 burns the code; throttle returns 429; expired code refused.
4. TOTP-enabled merchant: verify returns `mfaRequired` + challenge; no session until `/login/mfa`; resulting token HAS `auth_time`.
5. Store API: a code-session token is refused 403 STEP_UP_REQUIRED on a guarded route (workerd, built Worker) and a password session
   passes.
6. TTL policy test updated: the login code lifetime <= 10 (Option B: its own constant; Option A: the exact-keys assertion forces it).
   Revert proof: remove the auth_time omission, remove the role gate, widen the TTL, drop the used_at write; each must fail a test.

## Must NOT change

Password login, passkey login, TOTP flow, step-up endpoints, any Store API route, session lifetime / revoke.

## Done = evidence

Test output + revert proofs in the PR body; Not verified: live mail delivery and the UI (follow-up PR).
