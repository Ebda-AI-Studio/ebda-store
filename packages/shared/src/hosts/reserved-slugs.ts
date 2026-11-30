/**
 * Reserved store slugs. The base list is the vendored ebda-foundation (`slugs`, foundation.lock.json, hash-locked, never edited here);
 * this module adds the labels Ebda AI Studio needs on `*.ebda.app` that are not in the foundation yet, plus a prefix rule.
 * Signup, store create/update (API), the host parser and the resolver all import THIS module; never copy the list.
 * Foundation follow-up: move STORE_EXTRA_RESERVED_SLUGS / RESERVED_SLUG_PREFIXES into `slugs.ts` upstream, then delete them here.
 */
import {
  RESERVED_SLUGS as FOUNDATION_RESERVED_SLUGS,
  isDemoShowroomSlug,
  isReservedSlug as isFoundationReservedSlug,
} from '../foundation/slugs';

/** Labels reserved on top of the foundation list: hosts Ebda AI Studio runs itself. */
export const STORE_EXTRA_RESERVED_SLUGS = [
  'events',
  'marketing',
  'design',
  'os',
  'studio',
  'checkin',
  'manage',
  // labels held back from store slugs; they answer the neutral reserved page, never a "coming soon" page
  'invite',
  'ads',
  'quote',
  'quote-studio',
  // Ebda Chat's other name: 301 to wa.ebda.app (Ruling WHATSAPP-HOST-REDIRECT-1)
  'chat',
] as const;

/**
 * Labels reserved on the store zone (`<label>.myebda.com`) and for NEW slugs everywhere (Ruling MYEBDA-LAYOUT-1): service words,
 * mail/DNS words and the first-level labels the other customer-page products use (`invite.`, `go.`, `link.`). They are kept in
 * their OWN array, not merged into STORE_EXTRA_RESERVED_SLUGS, only because a store that already holds one of them (`shop`,
 * `demo`, `test`, ...) must keep resolving on its legacy `<slug>.ebda.app` host (Ruling DOMAINS-1130-B: legacy behaviour is
 * unchanged); the resolver on the legacy host therefore asks `isLegacyReservedSlug`, signup/create/rename and the store zone
 * ask `isReservedSlug` (both lists). Together with the foundation list and STORE_EXTRA_RESERVED_SLUGS this is THE reserved list.
 * `scripts/check-reserved-store-slugs.cjs` lists existing stores that collide.
 */
const STORE_ZONE_RESERVED_LABELS = [
  'email',
  'smtp',
  'mx',
  'ns',
  'ns1',
  'ns2',
  'img',
  'shop',
  'my',
  'ebda',
  'go',
  'link',
  'pay',
  'checkout',
  'security',
  'abuse',
  'postmaster',
  'hostmaster',
  'webmaster',
  'root',
  'test',
  'staging',
  'dev',
  'preview',
  'demo',
  // look-alike / auth / payment words (generic ones only: payment BRAND names stay in the protected list, so a verified brand owner can still be granted theirs by a super_admin): anyone picks a label on this zone, so a label that reads as sign-in or checkout must not be claimable
  'login',
  'signin',
  'signup',
  'signon',
  'logout',
  'auth',
  'sso',
  'oauth',
  'secure',
  'verify',
  'account',
  'acc0unts',
  'password',
  'wallet',
  'payment',
  'payments',
  'bank',
  'official',
  'verified',
] as const;

/** Any slug starting with one of these is reserved (per-deployment preview hosts). */
export const RESERVED_SLUG_PREFIXES = ['preview-'] as const;

export const RESERVED_SLUGS = [
  ...FOUNDATION_RESERVED_SLUGS,
  ...STORE_EXTRA_RESERVED_SLUGS,
  ...STORE_ZONE_RESERVED_LABELS,
] as const;

export type ReservedSlug = (typeof RESERVED_SLUGS)[number];

/**
 * The reserved list as it was before the store zone: foundation + STORE_EXTRA + prefix. What the LEGACY host (`<slug>.ebda.app`)
 * and slug-keyed lookups use, so an existing store with a newly reserved slug keeps serving there.
 */
export function isLegacyReservedSlug(slug: string | null | undefined): boolean {
  if (typeof slug !== 'string') return false;
  if (isFoundationReservedSlug(slug)) return true;
  const s = slug.trim().toLowerCase();
  return (
    (STORE_EXTRA_RESERVED_SLUGS as readonly string[]).includes(s) ||
    RESERVED_SLUG_PREFIXES.some(p => s.startsWith(p))
  );
}

/**
 * True when `slug` (case-insensitive, trimmed) is reserved (exact label or reserved prefix) and can never be a store: the FULL list.
 * Used at signup / create / rename and by the store zone's host resolution.
 */
export function isReservedSlug(slug: string | null | undefined): boolean {
  if (typeof slug !== 'string') return false;
  if (isLegacyReservedSlug(slug)) return true;
  return (STORE_ZONE_RESERVED_LABELS as readonly string[]).includes(slug.trim().toLowerCase());
}

export { isDemoShowroomSlug };
