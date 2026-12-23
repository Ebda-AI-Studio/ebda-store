import type { Metadata } from 'next';
import {
  BRAND,
  CHAT_SELF_START,
  FOUNDER,
  ORGANIZATION_ID,
  SOCIAL_SAME_AS,
  WHATSAPP_PACKAGES,
  legalNameLine,
  officePostalAddress,
  servicesJsonLd,
  type WhatsAppBasePackageId,
} from '@ebda/shared/brand';
import { CAPABILITIES } from './capabilities';
import { COPY } from './content';
import { PLANS, PRICING_PUBLISHED } from './plans';

import { WHATSAPP_APP_URL, WHATSAPP_PAGE } from './whatsapp-page';
import {
  HOME,
  SIGNUP_URL,
  SITE_URL,
  absoluteUrl,
  pagePath,
  productOfPage,
  type Locale,
  type PageSlug,
} from './site';

type Page = PageSlug;

const productLabel = (locale: Locale) =>
  locale === 'ar' ? BRAND.product.nameAr : BRAND.product.nameEn;
const productAlt = (locale: Locale) =>
  locale === 'ar' ? BRAND.product.nameEn : BRAND.product.nameAr;

/**
 * The one disambiguating brand line, in the OG description and the JSON-LD names (titles carry only the short tail): it keeps Ebda Store
 * (ebda.app, by Ebda AI Studio) from being confused with other "Ebda" sites. The product name leads
 * (ruling PRODUCT-NAME-1); the studio is named as the maker, never as the last word of a title.
 * Arabic text carries the Arabic names only (NAMES-AR-WHOLE-1223). The default is the English line, which is also the
 * hidden alternate name in the JSON-LD of both languages.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/marketing-capabilities.test.tsx
export const brandLine = (locale: Locale = 'en') =>
  locale === 'ar'
    ? `${BRAND.product.nameAr}، من ${BRAND.company.shortNameAr} (${BRAND.domains.marketing})`
    : `${BRAND.product.nameEn} — ${BRAND.product.nameAr}, by ${BRAND.company.shortNameEn} (${BRAND.domains.marketing})`;

/** The Ebda Chat product page: its own name in the title tail, the OG site name, the brand line and the OG image. */
export type PageProduct = 'store' | 'whatsapp' | 'studio';
/** The title/OG product of a page, from its kind (NAV-PRODUCT-OF-PAGE-1): Store pages say Ebda Store, Chat pages Ebda Chat, every other page the studio. */
const pageProduct = (page: string): PageProduct => {
  const kind = productOfPage(page);
  return kind === 'chat' ? 'whatsapp' : kind;
};
const waOgImage = (locale: Locale) => ({
  url: '/og-whatsapp.png',
  width: 1200,
  height: 630,
  alt:
    locale === 'ar'
      ? `${BRAND.productWhatsapp.nameAr} · ${BRAND.domains.marketing}`
      : `${BRAND.productWhatsapp.nameAr} · ${BRAND.productWhatsapp.nameEn} · ${BRAND.domains.marketing}`,
});
const waLabel = (locale: Locale) =>
  locale === 'ar' ? BRAND.productWhatsapp.nameAr : BRAND.productWhatsapp.nameEn;
export const whatsappBrandLine = (locale: Locale = 'en') =>
  locale === 'ar'
    ? `${BRAND.productWhatsapp.nameAr}، من ${BRAND.company.shortNameAr} (${BRAND.domains.marketing})`
    : `${BRAND.productWhatsapp.nameEn} — ${BRAND.productWhatsapp.nameAr}, by ${BRAND.company.shortNameEn} (${BRAND.domains.marketing})`;

const ogShare = (locale: Locale) => ({
  url: locale === 'ar' ? '/og.png' : '/og-en.png',
  width: 1200,
  height: 630,
  // Describes what the picture shows (the lockup, the sign-up button's words and the domain), nothing else.
  alt:
    locale === 'ar'
      ? `${BRAND.product.nameAr} — افتح متجرك · ${BRAND.domains.marketing}`
      : `${BRAND.product.nameEn} — Open your store · ${BRAND.domains.marketing}`,
});

