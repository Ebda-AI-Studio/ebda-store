import { BRAND } from '@ebda/shared/brand';
import type { Locale } from './site';

/**
 * The product visual of the home page: the Dahab demo store (look `dahab.worn`) rebuilt in HTML/CSS, not a screenshot (ebda-foundation DESIGN.md "Product visuals",
 * Ruling STORE-IPHONE-1). Structure and copy follow apps/web/src/templates/dahab (Header, Hero, ProductCard) and scripts/storedemo/dahab-home.mjs; colours are the
 * look's tokens (packages/shared/src/looks/registry.ts). Names and prices are the demo catalogue's fixed-price pieces; company-site.test.ts compares them with
 * scripts/dahab-demo/catalogue.mjs. The photos are the catalogue's own AI-generated samples. Type is IBM Plex (the live look sets its headings in Reem Kufi).
 */
export const DEMO_STORE_URL = {
  ar: `https://storedemo-dahab.${BRAND.hosts.storeZone}/ar`,
  en: `https://storedemo-dahab.${BRAND.hosts.storeZone}/en`,
};

export const PIECES = [
  {
    slug: 'engraved-ring',
    photo: 'ring-engraved',
    ar: 'خاتم بحروفك',
    en: 'Ring with your letters',
    egp: 1200,
    from: false,
  },
  {
    slug: 'pearl-studs',
    photo: 'earrings-pearl',
    ar: 'حلقان لؤلؤ صغير',
    en: 'Pearl stud earrings',
    egp: 880,
    from: false,
  },
  {
    slug: 'silver-band-ring',
    photo: 'ring-silver',
    ar: 'خاتم سادة',
    en: 'Plain band ring',
    egp: 650,
    from: true,
  },
  {
    slug: 'tennis-bracelet',
    photo: 'bracelet-tennis',
    ar: 'أسورة تنس',
    en: 'Tennis bracelet',
    egp: 2850,
    from: false,
  },
] as const;

const T = {
  ar: {
    label: 'متجر مجوهرات تجريبي: صورة خاتم وسلسلة، وتحتها أربع منتجات بأسعارها',
    name: 'دهب',
    nav: ['المنتجات', 'الفئات', 'من نحن', 'تواصل معانا'],
    bag: 'السلة',
    h: 'بتتلبس، مش بتتعرض',
    p: 'المقاس والعيار باينين على كل قطعة.',
    cta: 'تسوّق',
    row: 'بتتلبس كل يوم',
    from: 'من',
    cur: 'ج.م',
  },
  en: {
    label:
      'A demo jewellery store: a photo of a ring and a chain, with four products and their prices below',
    name: 'Dahab',
    nav: ['Products', 'Categories', 'About', 'Contact'],
    bag: 'Bag',
    h: 'Worn, not displayed',
    p: 'The size and the karat are on every piece.',
    cta: 'Shop',
    row: 'Worn every day',
    from: 'From',
    cur: 'EGP',
  },
} as const;

const price = (l: Locale, egp: number) => {
  const n = `<bdi dir="ltr">${egp.toLocaleString('en-US')}</bdi>`;
  return l === 'ar' ? `${n} ${T.ar.cur}` : `${T.en.cur} ${n}`;
};

/** The store's home page. A picture of a store, not controls: one labelled image to assistive tech; the link to the running store sits beside it. */
export function storefront(l: Locale, first = true): string {
  const t = T[l];
  const cards = PIECES.map(
    p =>
      `<div class="sf-card"><img src="/storefront/${p.photo}.webp" width="640" height="640" alt="" decoding="async"><p>${p[l]}</p><p class="sf-price">${p.from ? `${t.from} ` : ''}${price(l, p.egp)}</p></div>`
  ).join('');
  return `<div class="sf" role="img" aria-label="${t.label}">
<div class="sf-bar"><p class="sf-nav">${t.nav.map(n => `<span>${n}</span>`).join('')}</p><p class="sf-name">${t.name}</p><p class="sf-bag">${t.bag}</p></div>
<div class="sf-hero"><img src="/storefront/window-1024.webp" srcset="/storefront/window-1024.webp 1024w, /storefront/window-2048.webp 2048w" sizes="(min-width: 1360px) 1280px, 100vw" width="2048" height="1152" alt="" ${first ? `fetchpriority="high"` : `loading="lazy"`}><div class="sf-copy"><p class="sf-h">${t.h}</p><p>${t.p}</p><p class="sf-btn">${t.cta}</p></div></div>
<div class="sf-row"><p class="sf-h2">${t.row}</p><div class="sf-cards">${cards}</div></div></div>`;
}

/** The plain ring's own page in the same store (templates/dahab/ProductDetail). Every value is the catalogue's: options, metal colours, description, price. */
// pq-allow(unused-export): read by tests/unit/company-site.test.ts, which compares it with the catalogue
export const RING = {
  piece: PIECES[2],
  sizes: ['14', '16', '18'],
  metals: ['silver', 'rose', 'champagne'],
  ar: {
    label:
      'صفحة الخاتم السادة في المتجر التجريبي: صورته وسعره والمعادن والمقاسات وزرار الإضافة للسلة',
    metal: 'المعدن',
    size: 'المقاس',
    add: 'إضافة للسلة',
    cod: 'الدفع عند الاستلام',
    desc: 'دبلة ناعمة مقوّسة شوية من الفضة الإسترليني، أو بطلاء روز جولد، أو بطلاء شامبانيا.',
  },
  en: {
    label:
      'The plain band ring’s page in the demo store: its photo, price, metals, sizes and the add to bag button',
    metal: 'Metal',
    size: 'Size',
    add: 'Add to bag',
    cod: 'Cash on delivery',
    desc: 'A smooth, slightly domed band in sterling silver, rose gold plating or champagne plating.',
  },
} as const;
export const RING_URL = {
  ar: `${DEMO_STORE_URL.ar}/products/${RING.piece.slug}`,
  en: `${DEMO_STORE_URL.en}/products/${RING.piece.slug}`,
};
export function productPage(l: Locale): string {
  const t = RING[l];
  return `<div class="pdp" role="img" aria-label="${t.label}"><img src="/storefront/ring-silver-1024.webp" width="1024" height="1024" alt="" decoding="async">
<div class="pdp-say"><p class="pdp-h">${RING.piece[l]}</p><p class="pdp-price">${T[l].from} ${price(l, RING.piece.egp)}</p><p class="pdp-desc">${t.desc}</p>
<p class="pdp-l">${t.metal}</p><p class="pdp-metals">${RING.metals.map(m => `<span class="metal-${m}"></span>`).join('')}</p>
<p class="pdp-l">${t.size}</p><p class="pdp-sizes">${RING.sizes.map(s => `<span>${s}</span>`).join('')}</p><p class="sf-btn pdp-add">${t.add}</p><p class="pdp-cod">${t.cod}</p></div></div>`;
}
