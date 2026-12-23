/**
 * The ONE definition of "what the storefront shows as the main menu, and as the footer links of a store that saved no footer
 * columns". The storefront (`ShopChrome` and the two footers) and the visual editor's footer seed both call it, so the editor can
 * never start from links the shopper does not see (FLOW-OPT-1 part 9: a second round of patching the same flaw became one shared
 * function). Pure: no React, no URL prefix of its own (the storefront passes its `storeUrl`).
 */
import { MAX_FOOTER_LINKS_PER_COLUMN } from './builder/chrome-draft';
import { normalizeLegacyTemplate } from './templates/legacy-skin-map';
import { sanitizeUrl } from './utils/safe-url';

// pq-allow(unused-export): the shape of the exported functions below (declaration emit needs it exported)
export interface StorefrontNavItem {
  label: string;
  labelAr?: string;
  href: string;
}

/** The footer layout family: Dahab has its own footer, Qamar / Souq / Jasmine / Lamma share the base footer. */
// pq-allow(unused-export): the shape of the exported functions below (declaration emit needs it exported)
export type FooterFamily = 'dahab' | 'base';

const footerFamilyOf = (template: string | null | undefined): FooterFamily =>
  normalizeLegacyTemplate(template) === 'dahab' ? 'dahab' : 'base';

/** How many menu links a footer shows when the store saved no footer columns: Dahab one column of 6, the base footer a row of ALL. */
export function footerFallbackLinks<T>(family: FooterFamily, navigation: readonly T[]): T[] {
  return family === 'dahab' ? navigation.slice(0, 6) : [...navigation];
}

/** Whether the `bundles` feature is on, read off the store payload's `enabledFeatures` (never a request). */
export function bundlesNavVisible(enabledFeatures: string[] | null | undefined): boolean {
  return enabledFeatures?.includes('bundles') === true;
}

/** Auto-appends a "Bundles" entry when the feature is on and nothing already links to `/bundles` (a hand-placed link is respected). */
export function withBundlesNavEntry(
  navigation: StorefrontNavItem[],
  bundlesNavVisible: boolean,
  bundlesHref: string
): StorefrontNavItem[] {
  const isBundlesHref = (href: string) => href === bundlesHref || href.endsWith('/bundles');
  const hasExplicitBundles = navigation.some(n => isBundlesHref(n.href));
  if (!bundlesNavVisible || hasExplicitBundles) return navigation;
  return [...navigation, { label: 'Bundles', labelAr: 'الباقات', href: bundlesHref }];
}