/** `knowsAbout` / `makesOffer` of the Organization node: the core services only (BRAND.services; Ruling MKT-1130-SERVICES-1). */
const orgServices = (locale: Locale) => servicesJsonLd(locale);

/**
 * A meta description cut from longer text (the legal pages use their first paragraph): at most `max` characters, cut at a
 * word boundary and ended with "…", never mid-word (content audit C16; was `.slice(0, 160)`).
 */
export function snippet(source: string, max = 160): string {
  // The legal text defines the service once with its English name; a search result shows the Arabic name only (NAMES-AR-WHOLE-1223).
  const text = source.replace('«ابدأ ستور» (Ebda Store)', '«ابدأ ستور»');
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const end = cut.lastIndexOf(' ');
  return `${cut.slice(0, end > 0 ? end : cut.length).replace(/[\s,،؛;:(«"'—-]+$/u, '')}…`;
}

/** Metadata for a page in a locale, incl. canonical + hreflang alternates. */
export function pageMetadata(
  locale: Locale,
  page: Page,
  title?: string,
  description?: string,
  product: PageProduct = pageProduct(page)
): Metadata {
  const c = COPY[locale];
  const wa = product === 'whatsapp';
  const studio = product === 'studio';
  // Titles, OG and Twitter name the PRODUCT (ruling PRODUCT-NAME-1); the studio is only the
  // publisher / organization (see jsonLd).
  const name = wa
    ? waLabel(locale)
    : studio
      ? locale === 'ar'
        ? BRAND.company.shortNameAr
        : BRAND.company.shortNameEn
      : productLabel(locale);
  // ONE title pattern (Ruling MKT-TITLE-1, G6 of the 2026-11-30 audit: the " (ebda.app)" suffix is gone, the brand name carries it):
  //  - a home page (the studio home, or a page with no title of its own: /store): its own full title;
  //  - an inner page: "<page> | <product of the page>" (Ebda Store / Ebda Chat / Ebda AI Studio); a leading
  //    "<product> — " or "<product>: " is dropped from <page> so the product is not said twice;
  //  - a studio page whose title already names the studio (About, Contact): "<page>".
  const lead = (title ?? c.meta.title).replace(new RegExp(`^${name}(?: — |: )`), '');
  const t =
    page === '' || !title
      ? (title ?? c.meta.title)
      : studio && lead.includes(name)
        ? lead
        : `${lead} | ${name}`;
  const d = description ?? c.meta.description;
  // The five /for/<vertical>/ pages carry their own card (scripts/make-og-verticals.mjs); everything else the shared one.
  const vertical = page.match(/^for\/(fashion|electronics|beauty|food|jewellery)$/)?.[1];
  const ogImage = vertical
    ? { ...ogShare(locale), url: `/og/${vertical}.png`, alt: `${t} · ${BRAND.domains.marketing}` }
    : ogShare(locale);
  const languages: Record<string, string> = {
    ar: pagePath('ar', page),
    en: pagePath('en', page),
    'x-default': pagePath('ar', page),
  };
  return {
    metadataBase: new URL(SITE_URL),
    title: t,
    description: d,
    alternates: { canonical: pagePath(locale, page), languages },
    openGraph: {
      type: 'website',
      siteName: name,
      title: t,
      // the full disambiguating line rides in the OG description (and the JSON-LD), not in every title
      description: studio ? d : `${d} ${wa ? whatsappBrandLine(locale) : brandLine(locale)}.`,
      url: pagePath(locale, page),
      locale: locale === 'ar' ? 'ar_EG' : 'en_US',
      alternateLocale: locale === 'ar' ? ['en_US'] : ['ar_EG'],
      // The WhatsApp page keeps its own card.
      images: wa ? [waOgImage(locale)] : [ogImage],
    },
    twitter: {
      card: 'summary_large_image',
      title: t,
      description: d,
      images: [wa ? waOgImage(locale).url : ogImage.url],
    },
    icons: {
      icon: [
        { url: '/icon.svg', type: 'image/svg+xml' },
        { url: '/favicon-32.png', sizes: '32x32', type: 'image/png' },
      ],
      shortcut: '/favicon.ico',
      apple: '/apple-touch-icon.png',
    },
    robots: { index: true, follow: true },
  };
}

