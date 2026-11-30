import {
  BRAND,
  brandMarkSvg,
  officeInfo,
  SOCIAL_SAME_AS,
  officePostalAddress,
  whatsappUrl,
} from '@ebda/shared/brand';
import {
  CONTACT_TOPIC_IDS,
  CONTACT_TOPIC_LABELS,
  CONTACT_HONEYPOT_FIELD,
  CONTACT_LIMITS,
  type ContactTopicId,
} from '@ebda/shared/contact-enquiry';
import { COPY } from './copy';
import { SOCIAL_ICONS } from './social-icons';
import { CONTACT_FORM_COPY } from './contact-form-copy';
import { SERVICE_LINE_CONTENT, type LineId } from './service-lines-content';
import { LINE_UI, SERVICES_PAGE } from './services-page';
import {
  CHAT_URL,
  CONTACT_ENDPOINT,
  SITE_URL,
  STORE_SIGNUP_URL,
  absoluteUrl,
  chatPageUrl,
  legalUrl,
  pagePath,
  storePageUrl,
  type Locale,
  type PageId,
} from './site';

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );
const FONTS =
  'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap';
const SERVICE_META = {
  ar: {
    marketing: [
      'التسويق والإعلان وإنتاج المحتوى',
      'خدمة تسويق وإعلان وإنتاج محتوى من ابدأ ستوديو للذكاء الاصطناعي: خطة بهدف واضح، محتوى وإعلانات، ورد على كل عميل على واتساب، وتقرير بالأرقام.',
    ],
    design: [
      'التصميم والتنفيذ للبيوت',
      'تصميم داخلي وخارجي وديكور وتنفيذ كامل من ابدأ ستوديو للذكاء الاصطناعي: تشوف بيتك صورة واقعية وتكلفته بالجنيه قبل ما يتنفذ، وتتابع على واتساب.',
    ],
    events: [
      'تنظيم الفعاليات',
      'تنظيم فعاليات الشركات والمؤتمرات والمعارض وإطلاق المنتجات من ابدأ ستوديو للذكاء الاصطناعي: دعوات على واتساب وتسجيل بالـ QR وخطة وميزانية ومتابعة بعد الفعالية.',
    ],
  },
  en: {
    marketing: [
      'Marketing, advertising and content',
      'Marketing, advertising and content production from Ebda AI Studio: a plan with a clear goal, content, ads, every customer answered on WhatsApp, clear numbers.',
    ],
    design: [
      'Home design and build',
      'Interior and exterior design, decor and full execution from Ebda AI Studio: see your home as a realistic image with an early cost in EGP before it is built.',
    ],
    events: [
      'Event organising',
      'Corporate events, conferences, exhibitions and launches organised by Ebda AI Studio: WhatsApp invitations, QR check-in, a clear plan and budget, and follow-up.',
    ],
  },
} as const;
const LINE_IDS = BRAND.serviceLines.map(l => l.id) as LineId[];
const lineName = (l: Locale, id: LineId) => {
  const x = BRAND.serviceLines.find(s => s.id === id)!;
  return l === 'ar' ? x.ar : x.en;
};

