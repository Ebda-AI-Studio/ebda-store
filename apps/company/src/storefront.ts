import type { Locale } from './site';

/**
 * The product visual of the home page: the Dahab demo store (look `dahab.worn`) rebuilt in HTML/CSS, not a screenshot (ebda-foundation DESIGN.md "Product visuals",
 * Ruling STORE-IPHONE-1). Structure and copy follow apps/web/src/templates/dahab (Header, Hero, ProductCard) and scripts/storedemo/dahab-home.mjs; colours are the
 * look's tokens (packages/shared/src/looks/registry.ts). Names and prices are the demo catalogue's fixed-price pieces; company-site.test.ts compares them with
 * scripts/dahab-demo/catalogue.mjs. The photos are the catalogue's own AI-generated samples. Type is IBM Plex (the live look sets its headings in Reem Kufi).
 */
export const DEMO_STORE_URL = {
  ar: 'https://storedemo-dahab.ebda.app/ar',
  en: 'https://storedemo-dahab.ebda.app/en',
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
    nav: ['المنتجات', 'الفئات', 'من نحن', 'تواصل معنا'],
    bag: 'السلة',
    h: 'بتتلبس، مش بتتعرض',
    p: 'المقاس والعيار باينين على كل قطعة.',
    cta: 'تسوّق',
    row: 'بتتلبس كل يوم',
    from: 'من',
    cur: 'ج.م',
    cartLabel: 'سلة الشراء في المتجر التجريبي: قطعتين والإجمالي',
    cartH: 'سلة الشراء',
    options: ['فضة، مقاس 16', 'قطعة واحدة'],
    total: 'الإجمالي قبل التوصيل',
    checkout: 'إتمام الطلب',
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
    cartLabel: 'The bag in the demo store: two pieces and the total',
    cartH: 'Your bag',
    options: ['Silver, size 16', 'One piece'],
    total: 'Total before delivery',
    checkout: 'Check out',
  },
} as const;

const price = (l: Locale, egp: number) => {
  const n = `<bdi dir="ltr">${egp.toLocaleString('en-US')}</bdi>`;
  return l === 'ar' ? `${n} ${T.ar.cur}` : `${T.en.cur} ${n}`;
};

/** The store's home page. A picture of a store, not controls: one labelled image to assistive tech; the link to the running store sits beside it. */
export function storefront(l: Locale): string {
  const t = T[l];
  const cards = PIECES.map(
    p =>
      `<div class="sf-card"><img src="/storefront/${p.photo}.webp" width="640" height="640" alt="" decoding="async"><p>${p[l]}</p><p class="sf-price">${p.from ? `${t.from} ` : ''}${price(l, p.egp)}</p></div>`
  ).join('');
  return `<div class="sf" role="img" aria-label="${t.label}">
<div class="sf-bar"><p class="sf-nav">${t.nav.map(n => `<span>${n}</span>`).join('')}</p><p class="sf-name">${t.name}</p><p class="sf-bag">${t.bag}</p></div>
<div class="sf-hero"><img src="/storefront/window-1024.webp" srcset="/storefront/window-1024.webp 1024w, /storefront/window-2048.webp 2048w" sizes="(min-width: 1360px) 1280px, 100vw" width="2048" height="1152" alt="" fetchpriority="high"><div class="sf-copy"><p class="sf-h">${t.h}</p><p>${t.p}</p><p class="sf-btn">${t.cta}</p></div></div>
<div class="sf-row"><p class="sf-h2">${t.row}</p><div class="sf-cards">${cards}</div></div></div>`;
}

/** The same store one step later: the bag. No photo (the products band carries no <img>, build guard). The total is computed from the catalogue prices. */
export function cart(l: Locale): string {
  const t = T[l];
  const lines = [PIECES[2], PIECES[1]];
  const total = lines.reduce((s, p) => s + p.egp, 0);
  return `<div class="cart" role="img" aria-label="${t.cartLabel}"><p class="cart-h">${t.cartH}</p>
${lines.map((p, i) => `<div class="cart-line"><p>${p[l]}<span>${t.options[i]}</span></p><p>${price(l, p.egp)}</p></div>`).join('')}
<div class="cart-total"><p>${t.total}</p><p>${price(l, total)}</p></div><p class="cart-btn">${t.checkout}</p></div>`;
}
