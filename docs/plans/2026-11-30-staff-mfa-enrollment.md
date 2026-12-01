# Staff second-factor enrolment (AUTH-PASSKEY-1, canon decision 46)

## Problem

A staff member (non-owner team member) can sign in on a password alone and act on the store. Owners and super admins already have
their own gates; staff have none. Step-up before payouts (#1176) and assistant money tools (#1178) is separate.

## Finding: enrolment already exists

The identity service (apps/accounts) already enrols TOTP (`/mfa/enroll`, `/mfa/enroll/verify`) and passkeys (`/passkey/register*`)
for a staff token: password step-up, SECOND_FACTOR throttle, sealed secrets (`MFA_KEY` keyring), recovery codes. The admin UI
already has the panels at `/account/security`. No new endpoint and no new crypto. The missing half is ENFORCEMENT in the API.

## Design

1. accounts `getAccountState` gains `hasPasskey` (one indexed `LIMIT 1` read; additive RPC field).
2. api `assertStaffSecondFactor` (middleware/require-mfa.ts): enrolled = `mfaEnabled || hasPasskey`; reads the identity answer
   `authenticate` already fetched (memo), else one RPC; no binding (Node/dev) reads Postgres as the user. Unreadable account = not
   enrolled (fail closed).
3. Called from the staff branch of `requireStoreAccess` and `checkStoreAccess` (mixed-audience routes), i.e. after the membership
   check, so a non-member still gets the plain 403 FORBIDDEN. Refusal: 403 `MFA_ENROLLMENT_REQUIRED`, details `enrollAt`,
   `messageEn`, `messageAr`.
4. admin: `apiRequest` sends that code to `/account/security` (same path as super-admin `MFA_SETUP_REQUIRED`); en + ar fallback text.
   Enrolment and verify endpoints keep their existing rate limits (SECOND_FACTOR throttle); nothing is logged beyond existing audit.

## Threat model

Stolen/phished staff password or token: cannot act on a store until a factor is enrolled, and enrolling one needs the password
step-up plus (first factor) the existing ticket flow. Residual: an attacker with the password who enrols FIRST on a never-enrolled
staff account (same exposure as merchant first factor today, Ruling ID-15 covers super admin only); the owner's invite email proves the
mailbox. Account state is cached 30 s positive, so enrolment takes up to 30 s to unlock.

## Also gated / accepted

- Also gated: the MCP `isStoreMember` (staff members), same check, fails closed; the Orders PWA (staff-only) shows an en+ar message
  with a link (not a redirect, no loop) to the admin `/account/security` on 403 `MFA_ENROLLMENT_REQUIRED`.
- Accepted, out of scope: the WhatsApp owner-assistant `memberRole` path (read-only; its factor is the verified phone);
  impersonating an unenrolled staff member now 403s (support note: enrol them first or impersonate the owner);
  the 30 s cached account state means enrolment unlocks within 30 s, and a staff request that misses the request memo costs one
  extra `getAccountState` read (normally the memo from `authenticate` is reused, so no extra read).

## Must NOT change

Owner (`store_admin`) sign-in and access; super-admin MFA and `requireMfaEnrolled`; `requireRecentLogin` and the other step-ups;
non-store routes (auth, /account/security) which staff must reach to enrol. No migration (reads existing `passkey_credentials`).

## Deploy order

accounts first (adds `hasPasskey`), then api. Skew: api before accounts treats passkey-only staff as unenrolled until accounts deploys.

## Tests

tests/unit/staff-second-factor-gate.test.ts (no factor, TOTP, passkey, null account, old accounts, owner untouched, checkStoreAccess);
accounts rpc.test.ts (workerd+D1) hasPasskey; admin step-up-required.test.ts keys en+ar.

## Follow-ups (feat/staff-mfa-followups, Rulings MFA-SCOPE-1 + MFA-CUTOVER-1)

- Chat / WhatsApp-assistant: `memberRole` (lib/store-members.ts) applies `assertStaffSecondFactor`; an unenrolled staff member is
  not a member there (the bridge answers FORBIDDEN), an unreadable account throws (fail closed). Supersedes the "accepted, out of
  scope" line above for the staff path.
- Orders order detail: 403 MFA_ENROLLMENT_REQUIRED shows the ar+en enrol message and a 44 px link to admin `/account/security`
  (load, status update, manual refund); never "Order not found".
- Orders deploy bakes `NEXT_PUBLIC_ADMIN_URL=https://store.ebda.app` (public value, no secret).
- MCP: unenrolled staff key = the byte-identical 404 (silent, MFA-CUTOVER-1); an identity outage = 503 IDENTITY_UNAVAILABLE.
- Notice: the staff invite email now says two-factor is required (ar+en). NOT built: a one-off broadcast to existing owners and
  staff (no event marks "becomes required"; it needs a cross-tenant send run by the deploy job, not an agent).