/** Social chips: only profiles Ebda AI Studio has (BRAND.sameAs list + the studio WhatsApp line). Brand-coloured glyph on a neutral 44px chip. */
const SOCIAL_HOST: [string, keyof typeof SOCIAL_ICONS][] = [
  ['instagram.com', 'instagram'],
  ['facebook.com', 'facebook'],
  ['tiktok.com', 'tiktok'],
  ['linkedin.com', 'linkedin'],
  ['youtube.com', 'youtube'],
];
const SOCIAL_NAME = {
  ar: {
    instagram: 'إنستجرام',
    facebook: 'فيسبوك',
    tiktok: 'تيك توك',
    linkedin: 'لينكدإن',
    youtube: 'يوتيوب',
    whatsapp: 'واتساب',
  },
  en: {
    instagram: 'Instagram',
    facebook: 'Facebook',
    tiktok: 'TikTok',
    linkedin: 'LinkedIn',
    youtube: 'YouTube',
    whatsapp: 'WhatsApp',
  },
} as const;
function socialChips(l: Locale): string {
  const items: { id: keyof typeof SOCIAL_ICONS; url: string }[] = [];
  for (const [host, id] of SOCIAL_HOST) {
    const url = SOCIAL_SAME_AS.find(u => new URL(u).hostname.endsWith(host));
    if (url) items.push({ id, url });
  }
  if (BRAND.contact.whatsapp) items.push({ id: 'whatsapp', url: whatsappUrl() });
  const chip = ({ id, url }: (typeof items)[number]) => {
    const ic = SOCIAL_ICONS[id];
    const label =
      l === 'ar'
        ? `${SOCIAL_NAME.ar[id]} ${BRAND.company.shortNameAr}`
        : `${BRAND.company.shortNameEn} on ${SOCIAL_NAME.en[id]}`;
    return `<a class="ebda-social-chip" href="${esc(url)}" aria-label="${esc(label)}" rel="me noopener" target="_blank"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="${ic.hex}" d="${ic.path}"/></svg></a>`;
  };
  return `<nav class="ebda-social" aria-label="${l === 'ar' ? 'حساباتنا' : 'Our profiles'}">${items.map(chip).join('')}</nav>`;
}

/** System journey (design language v2.1 pattern; foundation-consumer TODO: use journeyHtml from @ebda/foundation once #201 ships, this adds the product tag). Real text in an <ol>, icons authored, no photo. */
const J = (d: string) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const JOURNEY_ICONS = [
  J('<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.5h5"/>'),
  J(
    '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 16v4M17 18h4"/>'
  ),
  J('<path d="M4 8l2-4h12l2 4"/><path d="M5 8v12h14V8"/><path d="M9 20v-6h6v6"/>'),
  J('<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 13l3 3 5-6"/>'),
  J(
    '<path d="M3 7h11v9H3z"/><path d="M14 10h4l3 3v3h-7"/><circle cx="7" cy="17.5" r="1.5"/><circle cx="17" cy="17.5" r="1.5"/>'
  ),
];
function journey(l: Locale): string {
  const h = COPY[l].home.journey;
  const li = h.steps
    .map(
      (st, i) =>
        `<li style="--i:${i}">${JOURNEY_ICONS[i]}<span class="ebda-journey-tag">${esc(st.tag)}</span><span class="ebda-journey-text">${esc(st.text)}</span><span data-state>${esc(h.done)}</span>${i < h.steps.length - 1 ? '<span class="ebda-journey-line" aria-hidden="true"></span>' : ''}</li>`
    )
    .join('');
  return `<ol class="ebda-journey" aria-label="${esc(h.label)}">${li}</ol>`;
}

export interface Page {
  path: string;
  html: string;
  sitemap: boolean;
}

function jsonLd(data: unknown) {
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}
const ORG = `${SITE_URL}/#organization`;
function orgNode(l: Locale) {
  return {
    '@type': 'Organization',
    '@id': ORG,
    name: BRAND.company.shortNameEn,
    alternateName: BRAND.company.shortNameAr,
    legalName: l === 'ar' ? BRAND.company.legalNameAr : BRAND.company.legalNameEn,
    url: SITE_URL,
    logo: `${SITE_URL}/icon-512.png`,
    address: officePostalAddress(),
    foundingDate: BRAND.company.foundedOn,
    sameAs: SOCIAL_SAME_AS,
    email: BRAND.supportEmail,
    makesOffer: BRAND.serviceLines.map(s => ({
      '@type': 'Offer',
      itemOffered: {
        '@type': 'Service',
        name: s.nameEn,
        url: absoluteUrl(pagePath('en', s.id as PageId)),
      },
    })),
  };
}
const crumbs = (items: [string, string][]) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], i) => ({
    '@type': 'ListItem',
    position: i + 1,
    name,
    item: absoluteUrl(path),
  })),
});

