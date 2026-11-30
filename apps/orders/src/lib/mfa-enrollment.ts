/**
 * AUTH-PASSKEY-1: the API answers a staff member with no second factor 403 MFA_ENROLLMENT_REQUIRED. Enrolment lives in the
 * admin app (/account/security); the PWA shows a message and a link, never an automatic redirect (no loop, the page stays usable).
 */
export const MFA_ENROLLMENT_REQUIRED = 'MFA_ENROLLMENT_REQUIRED';

export const isMfaEnrollmentRequired = (e: { code?: string } | null | undefined): boolean =>
  e?.code === MFA_ENROLLMENT_REQUIRED;

export const adminSecurityUrl = (): string =>
  `${(process.env.NEXT_PUBLIC_ADMIN_URL || 'https://store.ebda.app').replace(/\/$/, '')}/account/security`;
