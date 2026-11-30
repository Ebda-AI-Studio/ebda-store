/**
 * TEN-4 step-up rule, ONE definition shared by the HTTP guard (`requireRecentLogin`, middleware/require-mfa.ts) and the Smart Layer
 * assistant tools (smart-layer/step-up.ts). No imports on purpose: both the Express middleware and the tool kit can load it without
 * pulling the identity client, the database or the auth chain.
 */

/** How recent the interactive login behind a session must be for a credential-class / money-out change. */
export const STEP_UP_MAX_AGE_SECONDS = 30 * 60;

/** True only when `authTime` (epoch seconds of the interactive login) is present and within the window. Missing / 0 / stale = false (fail closed). */
export function isLoginRecent(authTime: number | null | undefined, nowMs = Date.now()): boolean {
  const age = authTime ? nowMs / 1000 - authTime : Infinity;
  return !(age > STEP_UP_MAX_AGE_SECONDS);
}