function head(l: Locale, id: PageId, title: string, desc: string, ld: unknown[], noindex = false) {
  const self = absoluteUrl(pagePath(l, id));
  const alt = (x: Locale) => absoluteUrl(pagePath(x, id));
  return `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${self}"><link rel="alternate" hreflang="ar" href="${alt('ar')}"><link rel="alternate" hreflang="en" href="${alt('en')}"><link rel="alternate" hreflang="x-default" href="${alt('ar')}">
${noindex ? '<meta name="robots" content="noindex">' : ''}
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(BRAND.company.shortNameEn)}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${self}"><meta property="og:locale" content="${l === 'ar' ? 'ar_EG' : 'en_US'}"><meta property="og:image" content="${SITE_URL}/og.png"><meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="${BRAND.colors.night}"><link rel="icon" href="/icon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${FONTS}"><link rel="stylesheet" href="/site.css">
${jsonLd({ '@context': 'https://schema.org', '@graph': ld })}</head>`;
}

function header(l: Locale, id: PageId) {
  const c = COPY[l];
  const other: Locale = l === 'ar' ? 'en' : 'ar';
  const cur = (ids: PageId[]) => (ids.includes(id) ? ' aria-current="page"' : '');
  const links = `<li><a href="${pagePath(l, 'home')}#products">${c.nav.products}</a></li>
<li><a href="${pagePath(l, 'services')}"${cur(['services', 'design', 'events', 'marketing'])}>${c.nav.services}</a></li>
<li><a href="${pagePath(l, 'about')}"${cur(['about'])}>${c.nav.about}</a></li>`;
  const lang = `<a class="lang" href="${pagePath(other, id)}" hreflang="${other}" lang="${other}">${c.langLabel}</a>`;
  return `<header class="bar"><div class="wrap bar-in">
<a class="brand" href="${pagePath(l, 'home')}"${id === 'home' ? ' aria-current="page"' : ''}>${brandMarkSvg({ size: 30 })}<span>${esc(l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn)}</span></a>
<nav class="nav" aria-label="${l === 'ar' ? 'صفحات الموقع' : 'Site pages'}"><ul>${links}</ul></nav>
<div class="bar-end">${lang}<a class="btn btn-gold btn-sm" href="${pagePath(l, 'contact')}"${cur(['contact'])}>${c.nav.contact}</a>
<details class="menu"><summary><span class="vh">${c.menu}</span><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><path d="M4 7h16M4 12h16M4 17h16"/></svg></summary>
<nav aria-label="${c.menu}"><ul>${links}<li><a href="${pagePath(l, 'contact')}">${c.nav.contact}</a></li><li>${lang}</li></ul></nav></details></div>
</div></header>`;
}

function footer(l: Locale) {
  const c = COPY[l].footer;
  const nav = COPY[l].nav;
  const col = (h: string, items: [string, string][]) =>
    `<div><h2>${h}</h2><ul>${items.map(([t, u]) => `<li><a href="${u}">${esc(t)}</a></li>`).join('')}</ul></div>`;
  const year = new Date().getUTCFullYear();
  return `<footer class="foot"><div class="wrap foot-in">
<div class="foot-brand"><p class="foot-name">${esc(l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn)}</p><p>${c.tag}</p><p><a href="mailto:${BRAND.supportEmail}" dir="ltr">${BRAND.supportEmail}</a></p>${socialChips(l)}</div>
${col(c.studio, [
  [nav.about, pagePath(l, 'about')],
  [nav.contact, pagePath(l, 'contact')],
])}
${col(c.products, [
  [l === 'ar' ? BRAND.product.nameAr : BRAND.product.nameEn, storePageUrl(l)],
  [l === 'ar' ? BRAND.productWhatsapp.nameAr : BRAND.productWhatsapp.nameEn, chatPageUrl(l)],
])}
${col(c.services, [[nav.services, pagePath(l, 'services')], ...LINE_IDS.map(i => [lineName(l, i), pagePath(l, i as PageId)] as [string, string])])}
${col(c.legal, [
  [c.legalNotice, legalUrl(l, 'legal')],
  [c.privacy, legalUrl(l, 'privacy')],
  [c.terms, legalUrl(l, 'terms')],
])}
</div><div class="wrap foot-base"><p>© ${year} ${esc(l === 'ar' ? BRAND.company.legalNameAr : BRAND.company.legalNameEn)}. ${c.rights}.</p></div></footer>`;
}

