/**
 * Claims of a bearer token, read ONLY to compare accounts or notice an impersonation session. Nothing is trusted from this:
 * the API verifies the signature on every request.
 */
export function tokenClaims(token: string | null | undefined): Record<string, unknown> | null {
  try {
    const part = token?.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '='));
    const claims = JSON.parse(json) as unknown;
    return claims && typeof claims === 'object' ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The `sub` claim of an identity token. */
export function tokenSubject(token: string | null | undefined): string | null {
  const sub = tokenClaims(token)?.sub;
  return typeof sub === 'string' ? sub : null;
}

/** True when the Bearer this browser sends is a support "view as" token (it carries `impersonatedBy`). */
export function isImpersonationSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return !!tokenClaims(localStorage.getItem('accessToken'))?.impersonatedBy;
  } catch {
    return false;
  }
}
