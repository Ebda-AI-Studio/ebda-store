# Code lifetimes pinned to Decisions 35 + 36 (A2, AUTH-PASSKEY-1)

## Gap map (origin/main, 2026-12-01)

Built already: reset code 15 min (accounts `otp.ts`, API `PASSWORD_RESET_TTL_MINUTES`), second-factor code 10 min, 5 tries, single use
(`used_at`); server-side sessions with `revoked_at`, the API asks `sessionRevoked(sid)` on every request; logout / revoke-all tests
(`identity.test.ts`) prove an unexpired access token dies at once.

Gaps: (G1) nothing pinned the lifetimes, so a raised constant passed CI. (G2) the signup/verify `email` code lived 30 min, and the
mail said "1 hours" for any code under an hour. (G3) staff-invite and chat-invite codes use the reset type with a 24 h override;
unpinned. Opus rulings 2026-12-01 (via controller #19): G1 yes, G2 yes (30 to 10), G3 invites stay 24 h with a call-site pin.

## What must work

- Reset <= 30 min, verify / second-factor codes <= 10 min, single use, expired refused; a new code type must be classified on purpose.
- Verify mail says minutes under an hour.

## Must NOT change

Invite links (24 h), reset 15 min, session lifetime and revoke, any route or schema.

## Done = evidence

Accounts workerd test `otp-ttl-policy.test.ts`, unit pin `auth-code-ttl-policy.test.ts`, unit `identity-directory.test.ts`; revert proof
(raise reset to 45, email back to 30, drop the expiry check, drop the used_at write, add an override to forgot-password).