function shell(
  l: Locale,
  id: PageId,
  title: string,
  desc: string,
  ld: unknown[],
  main: string,
  opts: { script?: boolean; noindex?: boolean } = {}
) {
  return `<!doctype html><html lang="${l}" dir="${l === 'ar' ? 'rtl' : 'ltr'}">${head(l, id, title, desc, ld, opts.noindex)}<body>
<a class="skip" href="#main">${COPY[l].skip}</a>${header(l, id)}<main id="main">${main}</main>${footer(l)}${opts.script ? '<script src="/contact.js" defer></script>' : ''}</body></html>`;
}

const ph = (name: string, alt: string, l: Locale, hero = false, sizes?: string) => {
  const w = hero ? 832 : 1216,
    h = hero ? 1040 : 832;
  return `<figure class="ph${hero ? ' ph-hero' : ''}"><img src="/services/${name}-640.webp" srcset="/services/${name}-640.webp 640w, /services/${name}-${w}.webp ${w}w" sizes="${sizes ?? (hero ? '(min-width: 900px) 40vw, 92vw' : '(min-width: 900px) 50vw, 92vw')}" width="${w}" height="${h}" alt="${esc(alt)}"${hero ? ' fetchpriority="high"' : ' loading="lazy" decoding="async"'}><figcaption>${LINE_UI[l].illustrative}</figcaption></figure>`;
};

/** Home */
function home(l: Locale): Page {
  const c = COPY[l],
    h = c.home;
  const storeName = h.store.name;
  const main = `
<section class="hero"><div class="wrap">
<div class="hero-copy"><p class="mono-label">${h.label}</p><h1>${esc(h.h1)}</h1><p class="lead">${esc(h.lead)}</p>
<p class="actions"><a class="btn btn-gold" href="#products">${h.ctaProducts}</a><a class="link-arrow" href="${pagePath(l, 'contact')}">${h.ctaContact}</a></p></div>
</div>
<div class="wrap hero-journey"><h2 class="vh">${h.journey.label}</h2>${journey(l)}</div>
<div class="wrap"><dl class="facts">${h.facts.map(f => `<div><dt dir="ltr">${esc(f.k)}</dt><dd>${esc(f.v)}</dd></div>`).join('')}</dl></div></section>
<section class="band-night" id="products"><div class="wrap">
<h2>${h.productsH}</h2><p class="sub">${h.productsLead}</p>
<div class="prod"><div class="prod-copy"><h3>${esc(storeName)}</h3><p>${esc(h.store.blurb)}</p><ul>${h.store.facts.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
<p class="actions"><a class="btn btn-gold" href="${STORE_SIGNUP_URL}">${h.store.cta}</a><a class="link-arrow" href="${storePageUrl(l)}">${esc(h.store.more)}</a></p></div>
<figure class="shot shot-night"><img src="/img/store-demo-b-800.webp" srcset="/img/store-demo-b-800.webp 800w, /img/store-demo-b-1400.webp 1400w" sizes="(min-width: 900px) 46vw, 92vw" width="1400" height="656" alt="${esc(h.storeAlt)}" loading="lazy" decoding="async"></figure></div>
<div class="prod prod-rev"><div class="prod-copy"><h3>${esc(h.chat.name)}</h3><p>${esc(h.chat.blurb)}</p><ul>${h.chat.facts.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
<p class="actions"><a class="btn btn-line" href="${CHAT_URL}">${esc(h.chat.cta)}</a><a class="link-arrow" href="${chatPageUrl(l)}">${esc(h.chat.more)}</a></p></div>
<figure class="shot shot-night"><img src="/img/chat-inbox-${l}.svg" width="640" height="420" alt="${esc(h.chat.alt)}" loading="lazy" decoding="async"></figure></div>
</div></section>
<section class="sec" id="services"><div class="wrap"><h2>${h.servicesH}</h2><p class="sub">${h.servicesLead}</p>
<ul class="rows">${LINE_IDS.map(id => {
    const x = SERVICE_LINE_CONTENT[id][l];
    return `<li><a href="${pagePath(l, id as PageId)}"><span class="row-t">${esc(lineName(l, id))}</span><span class="row-d">${esc(x.tagline)}. ${esc(x.what.statement)}</span><span class="row-go" aria-hidden="true">→</span></a></li>`;
  }).join('')}</ul>
<p class="actions"><a class="link-arrow" href="${pagePath(l, 'services')}">${h.servicesAll}</a></p></div></section>
<section class="band-night close"><div class="wrap close-grid"><div><h2>${h.closeH}</h2><p class="sub">${h.closeP}</p></div><p class="actions"><a class="btn btn-gold" href="${pagePath(l, 'contact')}">${h.closeCta}</a></p></div></section>`;
  const ld = [
    orgNode(l),
    {
      '@type': 'WebSite',
      '@id': `${SITE_URL}/#website`,
      url: absoluteUrl(pagePath(l, 'home')),
      name: BRAND.company.shortNameEn,
      inLanguage: l,
      publisher: { '@id': ORG },
    },
  ];
  return {
    path: pagePath(l, 'home'),
    sitemap: true,
    html: shell(l, 'home', h.title, h.desc, ld, main),
  };
}

