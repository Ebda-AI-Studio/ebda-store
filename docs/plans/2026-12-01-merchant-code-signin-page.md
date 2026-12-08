# Merchant sign-in page: e-mailed code (AUTH-PASSKEY-1 / decision 46, UI half of #1292)

- **What must work:** on store.ebda.app/login a merchant owner can ask for a 6-digit code to the typed address, enter it, and land signed in; an authenticator holder continues to the existing MFA step; resend and back work.
- **Flows exercised:** link below the password / passkey options -> code step (any address: the request is blind) -> verify -> session, or MFA challenge -> existing MFA step.
- **Must NOT change:** password sign-in, passkey sign-in, the MFA step, the remember-email behaviour, any token or cookie handling (verify reuses `finishSignIn`).
- **Done:** `apps/admin/src/app/login/page.email-code.test.tsx` (4 tests), RED when the MFA hand-off or the empty-email guard is removed; rendered locally (Arabic) next to the existing steps.

Design: no new visual direction. The code step is the MFA step's layout (AuthShell, Field, TextInput, Button, the same status/alert boxes); the entry point is a quiet text button like "Forgot password?", 44 px tall. Stacked on #1292 (backend).
