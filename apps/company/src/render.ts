import {
  BRAND,
  FOUNDER,
  FOUNDER_TEXT,
  ORGANIZATION_ID,
  brandMarkSvg,
  legalNameLine,
  officeInfo,
  SOCIAL_SAME_AS,
  officePostalAddress,
  registerLine,
  whatsappDisplay,
  whatsappFromPage,
  whatsappUrl,
} from '@ebda/shared/brand';
import { LOCKED_PUBLIC_PLANS } from '@ebda/shared/plan-limits';
import {
  CONTACT_TOPIC_IDS,
  CONTACT_TOPIC_LABELS,
  CONTACT_HONEYPOT_FIELD,
  CONTACT_LIMITS,
  type ContactTopicId,
} from '@ebda/shared/contact-enquiry';
import { COPY } from './copy';
import { chatVisual } from './chat-visual';
import { fontPreloads } from './fonts';
import { HERO_MEDIA, filmHtml, type HeroMedia } from './hero-media';
import { HOME } from './home-copy';
import { DEMO_STORE_URL, RING_URL, productPage, storefront } from './storefront';
import { SOCIAL_ICONS } from './social-icons';
import { CONTACT_FORM_COPY } from './contact-form-copy';
import { SERVICE_LINES, SERVICE_LINE_CONTENT, type LineId } from './service-lines-content';
import { FOUNDER_LED, LINE_UI, SERVICES_PAGE } from './services-page';
import {
  CONTACT_ENDPOINT,
  SITE_URL,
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
const SERVICE_META = {
  ar: {
    marketing: [
      'التسويق والإعلان وإنتاج المحتوى',
      'خدمة تسويق وإعلان وإنتاج محتوى من ابدأ ستوديو للذكاء الاصطناعي: خطة بهدف واضح، محتوى وإعلانات، ورد على كل عميل على واتساب، وتقرير بالأرقام.',
    ],
  },
  en: {
    marketing: [
      'Marketing, advertising and content',
      'Marketing, advertising and content production from Ebda AI Studio: a plan with a clear goal, content, ads, every customer answered on WhatsApp, clear numbers.',
    ],
  },
} as const;
const LINE_IDS = SERVICE_LINES.map(l => l.id) as LineId[];
const lineName = (l: Locale, id: LineId) => {
  const x = SERVICE_LINES.find(s => s.id === id)!;
  return l === 'ar' ? x.ar : x.en;
};

/** Social links: only profiles Ebda AI Studio has (BRAND.sameAs list + the studio WhatsApp line). Bare brand glyphs, ONE row per page (the footer). */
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
/** Our WhatsApp with a ready message that names this site and page. */
const waFrom = (l: Locale, id: PageId) => whatsappFromPage(l, absoluteUrl(pagePath(l, id)));
function socialLinks(l: Locale, page: PageId): string {
  const items: { id: keyof typeof SOCIAL_ICONS; url: string }[] = [];
  for (const [host, id] of SOCIAL_HOST) {
    const url = SOCIAL_SAME_AS.find(u => new URL(u).hostname.endsWith(host));
    if (url) items.push({ id, url });
  }
  if (BRAND.contact.whatsapp) items.push({ id: 'whatsapp', url: waFrom(l, page) });
  const link = ({ id, url }: (typeof items)[number]) => {
    const ic = SOCIAL_ICONS[id];
    const label =
      l === 'ar'
        ? `${SOCIAL_NAME.ar[id]} ${BRAND.company.shortNameAr}`
        : `${BRAND.company.shortNameEn} on ${SOCIAL_NAME.en[id]}`;
    return `<a class="ebda-social-link" href="${esc(url)}" aria-label="${esc(label)}" rel="me noopener" target="_blank"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="${ic.hex}" d="${ic.path}"/></svg></a>`;
  };
  return `<nav class="ebda-social" aria-label="${l === 'ar' ? 'حساباتنا' : 'Our profiles'}">${items.map(link).join('')}</nav>`;
}

export interface Page {
  path: string;
  html: string;
  sitemap: boolean;
}

function jsonLd(data: unknown) {
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}
const ORG = ORGANIZATION_ID;
/** The site shows the founding year only, never the day (SITES-WORDS-1222). */
const FOUNDED_YEAR = BRAND.company.foundedOn.slice(0, 4);
function orgNode(l: Locale) {
  return {
    '@type': 'Organization',
    '@id': ORG,
    name: BRAND.company.shortNameEn,
    alternateName: BRAND.company.shortNameAr,
    legalName: legalNameLine(l),
    url: SITE_URL,
    logo: `${SITE_URL}/icon-512.png`,
    address: officePostalAddress(),
    foundingDate: FOUNDED_YEAR,
    founder: FOUNDER,
    sameAs: SOCIAL_SAME_AS,
    email: BRAND.supportEmail,
    // STUDIO-SERVICES-1: the studio offers software (online stores included), AI (training and advice included) and marketing, nothing else.
    makesOffer: [
      ['Software, including online stores', `${pagePath('en', 'services')}#software`],
      [
        'Artificial intelligence, including training and advice',
        `${pagePath('en', 'services')}#ai`,
      ],
      [lineName('en', 'marketing'), pagePath('en', 'marketing')],
    ].map(([name, path]) => ({
      '@type': 'Offer',
      itemOffered: { '@type': 'Service', name, url: absoluteUrl(path) },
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
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn)}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${self}"><meta property="og:locale" content="${l === 'ar' ? 'ar_EG' : 'en_US'}"><meta property="og:image" content="${SITE_URL}/og.png"><meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="${BRAND.colors.night}"><link rel="icon" href="/icon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
${fontPreloads(l)}<link rel="stylesheet" href="/site.css">
${jsonLd({ '@context': 'https://schema.org', '@graph': ld })}</head>`;
}

function header(l: Locale, id: PageId) {
  const c = COPY[l];
  const other: Locale = l === 'ar' ? 'en' : 'ar';
  const cur = (ids: PageId[]) => (ids.includes(id) ? ' aria-current="page"' : '');
  const links = `<li><a href="${pagePath(l, 'home')}#products">${c.nav.products}</a></li>
<li><a href="${pagePath(l, 'services')}"${cur(['services', 'marketing'])}>${c.nav.services}</a></li>
<li><a href="${pagePath(l, 'about')}"${cur(['about'])}>${c.nav.about}</a></li>`;
  const lang = `<a class="lang" href="${pagePath(other, id)}" hreflang="${other}" lang="${other}">${c.langLabel}</a>`;
  return `<header class="bar"><div class="wrap bar-in">
<a class="brand" href="${pagePath(l, 'home')}"${id === 'home' ? ' aria-current="page"' : ''}>${brandMarkSvg({ size: 30 })}<span>${esc(l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn)}</span></a>
<nav class="nav" aria-label="${l === 'ar' ? 'صفحات الموقع' : 'Site pages'}"><ul>${links}</ul></nav>
<div class="bar-end">${lang}<a class="btn ${id === 'home' ? 'btn-quiet' : 'btn-gold'} btn-sm" href="${pagePath(l, 'contact')}"${cur(['contact'])}>${c.nav.contact}</a>
<details class="menu"><summary><span class="vh">${c.menu}</span><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><path d="M4 7h16M4 12h16M4 17h16"/></svg></summary>
<nav aria-label="${c.menu}"><ul>${links}<li><a href="${pagePath(l, 'contact')}">${c.nav.contact}</a></li><li>${lang}</li></ul></nav></details></div>
</div></header>`;
}

function footer(l: Locale, page: PageId) {
  const c = COPY[l].footer;
  const nav = COPY[l].nav;
  const col = (h: string, items: [string, string][]) =>
    `<div><h2>${h}</h2><ul>${items.map(([t, u]) => `<li><a href="${u}">${esc(t)}</a></li>`).join('')}</ul></div>`;
  const year = new Date().getUTCFullYear();
  return `<footer class="foot"><div class="wrap foot-in">
<div class="foot-brand"><p class="foot-name">${esc(l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn)}</p><p>${c.tag}</p><p><a href="mailto:${BRAND.supportEmail}" dir="ltr">${BRAND.supportEmail}</a></p>${socialLinks(l, page)}</div>
${col(c.studio, [
  [nav.about, pagePath(l, 'about')],
  [nav.contact, pagePath(l, 'contact')],
])}
${col(c.products, [
  [l === 'ar' ? BRAND.product.nameAr : BRAND.product.nameEn, storePageUrl(l)],
  [
    `${l === 'ar' ? BRAND.productWhatsapp.nameAr : BRAND.productWhatsapp.nameEn} (${HOME[l].chatSoon})`,
    chatPageUrl(l),
  ],
])}
${col(c.services, [[nav.services, pagePath(l, 'services')], ...LINE_IDS.filter(i => i === 'marketing').map(i => [lineName(l, i), pagePath(l, i as PageId)] as [string, string])])}
${col(c.legal, [
  [c.legalNotice, legalUrl(l, 'legal')],
  [c.privacy, legalUrl(l, 'privacy')],
  [c.terms, legalUrl(l, 'terms')],
])}
</div><div class="wrap foot-base"><p>© ${year} ${esc(l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn)}. ${c.rights}.</p></div></footer>`;
}

function shell(
  l: Locale,
  id: PageId,
  title: string,
  desc: string,
  ld: unknown[],
  main: string,
  opts: { script?: boolean; scripts?: string[]; css?: string[]; noindex?: boolean } = {}
) {
  const links = (opts.css ?? []).map(href => `<link rel="stylesheet" href="${href}">`).join('');
  return `<!doctype html><html lang="${l}" dir="${l === 'ar' ? 'rtl' : 'ltr'}">${head(l, id, title, desc, ld, opts.noindex).replace('</head>', `${links}</head>`)}<body>
<a class="skip" href="#main">${COPY[l].skip}</a>${header(l, id)}<main id="main">${main}</main>${footer(l, id)}${opts.script ? '<script src="/contact.js" defer></script>' : ''}<script src="/menu.js" defer></script>${(opts.scripts ?? []).map(src => `<script src="${src}" defer></script>`).join('')}</body></html>`;
}

/** The lowest monthly Ebda Store price ("1,490"), from the plan catalogue. */
const STORE_FROM = (
  Math.min(...LOCKED_PUBLIC_PLANS.flatMap(p => p.priceMonthlyMinor || [])) / 100
).toLocaleString('en-US');

/** Home, for a business owner: what we do for you, what it looks like, how to start. No builders' words (home-copy.ts). */
export function home(l: Locale, media: HeroMedia = HERO_MEDIA): Page {
  const h = HOME[l];
  const office = officeInfo(l);
  const film = media.kind === 'film'; // film: the headline takes its dark half; otherwise the hero is type only. The demo store is in the Ebda Store section either way
  const demoShow = `<figure class="show"><figcaption><span>${esc(h.demo)}. ${esc(h.demoPhotos)}</span><a href="${DEMO_STORE_URL[l]}" target="_blank" rel="noopener">${esc(h.demoOpen)}</a></figcaption>${storefront(l, false)}</figure>`;
  const ringShow = `<figure class="show"><figcaption><span>${esc(h.storeCap)} ${esc(h.demoPhotos)}</span><a href="${RING_URL[l]}" target="_blank" rel="noopener">${esc(h.demoOpen)}</a></figcaption>${productPage(l)}</figure>`;
  const offerUrl: Record<keyof typeof h.offer, string> = {
    store: storePageUrl(l),
    software: `${pagePath(l, 'services')}#software`,
    ai: `${pagePath(l, 'services')}#ai`,
    training: `${pagePath(l, 'services')}#training`,
    marketing: pagePath(l, 'marketing'),
  };
  const result = (x: { after: string; body: string }) =>
    `<div class="case-after"><p class="case-result">${esc(x.after)}</p><p>${esc(x.body)}</p></div>`;
  const main = `
<section class="hero-home hero-night ${film ? 'hero-film' : 'ebda-hero-type'}">${media.kind === 'film' ? filmHtml(media, h.film) : ''}<div class="wrap"><h1>${esc(h.h1)}</h1>
<div class="hero-say"><p>${esc(h.lead)}</p><a class="btn btn-gold" href="#contact">${esc(h.cta)}</a></div></div>
</section>
<section class="cases" id="work"><div class="wrap"><h2>${esc(h.casesH)}</h2>
<article class="case case-orders"><div class="case-before"><h3>${esc(h.orders.before)}</h3><ul class="msgs">${h.orders.messages.map(m => `<li>${esc(m)}</li>`).join('')}</ul></div>${result(h.orders)}</article>
<article class="case case-paper"><div class="case-before"><h3>${esc(h.paper.before)}</h3><ul class="struck">${h.paper.items.map(m => `<li><s>${esc(m)}</s></li>`).join('')}</ul></div>${result(h.paper)}</article>
<article class="case case-repeat"><div class="case-before"><h3>${esc(h.repeat.before)}</h3><div class="again"><p>${esc(h.repeat.line)}</p>${`<p aria-hidden="true">${esc(h.repeat.line)}</p>`.repeat(4)}</div></div>${result(h.repeat)}</article>
</div></section>
<section class="offer" id="services"><div class="wrap"><h2>${esc(h.offerH)}</h2>
<p class="offer-which">${esc(h.which.store(STORE_FROM))} <a class="link-arrow" href="${storePageUrl(l)}">${esc(h.storeLink)}</a></p>
<p class="offer-which">${esc(h.which.software)} <a class="link-arrow" href="${pagePath(l, 'contact')}">${esc(h.which.tell)}</a></p>
<ul class="ebda-rules">${(Object.keys(offerUrl) as (keyof typeof offerUrl)[])
    .map(k => {
      const o = h.offer[k];
      return `<li><h3><a href="${offerUrl[k]}">${esc(o.t)}</a></h3><div><p>${esc(o.d)}</p>${k === 'store' ? `<p class="ebda-rules-ex"><a href="${DEMO_STORE_URL[l]}" target="_blank" rel="noopener">${esc(h.demo)}</a></p>` : ''}</div></li>`;
    })
    .join('')}</ul></div></section>
<section class="products night ebda-sec-large ebda-tech" id="products">
<div class="wrap product-say"><p>${esc(h.workH)}</p></div>
<article class="product"><div class="wrap product-say"><h2>${esc(h.storeH)}</h2><p>${esc(h.storeP)}</p><p><a class="link-arrow" href="${storePageUrl(l)}">${esc(h.storeLink)}</a></p></div>${demoShow}${ringShow}</article>
<article class="product" id="chat"><div class="wrap product-say"><p class="soon">${esc(h.chatSoon)}</p><h2>${esc(h.chatH)}</h2><p>${esc(h.chatP)}</p></div>
<figure class="show"><figcaption><span>${esc(h.chatCap)}</span></figcaption>${chatVisual(l)}</figure>
<div class="wrap"><ul class="ebda-rules">${h.chat.map(([t, d]) => `<li><h3>${esc(t)}</h3><p>${esc(d)}</p></li>`).join('')}</ul>
<p class="chat-go"><a class="btn btn-line" href="${pagePath(l, 'contact')}?topic=want-chat#form">${esc(h.chatCta)}</a><a class="link-arrow" href="${chatPageUrl(l)}">${esc(h.chatLink)}</a></p></div></article></section>
<section class="steps-home ebda-sec-large"><div class="wrap"><h2>${esc(h.stepsH)}</h2>
<ol class="ebda-rules">${h.steps.map(([t, d]) => `<li><h3>${esc(t)}</h3><p>${esc(d)}</p></li>`).join('')}</ol>
<p class="steps-ai">${esc(h.ai)}</p></div></section>
<section class="contact-home ebda-sec-large ebda-band-tint" id="contact"><div class="wrap"><h2>${esc(h.contactH)}</h2><p class="contact-p">${esc(h.contactP)}</p>
<div class="ways"><div class="way-main"><h3>${esc(h.whatsapp)}</h3><p><a href="${esc(waFrom(l, 'home'))}" target="_blank" rel="noopener" dir="ltr">${esc(whatsappDisplay())}</a></p></div>
<div><h3>${esc(h.write)}</h3><p><a href="${pagePath(l, 'contact')}">${esc(h.writeLink)}</a></p><p><a href="mailto:${BRAND.supportEmail}" dir="ltr">${BRAND.supportEmail}</a></p></div>
<div><h3>${esc(h.officeH)}</h3><p>${esc(h.officeP)}</p><p><a href="${esc(office.mapUrl)}" target="_blank" rel="noopener">${esc(office.address)}</a></p></div></div></div></section>`;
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
    html: shell(l, 'home', h.title, h.desc, ld, main, {
      scripts: ['/hero-tone.js', ...(film ? ['/hero-film.js'] : [])],
      css: ['/home.css', '/tech.css'],
    }),
  };
}

/** Services index */
function servicesIndex(l: Locale): Page {
  const p = SERVICES_PAGE[l];
  // one contact button per service, opening the form with that topic chosen (topic ids = service ids)
  const ask = (id: string) =>
    `<a class="btn btn-sm row-ask" href="${pagePath(l, 'contact')}?topic=${id}#form">${esc(p.ask)}</a>`;
  const row = (id: string, t: string, d: string) =>
    `<li id="${id}"><span class="row-t">${esc(t)}</span><span class="row-d">${esc(d)}</span>${ask(id)}</li>`;
  const core = BRAND.services
    .map(s => {
      const d = l === 'ar' ? s.benefitAr : s.benefitEn;
      return row(s.id, l === 'ar' ? s.ar : s.en, s.id === 'software' ? `${d} ${p.storeNote}` : d);
    })
    .join('');
  const lines = LINE_IDS.map(id => {
    const x = SERVICE_LINE_CONTENT[id][l];
    return `<li><a href="${pagePath(l, id as PageId)}"><span class="row-t">${esc(lineName(l, id))}<span class="row-go" aria-hidden="true">→</span></span><span class="row-d">${esc(x.summary)}</span></a>${ask(id)}</li>`;
  }).join('');
  const main = `<section class="page-hero"><div class="wrap"><h1>${esc(p.h1)}</h1><p class="lead">${esc(p.lead)}</p></div></section>
<section class="sec"><div class="wrap"><h2>${p.coreH}</h2><p class="sub">${esc(FOUNDER_LED[l])}</p><ul class="rows rows-static">${core}</ul><p class="sub"><a class="link-arrow" href="${storePageUrl(l)}">${esc(p.storeLink)}</a></p></div></section>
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

/** The marketing page: the home's own type and ruled list (hero, what we do, how we work, four questions, one button). No photos. Copy in service-lines-content.ts. */
function linePage(l: Locale, id: LineId): Page {
  const c = SERVICE_LINE_CONTENT[id][l],
    u = LINE_UI[l];
  const name = lineName(l, id);
  const [metaTitle, metaDesc] = SERVICE_META[l][id];
  const contactHref = `${pagePath(l, 'contact')}?topic=${id}#form`;
  const line = SERVICE_LINES.find(s => s.id === id)!;
  const url = absoluteUrl(pagePath(l, id as PageId));
  const main = `<section class="hero-home hero-night ebda-hero-type"><div class="wrap"><h1>${esc(c.hero.h1)}</h1>
<div class="hero-say"><p>${esc(c.hero.lead)}</p></div></div></section>
<section class="offer"><div class="wrap"><h2>${u.whatH}</h2>
<ul class="ebda-rules">${c.items.map(i => `<li><h3>${esc(i.t)}</h3><div><p>${esc(i.d)}</p></div></li>`).join('')}</ul></div></section>
<section class="steps-home ebda-sec-large"><div class="wrap"><h2>${esc(c.how.h)}</h2>
<ol class="ebda-rules">${c.how.steps.map(s => `<li><h3>${esc(s.t)}</h3><p>${esc(s.d)}</p></li>`).join('')}</ol></div></section>
<section class="sec"><div class="wrap faq"><div><h2>${u.faqH}</h2></div><div>${c.faq.map(f => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('')}</div></div></section>
<section class="contact-home ebda-sec-large ebda-band-tint"><div class="wrap"><h2>${esc(c.closer.h)}</h2><p class="contact-p">${esc(c.closer.p)}</p>
<p class="actions"><a class="btn btn-gold" href="${contactHref}">${esc(c.closer.cta)}</a></p></div></section>`;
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
      serviceType: c.summary,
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
      main,
      { scripts: ['/hero-tone.js'], css: ['/home.css', '/tech.css'] }
    ),
  };
}

