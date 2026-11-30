/**
 * TEN-4 step-up rule, ONE definition shared by the HTTP guard (`requireRecentLogin`, middleware/require-mfa.ts) and the Smart Layer
 * assistant tools (smart-layer/step-up.ts). No imports on purpose: both the Express middleware and the tool kit can load it without
 * pulling the identity client, the database or the auth chain.
 */

/** How recent the interactive login behind a session must be for a credential-class / money-out change. */
export const STEP_UP_MAX_AGE_SECONDS = 30 * 60;

/** Clock skew tolerated between the identity service and this API; an `auth_time` further in the future is refused. */
// pq-allow(unused-export): test seam, imported by tests/unit/step-up-guarded-routes.test.ts
export const STEP_UP_MAX_FUTURE_SKEW_SECONDS = 60;

/**
 * True only when `authTime` (epoch seconds of the interactive login) is present, within the window and not in the future beyond
 * the skew allowance. Missing / 0 / NaN / stale / future = false (fail closed): a forged or mis-stamped future `auth_time` would
 * otherwise read as "just signed in" forever.
 */
export function isLoginRecent(authTime: number | null | undefined, nowMs = Date.now()): boolean {
  if (!authTime || !Number.isFinite(authTime)) return false;
  const age = nowMs / 1000 - authTime;
  return age <= STEP_UP_MAX_AGE_SECONDS && age >= -STEP_UP_MAX_FUTURE_SKEW_SECONDS;
}