/**
 * JSON-LD graph: Organization (the studio, the publisher) + WebSite and SoftwareApplication (both name the
 * product, «ابدأ ستور» / Ebda Store) + FAQPage (home). Offers come from PLANS. No ratings.
 */
export function jsonLd(
  locale: Locale,
  faq: readonly { q: string; a: string }[] = COPY[locale].faq.items
) {
  const c = COPY[locale];
  const org = ORGANIZATION_ID;
  const brand = `${SITE_URL}/#store`;
  // the studio home owns #website (studioJsonLd); this is the Ebda Store site, so it gets its own id
  const site = `${SITE_URL}/#website-store`;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': org,
        name: BRAND.company.shortNameEn,
        alternateName: BRAND.company.shortNameAr,
        url: `https://${BRAND.hosts.company}`,
        logo: `${SITE_URL}/icon-512.png`,
        address: officePostalAddress(),
        ...orgServices(locale),
        brand: { '@id': brand },
        legalName: legalNameLine(locale),
        foundingDate: BRAND.company.foundedOn,
        email: BRAND.supportEmail,
        sameAs: SOCIAL_SAME_AS,
      },
      {
        // The product as a brand: "Ebda Store" (ابدأ ستور), made by the studio above. A Brand, not a second Organization
        // (Ruling MKT-1130-SCHEMA-1: ONE Organization per page, products hang off it).
        '@type': 'Brand',
        '@id': brand,
        name: BRAND.product.nameEn,
        alternateName: [BRAND.product.nameAr, brandLine()],
        url: absoluteUrl(HOME[locale]),
        logo: `${SITE_URL}/logo-store.png`,
        email: BRAND.supportEmail,
      },
      {
        '@type': 'WebSite',
        '@id': site,
        url: absoluteUrl(HOME[locale]),
        name: productLabel(locale),
        alternateName: productAlt(locale),
        inLanguage: locale,
        publisher: { '@id': org },
        about: { '@id': brand },
      },
      {
        '@type': 'SoftwareApplication',
        name: productLabel(locale),
        alternateName: productAlt(locale),
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web',
        description: c.meta.description,
        brand: { '@id': brand },
        featureList: Object.values(CAPABILITIES[locale]).map(x => x.t),
        url: SIGNUP_URL,
        installUrl: SIGNUP_URL,
        publisher: { '@id': org },
        inLanguage: ['ar', 'en'],
        ...(PRICING_PUBLISHED && {
          offers: PLANS.filter(p => p.price).map(p => ({
            '@type': 'Offer',
            name: p.name[locale],
            price: (p.price!.amountMinor / 100).toFixed(2),
            priceCurrency: 'EGP',
            priceSpecification: {
              '@type': 'UnitPriceSpecification',
              price: (p.price!.amountMinor / 100).toFixed(2),
              priceCurrency: 'EGP',
              billingDuration: 'P1M',
              unitCode: 'MON',
            },
            url: SIGNUP_URL,
            availability: 'https://schema.org/InStock',
          })),
        }),
      },
      ...(faq.length
        ? [
            {
              '@type': 'FAQPage',
              inLanguage: locale,
              mainEntity: faq.map(i => ({
                '@type': 'Question',
                name: i.q,
                acceptedAnswer: { '@type': 'Answer', text: i.a },
              })),
            },
          ]
        : []),
    ],
  };
}

/**
 * JSON-LD of the Ebda AI Studio home (Ruling MKT-HOME-1): the studio is the Organization and the WebSite; each product is
 * its own entity under it (the same ids as on the product pages).
 */
