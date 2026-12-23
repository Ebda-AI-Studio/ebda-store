# Customer auth cutover (Postgres -> StoreDO)

The cutover is finished; the `/cutover/` write calls in this runbook answer 410.

NEON-ZERO-1 item N-9 (Ruling NZ-A3, NZ-N9-1..6 in `docs/plans/2026-11-02-neon-zero.md`). Run by the CONTROLLER; this repo holds no production credentials.
Scope: storefront CUSTOMERS (`users.role = 'customer'`, their refresh tokens, passkeys) of stores whose D1 `storage_backend` is `do`. Merchant / staff / admin auth is the identity service and is untouched.

## How the switch works

For a DO store the API serves customer auth from its StoreDO exactly when D1 `system_settings` has `customer_auth_cutover.<storeId>` (or the global `customer_auth_cutover.__all`). A store created on its DO gets its own row in the same D1 batch as its `stores` row. On the Worker (no Postgres) a DO store without a row is asked where it comes from: created in its DO, it is served there and its row is written; moved in (its DO holds `cf_import_ledger` / `cf_import_state` rows) or empty, sign-up, sign-in and setting a new password answer 503 `CUSTOMER_ACCOUNTS_NOT_MOVED` with a P1, until its accounts are copied with the script below (asking for a reset link keeps its one generic answer, and no mail goes out); orders, returns and product pages that need no account go on (`lib/customer-directory.ts`). A restore through `__import` leaves ledger rows, so an unmarked store restored that way counts as moved in. A backup holds the ledger table like any other, so `restoreFrom` brings it back or refuses. Deploying the code moves nothing. There is never a dual read. The DO tables are `_cauth_users`, `_cauth_refresh`, `_cauth_tokens`, `_cauth_passkeys`; the DO is the revocation authority (a revoke bumps `token_version` and revokes refresh rows in one section, then pushes the new version to the AuthState cache).

## Preconditions

1. Code deployed (`curl https://api.ebda.app/health` commit equals the tip of `main`; check every pipeline the merge triggered). The StoreDO creates its tables on start; no migration to run.
2. `CUTOVER_IMPORT_SECRET` set on the API Worker (>= 24 chars); `wrangler d1` access to `ebda-platform`.
3. Every store you pass is `storage_backend = 'do'` in D1 (the script refuses otherwise).
4. MFA check (Ruling NZ-N9-1): `SELECT id, email FROM users WHERE store_id = '<id>' AND role = 'customer' AND mfa_enabled AND mfa_secret IS NOT NULL;` should be empty. Any row cannot sign in on the DO until its MFA is cleared by hand.
5. Low traffic: customer registers / logins / refreshes of the store get a retryable 503 for roughly `drain + settle` (default 65 s).

## Steps

```
export CUTOVER_PG_URL=... CUTOVER_IMPORT_SECRET=...
F="--d1 ebda-platform --d1-target remote --d1-config apps/api/wrangler.jsonc --do-url https://api.ebda.app --allow-prod-read --store <uuid>"
node scripts/cf/cutover-customer-auth.mjs $F             # 1. DRY RUN: PG vs DO counts, marker state
node scripts/cf/cutover-customer-auth.mjs $F --commit    # 2. freeze -> drain -> snapshot -> copy -> read back + digest -> marker -> settle -> drift check on a NEW connection -> DO live -> unfreeze
node scripts/cf/cutover-customer-auth.mjs $F --status
# after EVERY DO store is done (and for stores created later):
node scripts/cf/cutover-customer-auth.mjs $F --commit --global   # also writes customer_auth_cutover.__all
```

`--commit` refuses a store whose marker exists or whose DO says live. It flips only if EVERY table of the store is equal on both sides. Exit 2 = Postgres changed after the copy (drift): the freeze is lifted, the DO is NOT marked live (imports stay open); re-run is refused by the marker, so investigate and re-apply the rows by hand through `importRows`. The freeze is the same mechanism as #407 (expiry + P1 if left behind, SIGINT/SIGTERM lift). Verification and reset links mailed before the flip stop working (Ruling NZ-N9-4).

## Before the first copy (Opus review of 7d03ec0cd)

- Set the Worker secret `CUSTOMER_AUTH_BACKUP_KEY` (32 random bytes, base64) BEFORE the flip: from then on a store with customer accounts fails its nightly backup without it, and the key is what restores them. Store it in the password manager.
- `--scrub-pg-url` (env `CUSTOMER_SCRUB_PG_URL`) is required with `--commit` unless `--keep-pg-copy`: after the verified flip the Postgres copy of the customers' refresh tokens, verification tokens, passkeys and credential columns is cleared, inside the freeze. A failed scrub leaves the flip standing: re-run with `--scrub-only --store <id>`.
- `--global` is refused while any `storage_backend = 'do'` store lacks its marker.
- After the cutover UNSET `CUTOVER_IMPORT_SECRET` (the import is also refused 423 per store once the marker exists).
- MFA accounts cannot sign in on the DO (Ruling NZ-N9-1); their refresh rows are not copied. Tell the store owners, who can clear it.

## Verify after the flip (VERIFIED / NOT VERIFIED, both halves)

- `--status`: marker PRESENT, DO counts equal the dry-run PG counts.
- A seeded customer logs in on the storefront, `/auth/me` is 200, refresh rotates, "sign out everywhere" makes the very next request 401, a reset link works once, a second store's customer with the same email is a different account.
- NOT verifiable without a device: a passkey sign-in (unit-tested at the service and DO level only).
- Postgres `users` rows of the copied customers are STALE from now on (Ruling NZ-N9-6) and are removed with the Neon decommission.

## Rollback

Only before traffic: delete the marker row (`DELETE FROM system_settings WHERE key = 'customer_auth_cutover.<id>'`); isolates that saw it keep serving the DO until they recycle, and rows written to the DO since are not in Postgres. After traffic: forward-fix.
