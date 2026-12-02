# Shopper sign-in bounces back to sign-in (SHOPPER-SIGNOUT-1, P1)

- **What must work:** a shopper who signs in with a password on the storefront (custom domain or `<slug>.ebda.app`) lands on the page they asked for (`?redirect=/account`) signed in, without a reload.
- **Flows exercised:** password sign-in from the account guard's redirect; refused sign-in (EMAIL_NOT_VERIFIED, wrong password); passkey sign-in (unchanged).
- **Must NOT change:** the API, cookies, the first-party relay (#992), the mount-check rules (hint, probe, transient answers), the refusal wording.
- **Done:** a test that mounts the real AuthProvider and LoginClient fails on main and passes here; the prelaunch prod guard signs in from `?redirect=/account` and no longer hides the bug with a `page.goto('/account')`.

## Root cause

`LoginClient` called `api.login` directly. The cookies were set, but the AuthProvider (the only auth checker) never heard:
its single mount check had already run on `/auth/login` (`auth` is a session-intent segment) and answered guest, and it
never re-runs (`checked` ref). The client navigation to `/account` reached `app/account/layout.tsx` with
`isAuthenticated === false`, which `router.replace`s back to `/auth/login?redirect=/account`. Reproduced on the live
storefront (ameliaaurum.com) with the login answer stubbed inside the page: login 200 then /account then back on
sign-in, with no `/auth/me` in between.

## Fix

`AuthContext.login` is the one password path: it sets the user (customer role only, as the mount check does), marks the
session checked, and returns the API refusal (`refusal`) so the page keeps its exact wording. `LoginClient` uses it.