/** Services index */
function servicesIndex(l: Locale): Page {
  const p = SERVICES_PAGE[l];
  const core = BRAND.services
    .map(
      s =>
        `<li><span class="row-t">${esc(l === 'ar' ? s.ar : s.en)}</span><span class="row-d">${esc(l === 'ar' ? s.benefitAr : s.benefitEn)}</span></li>`
    )
    .join('');
  const lines = LINE_IDS.map(id => {
    const x = SERVICE_LINE_CONTENT[id][l];
    return `<li><a href="${pagePath(l, id as PageId)}"><span class="row-t">${esc(lineName(l, id))}</span><span class="row-d">${esc(x.tagline)}. ${esc(x.what.statement)}</span><span class="row-go" aria-hidden="true">→</span></a></li>`;
  }).join('');
  const main = `<section class="page-hero"><div class="wrap"><p class="mono-label">${p.eyebrow}</p><h1>${esc(p.h1)}</h1><p class="lead">${esc(p.lead)}</p></div></section>
<section class="sec"><div class="wrap"><h2>${p.coreH}</h2><p class="sub">${p.coreLead}</p><ul class="rows rows-static">${core}</ul></div></section>
<section class="sec sec-tint"><div class="wrap"><h2>${p.linesH}</h2><p class="sub">${p.linesLead}</p><ul class="rows">${lines}</ul></div></section>`;
  const ld = [
    orgNode(l),
    {
      '@type': 'CollectionPage',
      url: absoluteUrl(pagePath(l, 'services')),
      name: p.meta.title,
      inLanguage: l,
      isPartOf: { '@id': `${SITE_URL}/#website` },
      publisher: { '@id': ORG },
    },
    crumbs([
      [l === 'ar' ? 'الرئيسية' : 'Home', pagePath(l, 'home')],
      [p.meta.title, pagePath(l, 'services')],
    ]),
  ];
  return {
    path: pagePath(l, 'services'),
    sitemap: true,
    html: shell(
      l,
      'services',
      `${p.meta.title} | ${l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn}`,
      p.meta.desc,
      ld,
      main
    ),
  };
}

