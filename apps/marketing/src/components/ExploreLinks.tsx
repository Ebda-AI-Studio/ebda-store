import { pagePath, type Locale, type PageSlug } from '../lib/site';

/**
 * Plain crawlable links from the Ebda Store landing to the pages that otherwise hang off nothing but the sitemap: the five
 * business-type pages (/for/*) and the six comparisons (/compare/*). Search Console (2026-11-09) listed 54 sitemap pages as
 * "Discovered, currently not indexed"; these 22 had one inbound link or none from the home or the nav. The shared footer carries no
 * competitor links (Ahmad 2026-10-23); the marketing footer's own Compare column is scoped to this site (DESIGN-LEAD-2).
 */
const COPY: Record<
  Locale,
  {
    forTitle: string;
    cmpTitle: string;
    aria: string;
    vertical: Record<string, string>;
    compare: Record<string, string>;
  }
> = {
  ar: {
    aria: 'صفحات مفيدة',
    forTitle: 'لنوع نشاطك',
    cmpTitle: 'بتقارن؟',
    vertical: {
      fashion: 'أزياء وبوتيكات',
      electronics: 'إلكترونيات',
      beauty: 'عناية وجمال',
      food: 'أكل ومطبخ منزلي',
      jewellery: 'مجوهرات وهدايا',
    },
    compare: {
      zid: 'مقابل زد',
      shopify: 'مقابل شوبيفاي',
      wuilt: 'مقابل ويلت',
      youcan: 'مقابل يوكان',
      easyorders: 'مقابل إيزي أوردرز',
      expandcart: 'مقابل إكسباند كارت',
    },
  },
  en: {
    aria: 'Useful pages',
    forTitle: 'For your kind of business',
    cmpTitle: 'Comparing options?',
    vertical: {
      fashion: 'Fashion and boutiques',
      electronics: 'Electronics',
      beauty: 'Beauty and skincare',
      food: 'Food and home kitchens',
      jewellery: 'Jewellery and gifts',
    },
    compare: {
      zid: 'vs Zid',
      shopify: 'vs Shopify',
      wuilt: 'vs Wuilt',
      youcan: 'vs YouCan',
      easyorders: 'vs EasyOrders',
      expandcart: 'vs ExpandCart',
    },
  },
};

export function ExploreLinks({ locale }: { locale: Locale }) {
  const c = COPY[locale];
  const href = (p: string) => `${pagePath(locale, p as PageSlug)}/`;
  return (
    <nav className="explore" aria-label={c.aria}>
      <div className="explore-row">
        <h3>{c.forTitle}</h3>
        <ul>
          {Object.entries(c.vertical).map(([slug, label]) => (
            <li key={slug}>
              <a href={href(`for/${slug}`)}>{label}</a>
            </li>
          ))}
        </ul>
      </div>
      <div className="explore-row">
        <h3>{c.cmpTitle}</h3>
        <ul>
          {Object.entries(c.compare).map(([slug, label]) => (
            <li key={slug}>
              <a href={href(`compare/${slug}`)}>{label}</a>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
