/** Every "you are not signed in" answer the shop's requests can get (PREMIUM-8). */
export const GUEST_CODES = new Set([
  'UNAUTHORIZED',
  'UNAUTHENTICATED',
  'AUTH_REQUIRED',
  'TOKEN_EXPIRED',
  'TOKEN_INVALID',
  'TOKEN_REVOKED',
  'INVALID_TOKEN',
  'NO_REFRESH_TOKEN',
]);