/** One service line */
function linePage(l: Locale, id: LineId): Page {
  const site = SERVICE_LINE_CONTENT[id],
    c = site[l],
    u = LINE_UI[l];
  const name = lineName(l, id);
  const [metaTitle, metaDesc] = SERVICE_META[l][id];
  const contactHref = `${pagePath(l, 'contact')}?topic=${id}#form`;
  const line = BRAND.serviceLines.find(s => s.id === id)!;
  const url = absoluteUrl(pagePath(l, id as PageId));
  const main = `<section class="line-hero"><div class="wrap line-hero-grid"><div>
<p class="crumb"><a href="${pagePath(l, 'services')}">${u.back}</a> <span aria-hidden="true">/</span> <span>${esc(name)}</span></p>
<p class="mono-label">${esc(c.tagline)}</p><h1>${esc(c.hero.h1)}</h1><p class="lead">${esc(c.hero.lead)}</p>
<p class="actions"><a class="btn btn-gold" href="${contactHref}">${esc(c.hero.cta)}</a></p></div>${ph(site.images.hero, c.alt.hero, l, true)}</div></section>
<section class="sec"><div class="wrap"><h2>${esc(c.path.label)}</h2><p class="sub">${esc(c.path.statement)}</p>
<ol class="path">${c.path.items.map((s, i) => `<li><span class="num" dir="ltr">${String(i + 1).padStart(2, '0')}</span><h3>${esc(s.t)}</h3><p>${esc(s.d)}</p></li>`).join('')}</ol></div></section>
<section class="sec sec-tint"><div class="wrap"><h2>${u.whatH}</h2><p class="sub">${esc(c.what.statement)}</p>
<div class="groups">${c.what.groups.map(g => `<section><h3>${esc(g.title)}</h3><p class="muted">${esc(g.intro)}</p><ul class="items">${g.items.map(i => `<li><b>${esc(i.t)}</b><span>${esc(i.d)}</span></li>`).join('')}</ul></section>`).join('')}</div>
<div class="photo-row">${ph(site.images.a, c.alt.a, l, false, '92vw')}</div></div></section>
<section class="sec"><div class="wrap split"><div><h2>${u.howH}</h2><p class="sub">${esc(c.how.statement)}</p>
<ol class="steps">${c.how.steps.map(s => `<li><h3>${esc(s.t)}</h3><p>${esc(s.d)}</p></li>`).join('')}</ol></div>
<aside class="get"><h3>${esc(c.how.getLabel)}</h3><ul>${c.how.get.map(g => `<li>${esc(g)}</li>`).join('')}</ul>${ph(site.images.b, c.alt.b, l, false, '(min-width: 900px) 40vw, 92vw')}</aside></div></section>
<section class="sec sec-tint"><div class="wrap"><h2>${u.whyH}</h2><p class="sub">${esc(c.why.statement)}</p><div class="split">
<div><h3 class="sub-h">${esc(c.why.edgeLabel)}</h3><ul class="items">${c.why.points.map(p => `<li><b>${esc(p.t)}</b><span>${esc(p.d)}</span></li>`).join('')}</ul></div>
<div><h3 class="sub-h">${esc(c.why.notLabel)}</h3><ul class="not">${c.why.not.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div></div></div></section>
<section class="sec"><div class="wrap faq"><div><h2>${u.faqH}</h2><p class="sub">${u.faqLead}</p></div><div>${c.faq.map(f => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('')}</div></div></section>
<section class="band-night close"><div class="wrap close-grid"><div><h2>${esc(c.closer.h)}</h2><p class="sub">${esc(c.closer.p)}</p><p class="mail">${u.emailLead} <a href="mailto:${BRAND.supportEmail}" dir="ltr">${BRAND.supportEmail}</a></p></div>
<div><h3 class="sub-h">${u.nextH}</h3><ol class="next">${c.next.map(n => `<li><b>${esc(n.t)}</b><span>${esc(n.d)}</span></li>`).join('')}</ol><p class="actions"><a class="btn btn-gold" href="${contactHref}">${u.contactCta}</a></p></div></div></section>`;
  const ld = [
    orgNode(l),
    {
      '@type': 'Service',
      '@id': `${url}#service`,
      name: l === 'ar' ? line.nameAr : line.nameEn,
      description: c.hero.lead,
      url,
      inLanguage: l,
      areaServed: { '@type': 'Country', name: 'Egypt' },
      provider: { '@id': ORG },
      serviceType: c.tagline,
    },
    {
      '@type': 'FAQPage',
      inLanguage: l,
      mainEntity: c.faq.map(i => ({
        '@type': 'Question',
        name: i.q,
        acceptedAnswer: { '@type': 'Answer', text: i.a },
      })),
    },
    crumbs([
      [l === 'ar' ? 'الرئيسية' : 'Home', pagePath(l, 'home')],
      [SERVICES_PAGE[l].nav, pagePath(l, 'services')],
      [name, pagePath(l, id as PageId)],
    ]),
  ];
  return {
    path: pagePath(l, id as PageId),
    sitemap: true,
    html: shell(
      l,
      id as PageId,
      `${metaTitle} | ${l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn}`,
      metaDesc,
      ld,
      main
    ),
  };
}