// pq-allow(unused-export): test seam, imported by tests/unit/studio-nav-footer.test.tsx and two more
export function studioJsonLd(locale: Locale) {
  const org = ORGANIZATION_ID;
  const c = COPY[locale];
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': org,
        name: BRAND.company.shortNameEn,
        alternateName: BRAND.company.shortNameAr,
        url: `https://${BRAND.hosts.company}`,
        logo: `${SITE_URL}/icon-512.png`,
        address: officePostalAddress(),
        ...orgServices(locale),
        brand: [{ '@id': `${SITE_URL}/#store` }, { '@id': `${SITE_URL}/#whatsapp` }],
        legalName: legalNameLine(locale),
        foundingDate: BRAND.company.foundedOn,
        founder: FOUNDER,
        sameAs: SOCIAL_SAME_AS,
        email: BRAND.supportEmail,
      },
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#website`,
        url: absoluteUrl(HOME[locale]),
        name: BRAND.company.shortNameEn,
        alternateName: BRAND.company.shortNameAr,
        description: c.meta.description,
        inLanguage: locale,
        publisher: { '@id': org },
      },
      {
        '@type': 'Brand',
        '@id': `${SITE_URL}/#store`,
        name: BRAND.product.nameEn,
        alternateName: [BRAND.product.nameAr, brandLine()],
        url: absoluteUrl(HOME[locale]),
      },
      {
        '@type': 'Brand',
        '@id': `${SITE_URL}/#whatsapp`,
        name: BRAND.productWhatsapp.nameEn,
        alternateName: [BRAND.productWhatsapp.nameAr, whatsappBrandLine()],
        url: absoluteUrl(pagePath(locale, 'whatsapp')),
      },
    ],
  };
}

/**
 * JSON-LD of the home, which is the Ebda Store page (Ruling HOME-IS-STORE-1): the studio graph (Organization with its
 * founder, the one WebSite, both product Brands) plus the Store's product data (SoftwareApplication with its offers) and the FAQ.
 */
/** The services without their long descriptions: the home has no room to send them twice (JSON-LD + its RSC copy), and the
 * studio and Services graphs carry them under the same Organization @id. */
const nameOnlyOffers = (locale: Locale) =>
  orgServices(locale).makesOffer.map(offer => ({
    ...offer,
    itemOffered: Object.fromEntries(
      Object.entries(offer.itemOffered).filter(([key]) => key !== 'description')
    ),
  }));

export function homeJsonLd(locale: Locale) {
  const studio = studioJsonLd(locale);
  const store = jsonLd(locale)['@graph'].filter(
    n => n['@type'] === 'SoftwareApplication' || n['@type'] === 'FAQPage'
  );
  return {
    '@context': 'https://schema.org',
    '@graph': [
      ...studio['@graph'].map(n => {
        if (n['@id'] === ORGANIZATION_ID) return { ...n, makesOffer: nameOnlyOffers(locale) };
        return n['@id'] === `${SITE_URL}/#store`
          ? { ...n, logo: `${SITE_URL}/logo-store.png`, email: BRAND.supportEmail }
          : n;
      }),
      ...store,
    ],
  };
}

/**
 * JSON-LD of a plain page (the legal documents, Contact, Credits): the page itself as a WebPage (or a more
 * specific page type), inside the one WebSite and published by the studio Organization, both under the ids every other graph
 * uses. Pre-QA sweep 2026-11-09, finding 4: these pages had no structured data at all; `tests/unit/marketing-jsonld-route-walk.test.tsx`
 * walks the route directory so a new page cannot ship without one.
 */
export function pageJsonLd(
  locale: Locale,
  page: Page,
  name: string,
  description: string,
  opts: {
    type?: 'WebPage' | 'ContactPage';
    dateModified?: string;
    /** Only a legal document names the registered entity (Ruling AR-STUDIO-NAME-1: never on /contact). */
    legalEntity?: boolean;
  } = {}
) {
  const org = ORGANIZATION_ID;
  const site = `${SITE_URL}/#website`;
  const url = absoluteUrl(pagePath(locale, page));
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': org,
        name: BRAND.company.shortNameEn,
        alternateName: BRAND.company.shortNameAr,
        url: `https://${BRAND.hosts.company}`,
        logo: `${SITE_URL}/icon-512.png`,
        address: officePostalAddress(),
        // A plain page names the Organization by identity only (the home and product graphs describe its offers under the same @id);
        // carrying them on the legal pages pushed their HTML over budget twice over (JSON-LD + its RSC copy), Ruling MKT-LEGAL-HTML-BUDGET-2.
        ...(opts.legalEntity && {
          legalName: legalNameLine(locale),
        }),
        foundingDate: BRAND.company.foundedOn,
        email: BRAND.supportEmail,
      },
      {
        '@type': 'WebSite',
        '@id': site,
        url: absoluteUrl(HOME[locale]),
        name: BRAND.company.shortNameEn,
        alternateName: BRAND.company.shortNameAr,
        inLanguage: locale,
        publisher: { '@id': org },
      },
      {
        '@type': opts.type ?? 'WebPage',
        '@id': `${url}#webpage`,
        url,
        name,
        description,
        inLanguage: locale,
        isPartOf: { '@id': site },
        publisher: { '@id': org },
        ...(opts.dateModified && { dateModified: opts.dateModified }),
      },
    ],
  };
}

