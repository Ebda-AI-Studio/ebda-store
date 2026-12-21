import type { Locale } from './config';

/**
 * The one text of the admin PWA manifest that is localised (`pwa.appManifest.description`). A copy of that catalogue entry, kept
 * here so the manifest route does not import the whole message catalogue (a second ~250 KB gzip copy in the Worker bundle).
 * src/i18n/__tests__/pwa-manifest-parity.test.ts fails when it differs from ar.json / en.json.
 */
export const PWA_APP_MANIFEST_DESCRIPTION: Record<Locale, string> = {
  ar: 'لوحة تاجر ابدأ ستور',
  en: 'Ebda Store merchant dashboard',
};