function about(l: Locale): Page {
  const c = COPY[l],
    a = c.about,
    o = officeInfo(l);
  const main = `<section class="page-hero"><div class="wrap"><p class="mono-label">${esc(l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn)}</p><h1>${esc(a.h1)}</h1><p class="lead">${esc(a.lead)}</p></div></section>
<section class="sec"><div class="wrap"><h2>${a.doH}</h2><ul class="rows rows-static">${BRAND.services.map(s => `<li><span class="row-t">${esc(l === 'ar' ? s.ar : s.en)}</span><span class="row-d">${esc(l === 'ar' ? s.benefitAr : s.benefitEn)}</span></li>`).join('')}
<li><span class="row-t">${a.productsH}</span><span class="row-d">${esc(a.productsP)}</span></li></ul></div></section>
<section class="sec sec-tint"><div class="wrap"><h2>${a.factsH}</h2><dl class="kv">
<div><dt>${a.legal}</dt><dd>${esc(l === 'ar' ? BRAND.company.legalNameAr : BRAND.company.legalNameEn)}</dd></div>
<div><dt>${a.founded}</dt><dd dir="ltr">${BRAND.company.foundedOn}</dd></div>
<div><dt>${a.office}</dt><dd>${esc(o.address)}<br><span class="muted">${esc(o.meeting)}</span></dd></div></dl>
<p class="actions"><a class="btn btn-gold" href="${pagePath(l, 'contact')}">${a.contactCta}</a></p></div></section>`;
  const ld = [
    orgNode(l),
    {
      '@type': 'AboutPage',
      url: absoluteUrl(pagePath(l, 'about')),
      name: a.title,
      inLanguage: l,
      publisher: { '@id': ORG },
    },
  ];
  return {
    path: pagePath(l, 'about'),
    sitemap: true,
    html: shell(l, 'about', a.title, a.desc, ld, main),
  };
}

