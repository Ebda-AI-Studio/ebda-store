import { BRAND, brandUrl } from '@ebda/shared/brand';

export type Locale = 'ar' | 'en';
export const LOCALES: readonly Locale[] = ['ar', 'en'] as const;

/** The company origin, from the ONE domain setting (BRAND.domains.company). */
export const SITE_URL = brandUrl(BRAND.domains.company);
/** Product + legal origins on ebda.app (the products zone). */
export const PRODUCTS_URL = brandUrl(BRAND.domains.marketing);
export const STORE_SIGNUP_URL = `${brandUrl(BRAND.domains.storeApp)}/signup`;
export const CHAT_URL = brandUrl(BRAND.domains.whatsappApp);
export const API_URL = brandUrl(BRAND.domains.api);
export const CONTACT_ENDPOINT = `${API_URL}/api/v1/public/contact/enquiry`;

/** Page ids and their path (Arabic at the root, English under /en). */
export const PAGES = [
  'home',
  'services',
  'design',
  'events',
  'marketing',
  'about',
  'contact',
] as const;
export type PageId = (typeof PAGES)[number];
const PATHS: Record<PageId, string> = {
  home: '',
  services: 'services/',
  design: 'services/design/',
  events: 'services/events/',
  marketing: 'services/marketing/',
  about: 'about/',
  contact: 'contact/',
};
export const pagePath = (locale: Locale, id: PageId) =>
  (locale === 'ar' ? '/' : '/en/') + PATHS[id];
export const absoluteUrl = (path: string) => `${SITE_URL}${path}`;

/** Legal pages live on ebda.app (one set of documents). */
export const legalUrl = (locale: Locale, slug: 'legal' | 'privacy' | 'terms') =>
  `${PRODUCTS_URL}${locale === 'en' ? '/en' : ''}/${slug}/`;
export const storePageUrl = (locale: Locale) =>
  `${PRODUCTS_URL}${locale === 'en' ? '/en' : ''}/store/`;
export const chatPageUrl = (locale: Locale) =>
  `${PRODUCTS_URL}${locale === 'en' ? '/en' : ''}/whatsapp/`;