/**
 * JSON-LD of the Ebda Chat page: the studio (publisher), the product as a brand under it, a SoftwareApplication
 * and the page FAQ. Offers come from WHATSAPP_PACKAGES (WA-PRICE-1), the same constant the pricing section renders.
 */
export function whatsappJsonLd(locale: Locale, faq: readonly { q: string; a: string }[]) {
  const org = ORGANIZATION_ID;
  const brand = `${SITE_URL}/#whatsapp`;
  const p = WHATSAPP_PAGE[locale];
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': org,
        name: BRAND.company.shortNameEn,
        alternateName: BRAND.company.shortNameAr,
        url: `https://${BRAND.hosts.company}`,
        logo: `${SITE_URL}/icon-512.png`,
        address: officePostalAddress(),
        ...orgServices(locale),
        brand: { '@id': brand },
        legalName: legalNameLine(locale),
        foundingDate: BRAND.company.foundedOn,
        email: BRAND.supportEmail,
      },
      {
        '@type': 'Brand',
        '@id': brand,
        name: BRAND.productWhatsapp.nameEn,
        alternateName: [BRAND.productWhatsapp.nameAr, whatsappBrandLine()],
        url: absoluteUrl(pagePath(locale, 'whatsapp')),
      },
      {
        '@type': 'SoftwareApplication',
        name: waLabel(locale),
        alternateName:
          locale === 'ar' ? BRAND.productWhatsapp.nameEn : BRAND.productWhatsapp.nameAr,
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web',
        description: p.meta.desc,
        brand: { '@id': brand },
        featureList: p.ask.map(f => f.a),
        url: WHATSAPP_APP_URL,
        ...(CHAT_SELF_START ? { installUrl: WHATSAPP_APP_URL } : {}),
        publisher: { '@id': org },
        inLanguage: ['ar', 'en'],
        // one Offer per PRICED package id in WHATSAPP_PACKAGES (WA-PRICE-1; store-included has no price, there is no free plan): EGP for the package's period (1 or 12 months), Meta fees excluded
        offers: WHATSAPP_PACKAGES.filter(pk => pk.priceMinor > 0).map(pk => {
          const yearly = pk.periodMonths === 12;
          const price = (pk.priceMinor / 100).toFixed(2);
          const base = pk.id.replace(/-yearly$/, '') as WhatsAppBasePackageId;
          return {
            '@type': 'Offer',
            name: `${p.pricing.names[base].name} (${yearly ? p.pricing.yearly : p.pricing.monthly})`,
            sku: pk.id,
            price,
            priceCurrency: 'EGP',
            priceSpecification: {
              '@type': 'UnitPriceSpecification',
              price,
              priceCurrency: 'EGP',
              billingDuration: yearly ? 'P1Y' : 'P1M',
              unitCode: yearly ? 'ANN' : 'MON',
            },
            url: WHATSAPP_APP_URL,
            availability: `https://schema.org/${CHAT_SELF_START ? 'InStock' : 'PreOrder'}`,
          };
        }),
      },
      {
        '@type': 'FAQPage',
        inLanguage: locale,
        mainEntity: faq.map(i => ({
          '@type': 'Question',
          name: i.q,
          acceptedAnswer: { '@type': 'Answer', text: i.a },
        })),
      },
    ],
  };
}