/** The main menu without the store's own `/about` while that page is hidden (the API lists it in `disabledCmsSlugs`). */
export function withoutHiddenAbout<T extends StorefrontNavItem>(
  navigation: T[],
  aboutHref: string,
  disabledCmsSlugs: string[] | null | undefined
): T[] {
  if (!disabledCmsSlugs?.includes('about')) return navigation;
  // No regex on the link (a polynomial pattern on uncontrolled input): cut at ? or #, then drop trailing slashes by hand.
  const bare = (href: string) => {
    let end = href.search(/[?#]/);
    if (end < 0) end = href.length;
    while (end > 0 && href[end - 1] === '/') end -= 1;
    return href.slice(0, end);
  };
  return navigation.filter(n => bare(n.href) !== bare(aboutHref));
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

// pq-allow(unused-export): the shape of the exported functions below (declaration emit needs it exported)
export interface StorefrontNavInput {
  /** `store.settings.navMenu` (or the draft's). */
  navMenu?: unknown;
  /** `store.settings.footerLinks`: only read to see whether a Locations link is already placed. */
  footerLinks?: unknown;
  /** `store.settings.utilityBar`: a Locations link counts as placed only when the bar draws it (`drawnUtilityLinks`). */
  utilityBar?: unknown;
  locationsEnabled?: boolean | null;
  enabledFeatures?: string[] | null;
  disabledCmsSlugs?: string[] | null;
  /** The storefront's `storeUrl` (a path -> the store's URL). Default: the path itself (the editor stores relative paths). */
  path?: (p: string) => string;
  /** The storefront's `sanitizeUrl`. Default: a safe link is kept, anything else becomes '#'. */
  sanitize?: (href: string, fallback: string) => string;
}

const DEFAULT_MENU: ReadonlyArray<Omit<StorefrontNavItem, 'href'> & { path: string }> = [
  { label: 'Products', labelAr: 'المنتجات', path: '/products' },
  { label: 'Categories', labelAr: 'الفئات', path: '/categories' },
  { label: 'About', labelAr: 'من نحن', path: '/about' },
  { label: 'Contact', labelAr: 'تواصل معنا', path: '/contact' },
];

export interface DrawnUtilityLink {
  label: string;
  labelAr?: string;
  href: string;
}

/**
 * The links the top utility bar actually draws, from `store.settings.utilityBar` (hrefs as saved): the bar is on, the link
 * is on, and it has a name in either language and a safe path. Empty = the shop draws no bar.
 */
export function drawnUtilityLinks(utilityBar: unknown): DrawnUtilityLink[] {
  const bar = obj(utilityBar);
  if (bar.enabled === false || !Array.isArray(bar.links)) return [];
  return bar.links.flatMap(item => {
    const { label, labelAr, href, enabled } = obj(item);
    const en = typeof label === 'string' ? label : '';
    const ar = typeof labelAr === 'string' ? labelAr : undefined;
    if (enabled === false || (!en.trim() && !ar?.trim())) return [];
    if (typeof href !== 'string' || !href.trim() || sanitizeUrl(href.trim(), '#') === '#')
      return [];
    return [
      {
        label: en,
        labelAr: ar,
        href: href.trim(),
      },
    ];
  });
}

/** The main menu exactly as the storefront renders it: the store's menu or the default four, Locations and Bundles auto-added, a hidden About dropped. */
export function resolveStorefrontNavigation(input: StorefrontNavInput): StorefrontNavItem[] {
  const path = input.path ?? ((p: string) => p);
  const sanitize = input.sanitize ?? ((h: string, fb: string) => sanitizeUrl(h, fb));
  const customNav = input.navMenu;
  const navigation: StorefrontNavItem[] = Array.isArray(customNav)
    ? customNav
        .filter(
          (item): item is { label: string; labelAr?: string; href: string } =>
            !!item &&
            typeof item === 'object' &&
            typeof (item as { label?: unknown }).label === 'string' &&
            typeof (item as { href?: unknown }).href === 'string'
        )
        .map(item => ({
          label: item.label,
          labelAr: item.labelAr,
          href: sanitize(item.href.startsWith('http') ? item.href : path(item.href), '#'),
        }))
    : DEFAULT_MENU.map(d => ({ label: d.label, labelAr: d.labelAr, href: path(d.path) }));

  const isLocationsHref = (href: string) =>
    href === path('/locations') || href.endsWith('/locations');
  const placedInFooter = ['shop', 'company', 'support'].some(col => {
    const section = obj(input.footerLinks)[col];
    return (
      Array.isArray(section) &&
      section.some(
        item => typeof obj(item).href === 'string' && isLocationsHref(obj(item).href as string)
      )
    );
  });
  const hasExplicitLocations =
    navigation.some(n => isLocationsHref(n.href)) ||
    placedInFooter ||
    drawnUtilityLinks(input.utilityBar).some(link => isLocationsHref(link.href));

  const baseNavigation = input.locationsEnabled
    ? navigation
    : navigation.filter(n => !isLocationsHref(n.href));
  const withLocations: StorefrontNavItem[] =
    input.locationsEnabled && !hasExplicitLocations
      ? [...baseNavigation, { label: 'Locations', labelAr: 'الفروع', href: path('/locations') }]
      : baseNavigation;

  return withoutHiddenAbout(
    withBundlesNavEntry(withLocations, bundlesNavVisible(input.enabledFeatures), path('/bundles')),
    path('/about'),
    input.disabledCmsSlugs
  );
}

/** Whether the saved `footerLinks` hold at least one link the storefront would render (an enabled link in any column). */
function hasRenderedFooterColumns(footerLinks: unknown): boolean {
  return ['shop', 'company', 'support'].some(col => {
    const section = obj(footerLinks)[col];
    return (
      Array.isArray(section) &&
      section.some(
        item =>
          typeof obj(item).name === 'string' &&
          typeof obj(item).href === 'string' &&
          obj(item).enabled !== false
      )
    );
  });
}

export interface FooterColumnLink {
  name: string;
  nameAr?: string;
  href: string;
}

/**
 * The footer link columns the storefront renders for a store that saved none (what the editor must start from), or null when the
 * store has saved columns (the editor then shows those as stored). Same menu source, same auto-added links and same per-template
 * cap as the footers, because the footers read `footerFallbackLinks` too.
 */
export function unsavedFooterColumns(input: StorefrontNavInput & { template?: string | null }): {
  shop: FooterColumnLink[];
  support: FooterColumnLink[];
  company: FooterColumnLink[];
  /** Menu links the footer shows that do not fit one editable column (`MAX_FOOTER_LINKS_PER_COLUMN`); 0 for almost every store. */
  overflow: number;
} | null {
  if (hasRenderedFooterColumns(input.footerLinks)) return null;
  const all = footerFallbackLinks(
    footerFamilyOf(input.template),
    resolveStorefrontNavigation(input)
  ).map(n => ({ name: n.label, ...(n.labelAr ? { nameAr: n.labelAr } : {}), href: n.href }));
  // One limit for what the editor holds and what the draft accepts: a menu longer than a column (a store whose classic menu
  // editor saved more than MAX_NAV_ITEMS) is cut here, and the editor says how many links are left out.
  const shop = all.slice(0, MAX_FOOTER_LINKS_PER_COLUMN);
  return { shop, support: [], company: [], overflow: all.length - shop.length };
}
