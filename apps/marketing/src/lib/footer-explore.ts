import {
  COMPARE_SLUGS,
  FOR_SLUGS,
  absoluteUrl,
  type CompareSlug,
  type ForSlug,
  type Locale,
} from './site';

/**
 * The two extra footer columns of the MARKETING site only (Ruling DESIGN-LEAD-2, scoped 2026-11-30): «قارن» (the six comparison pages) and
 * «متجر لـ» (the five business-type pages). help, docs and status keep the shared four-column footer: competitor names are not global chrome.
 * The slugs are the site's own COMPARE_SLUGS / FOR_SLUGS, so a column cannot link a page that does not exist.
 */
const COMPARE: Record<CompareSlug, { ar: string; en: string }> = {
  zid: { ar: 'زد', en: 'Zid' },
  shopify: { ar: 'شوبيفاي', en: 'Shopify' },
  wuilt: { ar: 'ويلت', en: 'Wuilt' },
  youcan: { ar: 'يوكان', en: 'YouCan' },
  easyorders: { ar: 'إيزي أوردرز', en: 'EasyOrders' },
  expandcart: { ar: 'إكسباند كارت', en: 'ExpandCart' },
};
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
      id: 'compare',
      title: locale === 'ar' ? 'قارن' : 'Compare',
      links: COMPARE_SLUGS.map(s => ({
        id: s,
        label: COMPARE[s][locale],
        path: `${pre}/compare/${s}/`,
        href: absoluteUrl(`${pre}/compare/${s}/`),
      })),
    },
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