function contact(l: Locale): Page {
  const c = COPY[l].contact,
    f = CONTACT_FORM_COPY[l],
    o = officeInfo(l);
  const lineIds = LINE_IDS as string[];
  const support = CONTACT_TOPIC_IDS.filter(t => t === 'store-support' || t === 'chat-support');
  const core = CONTACT_TOPIC_IDS.filter(
    t =>
      !(support as readonly string[]).includes(t) &&
      t !== 'other' &&
      t !== 'products' &&
      !lineIds.includes(t)
  );
  const label = (t: ContactTopicId) => CONTACT_TOPIC_LABELS[t][l];
  const opts = (ids: readonly string[]) =>
    ids.map(t => `<option value="${t}">${esc(label(t as ContactTopicId))}</option>`).join('');
  const errs = JSON.stringify(f.errors);
  const main = `<section class="page-hero"><div class="wrap"><h1>${c.h1}</h1><p class="lead">${c.lead}</p></div></section>
<section class="sec"><div class="wrap contact-grid"><div class="cf" id="form"
 data-endpoint="${CONTACT_ENDPOINT}" data-lang="${l}" data-sending="${esc(f.sending)}" data-failed="${esc(f.failed)}" data-toofast="${esc(f.tooFast)}" data-ratelimited="${esc(f.rateLimited)}" data-errors="${esc(errs)}" data-sent-h="${esc(f.sentH)}" data-sent-p="${esc(f.sentP)}">
<section class="cf-flag cf-ok" id="sent" role="status"><h3>${f.sentH}</h3><p>${f.sentP}</p></section>
<section class="cf-flag cf-bad" id="send-failed" role="alert"><p>${f.failed} <a href="mailto:${BRAND.supportEmail}" dir="ltr">${BRAND.supportEmail}</a></p></section>
<div class="cf-live" role="status" aria-live="polite"></div>
<form class="cf-form" method="post" action="${CONTACT_ENDPOINT}" lang="${l}">
<input type="hidden" name="lang" value="${l}"><input type="hidden" name="site" value="company">
<div class="cf-row"><label for="cf-name">${f.name}</label><input id="cf-name" name="name" type="text" autocomplete="name" required maxlength="${CONTACT_LIMITS.name}"></div>
<div class="cf-row"><label for="cf-company">${f.company} <span class="cf-opt">(${f.companyHint})</span></label><input id="cf-company" name="company" type="text" autocomplete="organization" maxlength="${CONTACT_LIMITS.company}"></div>
<div class="cf-row"><label for="cf-phone">${f.phone}</label><input id="cf-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" dir="ltr" required maxlength="${CONTACT_LIMITS.phone}" aria-describedby="cf-phone-hint"><p class="cf-hint" id="cf-phone-hint">${f.phoneHint}</p></div>
<div class="cf-row"><label for="cf-email">${f.email}</label><input id="cf-email" name="email" type="email" autocomplete="email" dir="ltr" required maxlength="${CONTACT_LIMITS.email}"></div>
<div class="cf-row"><label for="cf-topic">${f.topic}</label><select id="cf-topic" name="topic" required><option value="" disabled selected>${f.topicPlaceholder}</option>
<optgroup label="${f.topicSupport}">${opts(support)}</optgroup><optgroup label="${f.topicServices}">${opts([...core, ...lineIds])}</optgroup><option value="products">${label('products')}</option><option value="other">${label('other')}</option></select></div>
<div class="cf-row"><label for="cf-message">${f.message}</label><textarea id="cf-message" name="message" rows="6" required minlength="${CONTACT_LIMITS.messageMin}" maxlength="${CONTACT_LIMITS.message}"></textarea></div>
<div class="cf-hp" aria-hidden="true"><input type="text" name="${CONTACT_HONEYPOT_FIELD}" tabindex="-1" autocomplete="off"></div>
<div class="cf-row cf-consent"><input id="cf-consent" name="consent" type="checkbox" required><label for="cf-consent">${f.consentBefore}<a href="${legalUrl(l, 'privacy')}">${f.consentLink}</a>${f.consentAfter}</label></div>
<button class="btn btn-gold" type="submit">${f.submit}</button></form></div>
<aside class="contact-side"><h2>${c.emailLead}</h2><p><a href="mailto:${BRAND.supportEmail}" dir="ltr">${BRAND.supportEmail}</a></p><h2>${c.officeH}</h2><p>${esc(o.address)}</p><p class="muted">${esc(o.meeting)}</p><h2>${c.followH}</h2>${socialChips(l)}</aside></div></section>`;
  const ld = [
    orgNode(l),
    {
      '@type': 'ContactPage',
      url: absoluteUrl(pagePath(l, 'contact')),
      name: c.title,
      inLanguage: l,
      publisher: { '@id': ORG },
    },
  ];
  return {
    path: pagePath(l, 'contact'),
    sitemap: true,
    html: shell(
      l,
      'contact',
      `${c.title} | ${l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn}`,
      c.desc,
      ld,
      main,
      { script: true }
    ),
  };
}

export function notFound(l: Locale): string {
  const n = COPY[l].notFound;
  return shell(
    l,
    'home',
    n.title,
    n.title,
    [],
    `<section class="page-hero"><div class="wrap"><h1>${n.title}</h1><p class="lead">${n.p}</p><p class="actions"><a class="btn btn-gold" href="${pagePath(l, 'home')}">${n.cta}</a></p></div></section>`,
    { noindex: true }
  );
}

// pq-allow(unused-export): the only consumer is scripts/build.ts (a build entry, not scanned as source)
export function allPages(): Page[] {
  const out: Page[] = [];
  for (const l of ['ar', 'en'] as Locale[])
    out.push(home(l), servicesIndex(l), ...LINE_IDS.map(i => linePage(l, i)), about(l), contact(l));
  return out;
}
