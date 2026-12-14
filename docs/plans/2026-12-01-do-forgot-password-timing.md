# DO customer-auth forgot-password timing (2026-12-01)

AUTH path: Opus review + stamp. Follows #1260 (which moved only the route's audit insert after the answer).

## Four lines

- Must work: `POST /auth/forgot-password` on a StoreDO store answers a found and an unknown address with the identical body and no awaited difference in work; a found account still gets one link, one mail and one audit row.
- Flows exercised: `CustomerAuthFlows.requestReset` on a real StoreDO (workerd, SQLite) with the DO op held behind a gate; found, unknown and failing DO.
- Must NOT change: the response body and status; the limiters (they run before); the per-account link cap in the DO; the Postgres path; the audit row written only for a found account.
- Done: `apps/api/workers-do/forgot-password-timing.test.ts` green, red when the fix is reverted (PR "Mutation check").

## Problem

`CustomerAuthFlows.requestReset` awaited the DO op before returning: a found address cost a token INSERT + trim inside the DO, an unknown one a lookup only, so response time revealed whether an account exists. (The mail was already `cfWaitUntil`.)

## Change

`requestReset` now runs the DO op, the mail and an optional `onIssued` hook inside one `cfWaitUntil` task and returns `null` at once. `AuthService.requestPasswordReset(email, scope, onIssued)` passes the hook through; the route supplies its audit write as the hook (found accounts only) and still audits the return value for the Postgres path, which is unchanged. Failures anywhere in the task are logged, never surfaced.

## Not in this PR

The Postgres path (lookup + token issue awaited) has the same shape; production DO stores are the exposed path. Noted for the register.