function about(l: Locale): Page {
  const c = COPY[l],
    a = c.about,
    who = FOUNDER_TEXT[l],
    o = officeInfo(l);
  const main = `<section class="page-hero"><div class="wrap"><h1>${esc(a.h1)}</h1><p class="lead">${esc(a.lead)}</p></div></section>
<section class="sec" data-founder><div class="wrap founder"><picture><source type="image/avif" srcset="/founder/founder-640.avif"><source type="image/webp" srcset="/founder/founder-640.webp"><img src="/founder/founder-640.jpg" alt="${esc(who.alt)}" width="640" height="800" decoding="async"></picture><div><h2>${esc(who.name)}</h2><p class="sub">${esc(who.role)}</p><p class="sub">${esc(who.text)}</p>
<p class="actions"><a class="btn btn-gold" href="${esc(whatsappUrl(l === 'ar' ? 'أهلًا، عندي سؤال. (من صفحة عن الاستوديو)' : 'Hi, I have a question. (from the company about page)'))}" target="_blank" rel="noopener">${esc(who.link)}</a></p></div></div></section>
<section class="sec"><div class="wrap"><h2>${a.doH}</h2><p class="sub">${esc(FOUNDER_LED[l])}</p><ul class="rows rows-static">${BRAND.services.map(s => `<li><span class="row-t">${esc(l === 'ar' ? s.ar : s.en)}</span><span class="row-d">${esc(l === 'ar' ? s.benefitAr : s.benefitEn)}</span></li>`).join('')}
${LINE_IDS.map(id => `<li><span class="row-t">${esc(lineName(l, id))}</span><span class="row-d">${esc(SERVICE_LINE_CONTENT[id][l].summary)}</span></li>`).join('')}
<li><span class="row-t">${a.productsH}</span><span class="row-d">${esc(a.productsP)}</span></li></ul></div></section>
<section class="sec"><div class="wrap"><h2>${a.storyH}</h2>${a.story.map(t => `<p class="sub">${esc(t)}</p>`).join('')}<p class="sub"><span lang="ar">${esc(a.storyClose)}</span>${a.storyGloss ? ` ${esc(a.storyGloss)}` : ''}</p></div></section>
<section class="sec"><div class="wrap"><h2>${a.howH}</h2><ul class="rows rows-static">${a.how.map(i => `<li><span class="row-t">${esc(i.t)}</span><span class="row-d">${esc(i.d)}</span></li>`).join('')}</ul></div></section>
<section class="sec sec-tint"><div class="wrap"><h2>${a.factsH}</h2><dl class="kv">
<div><dt>${a.legal}</dt><dd>${esc(legalNameLine(l))}<br><span class="muted">${esc(registerLine(l))}</span></dd></div>
<div><dt>${a.founded}</dt><dd>${FOUNDED_YEAR}</dd></div>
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
  const dropped = ['design', 'events']; // STUDIO-SERVICES-1: still valid in the shared enquiry contract, not offered here
  const support = CONTACT_TOPIC_IDS.filter(t => t === 'store-support' || t === 'chat-support');
  const buying = CONTACT_TOPIC_IDS.filter(t => t === 'open-store' || t === 'want-chat');
  const core = CONTACT_TOPIC_IDS.filter(
    t =>
      !(buying as readonly string[]).includes(t) &&
      !(support as readonly string[]).includes(t) &&
      t !== 'other' &&
      t !== 'products' &&
      !dropped.includes(t) &&
      !lineIds.includes(t)
  );
  const label = (t: ContactTopicId) => CONTACT_TOPIC_LABELS[t][l];
  const opts = (ids: readonly string[]) =>
    ids.map(t => `<option value="${t}">${esc(label(t as ContactTopicId))}</option>`).join('');
  const errs = JSON.stringify(f.errors);
  const main = `<section class="page-hero"><div class="wrap"><h1>${c.h1}</h1><p class="lead">${c.lead}</p></div></section>
<section class="sec sec-form"><div class="wrap contact-grid"><div class="cf" id="form"
 data-endpoint="${CONTACT_ENDPOINT}" data-lang="${l}" data-sending="${esc(f.sending)}" data-failed="${esc(f.failed)}" data-toofast="${esc(f.tooFast)}" data-ratelimited="${esc(f.rateLimited)}" data-errors="${esc(errs)}" data-sent-h="${esc(f.sentH)}" data-sent-p="${esc(f.sentP)}">
<section class="cf-flag cf-ok" id="sent" role="status"><h2>${f.sentH}</h2><p>${f.sentP}</p></section>
<section class="cf-flag cf-bad" id="send-failed" role="alert"><p>${f.failed} <a href="mailto:${BRAND.supportEmail}" dir="ltr">${BRAND.supportEmail}</a></p></section>
<div class="cf-live" role="status" aria-live="polite"></div>
<form class="cf-form" method="post" action="${CONTACT_ENDPOINT}" lang="${l}">
<input type="hidden" name="lang" value="${l}"><input type="hidden" name="site" value="company">
<div class="cf-row"><label for="cf-name">${f.name}</label><input id="cf-name" name="name" type="text" autocomplete="name" required maxlength="${CONTACT_LIMITS.name}"></div>
<div class="cf-row"><label for="cf-company">${f.company} <span class="cf-opt">(${f.companyHint})</span></label><input id="cf-company" name="company" type="text" autocomplete="organization" maxlength="${CONTACT_LIMITS.company}"></div>
<div class="cf-row"><label for="cf-phone">${f.phone}</label><input id="cf-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" dir="ltr" required maxlength="${CONTACT_LIMITS.phone}" aria-describedby="cf-phone-hint"><p class="cf-hint" id="cf-phone-hint">${f.phoneHint}</p></div>
<div class="cf-row"><label for="cf-email">${f.email}</label><input id="cf-email" name="email" type="email" autocomplete="email" dir="ltr" required maxlength="${CONTACT_LIMITS.email}"></div>
<div class="cf-row"><label for="cf-topic">${f.topic}</label><select id="cf-topic" name="topic" required><option value="" disabled selected>${f.topicPlaceholder}</option>
${opts(buying)}<optgroup label="${f.topicSupport}">${opts(support)}</optgroup><optgroup label="${f.topicServices}">${opts([...core, ...lineIds])}</optgroup><option value="products">${label('products')}</option><option value="other">${label('other')}</option></select></div>
<div class="cf-row"><label for="cf-message">${f.message}</label><textarea id="cf-message" name="message" rows="6" required minlength="${CONTACT_LIMITS.messageMin}" maxlength="${CONTACT_LIMITS.message}"></textarea></div>
<div class="cf-hp" aria-hidden="true"><input type="text" name="${CONTACT_HONEYPOT_FIELD}" tabindex="-1" autocomplete="off"></div>
<div class="cf-row cf-consent"><input id="cf-consent" name="consent" type="checkbox" required><label for="cf-consent">${f.consentBefore}<a href="${legalUrl(l, 'privacy')}">${f.consentLink}</a>${f.consentAfter}</label></div>
<button class="btn btn-gold" type="submit">${f.submit}</button><p class="cf-reply">${f.replyNote}</p></form></div>
<aside class="contact-side"><h2>${c.whatsappH}</h2><p><a href="${esc(waFrom(l, 'contact'))}" dir="ltr" rel="noopener" target="_blank">${esc(BRAND.contact.whatsapp)}</a></p><h2>${c.emailLead}</h2><p><a href="mailto:${BRAND.supportEmail}" dir="ltr">${BRAND.supportEmail}</a></p><h2>${c.officeH}</h2><p>${esc(o.address)}</p><p class="muted">${esc(o.meeting)}</p></aside></div></section>`;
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
    `${n.title} | ${l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn}`,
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
