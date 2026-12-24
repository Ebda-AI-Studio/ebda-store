# MFA Recovery Runbook

Use this when an admin or merchant has lost their authenticator app and cannot sign in.

Two-step sign-in data lives in the identity service (`apps/accounts`, Cloudflare D1). The person recovers it themselves. **Staff have no working way to reset it today.**

---

## Option 1: Sign in with a passkey

If the person added a passkey earlier, they choose **Sign in with a passkey**. No code is asked for.

## Option 2: Use a recovery code

A set of 10 recovery codes is shown when the authenticator is set up. Each works once.

1. Sign in as usual.
2. At the code step, choose **Use a backup code instead**.
3. Enter an unused code.
4. **Straight away** (within 10 minutes), open **Account → Security** and add a passkey. It asks for the account password; someone who signs in with an emailed code must have set one.

Step 4 matters. Without the old authenticator, a recovery code cannot be used to make new codes, turn two-step off or set up a new authenticator: those ask for a current authenticator code. A passkey added now lets the person sign in once the codes run out.

---

## Neither a passkey nor a recovery code

The person can remove two-step sign-in themselves, with a 24 hour wait. This works for active, verified `store_admin` and `staff` accounts.

1. Sign in with the **password** (an emailed sign-in code is refused). The password must be at least 7 days old.
2. At the second step, choose **Lost your device?**.
3. A code is emailed (30 minutes, 5 tries). Enter it.
4. A mail with a cancel button goes out and a 24 hour wait starts.
5. Within the 24 hours after the wait, sign in again and enter the **same** code. This removes the authenticator, the recovery codes and all passkeys, and signs every session out.

A password reset, a successful second-step sign-in or the cancel button stops the request.

Still true:

- There is no staff or super-admin action that turns two-step off for someone else.
- `scripts/mfa-reset.ts` changes the old database, not the identity service. Running it does not help. Do not use it.
- Do not edit the identity database by hand.

Platform super admins are excluded from the self-service way: nothing restores their access today. Raise it with the owner of the identity service.

---

## People who still have their authenticator

They can make a new set of recovery codes under **Account → Security → Recovery codes** with their password and a current authenticator code. The old set stops working at once, and the account owner is emailed.

---

## Notes on fail-open behavior

Written for the old database and its reset script; not re-checked against the identity service.

The revocation system (jti denylist + `tokenVersion` cache) is **fail-open** on Redis outage. If Redis is down when the reset script runs, the `tokenVersion` bump is persisted to the database immediately, but existing sessions will not be rejected until Redis recovers and re-populates the cache from the DB. During a Redis outage, old tokens temporarily remain valid. This is a documented tradeoff to prevent locking everyone out; pair with the Redis uptime alert in UptimeRobot.
