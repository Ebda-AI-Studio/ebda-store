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

/**
 * PUT /admin/users/:id: which edits are credential-class (need a recent sign-in) and which are not. ALLOW-LIST of the free
 * fields, so a field added later is guarded until someone decides otherwise. A field counts only when it would CHANGE the stored
 * value: the edit form re-sends the loaded e-mail, and an equal role/status is "no change" (never written, audited or revoked).
 * Free: first name, last name ONLY. `storeId` is NOT free: it picks which tenant a customer is read from / written in, so naming a
 * store is a tenant-scope change like role or status. Everything else
 * (role, status, e-mail, phone, password, anything unknown) is sensitive. `existing` null (a customer that lives in its store's DO)
 * has nothing to compare against, so any present field except the free ones is sensitive.
 */
const USER_EDIT_FREE_FIELDS: ReadonlySet<string> = new Set(['firstName', 'lastName']);

export function adminUserEditNeedsStepUp(
  data: Record<string, unknown>,
  existing: { email?: string; role?: string; status?: string } | null
): boolean {
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || USER_EDIT_FREE_FIELDS.has(key)) continue;
    if (key === 'role' && existing && value === existing.role) continue;
    if (key === 'status' && existing && value === existing.status) continue;
    if (
      key === 'email' &&
      existing?.email &&
      typeof value === 'string' &&
      value.toLowerCase() === existing.email.toLowerCase()
    )
      continue;
    return true;
  }
  return false;
}

/**
 * PUT /auth/me: the profile phone is a protected identifier (WhatsApp and account messages go there, and clearing it revokes the
 * consent tied to it), so SETTING, CHANGING or CLEARING it needs a recent sign-in. `requested` undefined (field absent) or equal
 * to the stored number is "no change" (the form echoes the loaded phone with every name edit). `''` clears: a change only when a
 * number is stored. Compared on the digits-and-plus form (`+20 100 ...` equals `+20100...`); an unreadable stored value that
 * differs as text counts as a change (fail closed).
 */
export function profilePhoneNeedsStepUp(
  requested: string | undefined,
  stored: string | null | undefined
): boolean {
  if (requested === undefined) return false;
  const norm = (v: string | null | undefined) => (v ?? '').replace(/[\s\-().]/g, '');
  return norm(requested) !== norm(stored);
}
