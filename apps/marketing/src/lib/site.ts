import { BRAND, BRAND_STORE_APP_URL, BRAND_MARKETING_URL } from '@ebda/shared/brand';

export type Locale = 'ar' | 'en';
export const LOCALES: readonly Locale[] = ['ar', 'en'] as const;

export const SITE_URL = BRAND_MARKETING_URL;
export const LOGIN_URL = `${BRAND_STORE_APP_URL}/login`;
export const SIGNUP_URL = `${BRAND_STORE_APP_URL}/signup`;
/**
 * The live demo stores, one per template (host labels mirror `apps/web/src/lib/demo-hosts.ts`), and
 * the look ids each shows, in the order of the A/B/C looks in `content.ts`. `?look=` previews a look.
 * Keep in step with `scripts/looks/live-shots.mjs`, which captures these.
 */
export const DEMO_STORES = {
  qamar: { host: 'storedemo', looks: ['atelier', 'lookbook', 'vitrine'] },
  souq: { host: 'storedemo-souq', looks: ['catalogue', 'night', 'showroom'] },
  jasmine: { host: 'storedemo-jasmine', looks: ['apothecary', 'bloom', 'clinic'] },
  lamma: { host: 'storedemo-lamma', looks: ['table', 'notebook', 'market'] },
  dahab: { host: 'storedemo-dahab', looks: ['worn', 'workshop', 'giftbox'] },
} as const;
export type DemoTemplate = keyof typeof DEMO_STORES;
export const isDemoTemplate = (id: string): id is DemoTemplate => id in DEMO_STORES;
/**
 * A demo store's address in the reader's language: shops live in the store zone (BRAND.hosts.storeZone, the ONE setting).
 * The bare host answers with a redirect to Arabic, so the language is always in the path.
 */
export const demoStoreUrl = (template: DemoTemplate, locale: Locale) =>
  `https://${DEMO_STORES[template].host}.${BRAND.hosts.storeZone}/${locale}`;
export const demoLookUrl = (template: DemoTemplate, look: string, locale: Locale) =>
  `${demoStoreUrl(template, locale)}?look=${template}.${look}`;
export const SECURITY_EMAIL = `security@${BRAND.domains.marketing}`;

/** Home path per locale. Arabic is the default and lives at the root. */
export const HOME: Record<Locale, string> = { ar: '/', en: '/en' };

export const LEGAL_SLUGS = [
  'legal',
  'privacy',
  'terms',
  'merchant-agreement',
  'acceptable-use',
] as const;
export type LegalSlug = (typeof LEGAL_SLUGS)[number];
/**
 * Legal pages that are not Ebda Store acceptance documents (they have no row in LEGAL_POLICIES): the data
 * deletion page and the three Ebda Chat documents. They are legal pages for every other purpose (sitemap
 * date, layout, tests); their own version and date live in legal-extra-*.ts.
 */
export const LEGAL_EXTRA_SLUGS = [
  'legal/data-deletion',
  'legal/whatsapp-terms',
  'legal/whatsapp-privacy',
  'legal/whatsapp-dpa',
  'refund',
  'cookies',
] as const;
export type LegalExtraSlug = (typeof LEGAL_EXTRA_SLUGS)[number];
export const COMPARE_SLUGS = [
  'zid',
  'shopify',
  'wuilt',
  'youcan',
  'easyorders',
  'expandcart',
] as const;
export type CompareSlug = (typeof COMPARE_SLUGS)[number];
/** The per-vertical ad landing pages (/for/<slug>/): see lib/verticals.ts. */
export const FOR_SLUGS = ['fashion', 'electronics', 'beauty', 'food', 'jewellery'] as const;
export type ForSlug = (typeof FOR_SLUGS)[number];
export type ForPage = `for/${ForSlug}`;
export const FOR_PAGES: readonly ForPage[] = FOR_SLUGS.map(s => `for/${s}` as const);
export type ComparePage = `compare/${CompareSlug}`;
export type PageSlug =
  | ''
  | 'contact'
  | 'credits'
  | 'support'
  | 'features'
  | 'whatsapp'
  | 'compare'
  | ComparePage
  | ForPage
  | LegalSlug
  | LegalExtraSlug;

/** The comparison pages (/compare/{zid,shopify,wuilt,youcan,easyorders,expandcart}), as page slugs. */
export const COMPARE_PAGES: readonly ComparePage[] = COMPARE_SLUGS.map(
  s => `compare/${s}` as const
);

/** Every public marketing page (same set in both locales). The sitemap is generated from this. */
export const SITE_PAGES = [
  '',
  'features',
  'whatsapp',
  'compare',
  ...COMPARE_PAGES,
  ...FOR_PAGES,
  'contact',
  'credits',
  'support',
  ...LEGAL_SLUGS,
  ...LEGAL_EXTRA_SLUGS,
] as const satisfies readonly PageSlug[];

/** Page path (no trailing slash except root) for a locale, e.g. pagePath('en','privacy') -> /en/privacy */
export function pagePath(locale: Locale, page: PageSlug): string {
  const base = locale === 'ar' ? '' : '/en';
  const p = page ? `${base}/${page}` : base;
  return p === '' ? '/' : p;
}

export const absoluteUrl = (p: string) =>
  `${SITE_URL}${p === '/' ? '/' : p + '/'}`.replace(/\/\/$/, '/');

/** Section ids of the home (the Ebda Store page, Ruling HOME-IS-STORE-1), in page order (approved audit S3, 2026-11-30): hero + fact strip are rendered by
 *  Home itself, then how it works (the boxless v2.2 system journey, DESIGN-V22-1), everything to sell (features + capabilities), the AI band,
 *  pricing, FAQ, close. HOME-SHORTER-1221 (Ahmad): the Dahab-store story (STORE-IPHONE-1) and the template + look picker moved to /features
 *  with the 3D product page (book audit 2026-12-08, row 13); the home was 10,743 px tall at 390. */
export const SECTION_ORDER = [
  'journey',
  'features',
  'ainative',
  'pricing',
  'faq',
  'start',
] as const;
export type SectionId = (typeof SECTION_ORDER)[number];

/** The page kinds of the header: a studio page (no product bar), an Ebda Store page or an Ebda Chat page. */
export type PageKind = 'studio' | 'store' | 'chat';
/**
 * Which product a page belongs to (Ruling NAV-PRODUCT-OF-PAGE-1; it replaced MKT-WA-CHROME-1's "everything that is not
 * Chat is Store"). The Store family is an explicit list (the home, which is the Store page, /features, /compare/*, /for/*), Chat is its
 * page and its three documents, and the default is `studio`: a new page is never silently Store.
 */
export const productOfPage = (page: string): PageKind =>
  page === 'whatsapp' || page.startsWith('legal/whatsapp-')
    ? 'chat'
    : page === '' ||
        page === 'features' ||
        page === 'compare' ||
        page.startsWith('compare/') ||
        page.startsWith('for/')
      ? 'store'
      : 'studio';

/**
 * Customer-stories placeholder. Null until a merchant has a live, reachable
 * store (the first named merchant's domain did not resolve, 2026-10-08).
 */
export const FIRST_MERCHANT: { name: string; domain: string } | null = null;
