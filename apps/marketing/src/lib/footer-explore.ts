import { FOR_SLUGS, absoluteUrl, type ForSlug, type Locale } from './site';

/**
 * The one extra footer column of the MARKETING site only: «متجر لـ» (the five business-type pages). help, docs and status keep the shared
 * four-column footer. There is no comparison column and no competitor name in any footer (Ruling COMPARE-OFF-MAIN-1, Ahmad 2026-12-07;
 * it replaces the Compare column of DESIGN-LEAD-2). The slugs are the site's own FOR_SLUGS, so a column cannot link a page that does not exist.
 */
const FOR: Record<ForSlug, { ar: string; en: string }> = {
  fashion: { ar: 'أزياء', en: 'Fashion' },
  electronics: { ar: 'إلكترونيات', en: 'Electronics' },
  beauty: { ar: 'عناية وجمال', en: 'Beauty' },
  food: { ar: 'أكل', en: 'Food' },
  jewellery: { ar: 'مجوهرات', en: 'Jewellery' },
};

export function footerExploreColumns(locale: Locale) {
  const pre = locale === 'ar' ? '' : '/en';
  return [
    {
      id: 'for',
      title: locale === 'ar' ? 'متجر لـ' : 'A store for',
      links: FOR_SLUGS.map(s => ({
        id: s,
        label: FOR[s][locale],
        path: `${pre}/for/${s}/`,
        href: absoluteUrl(`${pre}/for/${s}/`),
      })),
    },
  ];
}
