# Step-up on impersonation and super-admin refunds: close the proof gap (A1, AUTH-PASSKEY-1)

## Finding

Every code change the #1221 review asked for already landed in store#1222 (merged 92684f103): `requireRecentLogin` after
`requireRole('super_admin')` on POST /admin/impersonate, POST /admin/billing/events/:id/refund and .../manual-refund; a future
`auth_time` beyond a 60 s skew is refused by `isLoginRecent`; the count test counts every use of the guard (one-line chains
included) and a second block asserts the guard is never the first handler and a wrong-role caller is refused before it. #1256 made
PUT /admin/users/:id a handler-level step-up (`adminUserEditNeedsStepUp`), and the count test already describes that.

What is NOT proven: nothing runs the three routes on the built Worker (workerd) with a stale vs fresh session. The unit test only
runs the guard in isolation, so a mounting mistake (guard in the chain but a different middleware answering first) would pass.

## What must work

- On the built Worker, a super admin session whose `auth_time` is older than 30 min gets 403 `STEP_UP_REQUIRED` from impersonate,
  refund and manual-refund, (the guard runs before any handler code); a future `auth_time` is refused the same way.
- A fresh session gets past the guard (impersonate and the refund routes answer 404 for an unknown target; the point is "not 403").
- An impersonated (support act-as-merchant) session cannot reach the three routes: 403 from the role gate (the token carries the
  merchant role, and a super_admin target cannot be impersonated).

## Flows exercised

workers-test `apps/api/workers-test/admin-step-up-impersonate-refunds.test.ts` (workerd + D1, rule M11).

## Must NOT change

No production code. No route, guard, or order changes. Test + plan doc only.

## Done = evidence

- New workers-test green via `npm run test:api-workers`.
- Revert proof: removing `requireRecentLogin` from each of the three routes makes the stale-session case fail.
