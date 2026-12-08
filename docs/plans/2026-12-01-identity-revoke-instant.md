# Instant revoke proven on the Store API (Decision 36 remainder)

- **What must work:** a session ended at the identity service is refused by the Store API on the very next request, with the same unexpired access token; another user's session is untouched.
- **Flows exercised:** identity access token -> `GET /auth/me` 200 -> `POST /auth/logout` (revokes the identity session) -> `GET /auth/me` 401 `TOKEN_REVOKED`.
- **Must NOT change:** any production code. Test-only: the workerd accounts stub now remembers `revokeSession` for sids containing `revocable-` (no other test's sid can match).
- **Done:** `apps/api/workers-test/identity-revoke-instant.test.ts` green on the built Worker; RED under three mutants (the API caches a live revocation answer per sid; the API ignores `revoked`; logout stops revoking the identity session).

Already built and proven before this (#1286 and earlier): reset <= 30 min, codes <= 10 min, single use, expiry, and the identity-side `revoked_at` flip (`apps/accounts/test/identity.test.ts`). The gap was the Store-side half: the stub always answered "not revoked", so nothing proved the API asks on every request.
