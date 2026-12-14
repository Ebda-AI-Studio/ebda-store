# Step-up scope and passkey step-up (2026-12-01)

Must work: (1) a super admin saves a first/last-name edit of any user with NO step-up; a role / status / e-mail / phone / password change still needs a recent sign-in, enforced by the server. (2) a passkey-first super admin re-confirms with the passkey (UV required), password stays the fallback. Flows: admin `/users/[id]` save; the shared `StepUpDialog` (any 403 STEP_UP_REQUIRED). Must NOT change: the 403 STEP_UP_REQUIRED contract, `requireRecentLogin` on every other guarded route, the 30 min window, the password + TOTP path. Done: tests red on main / green here (see PR "Mutation check").

## Triage (from code, before any change)

1. Scope: REAL, server side. `apps/api/src/routes/admin.routes.ts` (main, PUT `/users/:id`) mounted `requireRecentLogin` as route middleware (#1221), so ANY body, a name included, got 403 when `auth_time` was older than 30 min. The UI only reacts: `apps/admin/src/lib/api.ts` calls `requestStepUp` solely on a 403 STEP_UP_REQUIRED, and `users/[id]/page.tsx` `handleSave` just calls `apiPut`. #1243 did not cause it (it made role/status absent on a name edit, but the guard never looked at the body). No UI/server mismatch: the server was the only decider.
2. Method: REAL. `StepUpDialog` only called `accountsLogin` (password, then TOTP); a passkey-first account got "sign out and sign in again with your passkey" (dead end), so a passkey-only person could never confirm a role change.

## Change

1. Server decides per change. `requireRecentLogin` is removed from PUT `/users/:id`; the handler calls `assertRecentLogin(req)` (same AppError, same 403) before any write, including both store-DO customer branches, when `adminUserEditNeedsStepUp(data, existing)`. The rule is an ALLOW-LIST of free fields (`firstName`, `lastName` only; `storeId` is a tenant selector and needs the step-up, Opus review 2026-12-01); anything else that would change the stored value (role, status, e-mail, phone, password, any field added later) is sensitive, so a new field is guarded by default. Equal role / status / e-mail (the form re-sends the loaded e-mail) is no change. This deliberately NARROWS #1221 for this one route (the #1243 plan said the route-level step-up must not change; this is the live finding that overrides it). POST (owner invite) and DELETE (removal) keep the blanket guard.
2. Passkey step-up in the identity service (`apps/accounts`): `POST /passkey/step-up/options` and `/verify`, both behind `bearerAuth`. Reuses `passkeys.beginAuthentication/finishAuthentication` (one code path for UV, origin, counter compare-and-set) with a `bind` argument.

## Design choices (conservative; Opus reviews)

- Challenge storage: the existing D1 `challenges` table, a NEW kind `passkey-step-up` with `user_id` set, consumed by `DELETE ... RETURNING` (single use, race-safe). A login challenge is refused at step-up and a step-up challenge is refused at login (kinds never cross). No migration.
- TTL: 2 minutes (sign-in is 5): asked and answered in one sitting.
- Binding: options carry `allowCredentials` = only the bearer's credentials for this rpId (409 `NO_PASSKEY_HERE` if none). Verify requires `challenge.user_id == bearer` AND `credential.user_id == bearer`. UV required (`requireUserVerification`), counter compare-and-set, origin allow-list, same failure throttle as sign-in keyed by user.
- Result: a fresh session like a sign-in (`amr` hwk), so the Store API keeps reading `auth_time` and nothing in the API changes. The old session is left alone, exactly as with the password step-up; the client keeps its existing "token subject must equal the signed-in user" check. Alternative not taken: a per-purpose step-up token minted without a session (more moving parts in the API); revisit if a session per step-up becomes noisy.
- UI: one shared `StepUpDialog` (mounted once, used for every 403). It asks the identity service whether the account has a passkey on THIS host, offers it first, password behind "Use password instead". A password-first typed by a passkey-first account switches to the passkey instead of the old dead end.

## NOT done (decision for Opus / Ahmad)

`PasskeysPanel` (security settings) has its OWN step-up: the identity service's `requirePassword` takes the password in the request body on 8 endpoints (passkey add / rename / delete, MFA, phone). That is a different mechanism from the API's `auth_time` 403, so the shared dialog does not reach it, and a passkey-only person is still asked for a password there. Conservative option: one server function accepting the password OR a `hwk` session younger than ~5 min (the step-up above creates exactly that), then the panel runs the shared passkey step-up first. Not built here: it changes how every credential-management endpoint authorises.
