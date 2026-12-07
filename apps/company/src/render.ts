import {
  BRAND,
  brandMarkSvg,
  officeInfo,
  SOCIAL_SAME_AS,
  officePostalAddress,
  whatsappDisplay,
  whatsappUrl,
} from '@ebda/shared/brand';
import {
  CONTACT_TOPIC_IDS,
  CONTACT_TOPIC_LABELS,
  CONTACT_HONEYPOT_FIELD,
  CONTACT_LIMITS,
  type ContactTopicId,
} from '@ebda/shared/contact-enquiry';
import { readFileSync } from 'node:fs';
import { COPY } from './copy';
import { chatVisual } from './chat-visual';
import { HERO_MEDIA, filmHtml, type HeroMedia } from './hero-media';
import { HOME } from './home-copy';
import { DEMO_STORE_URL, RING_URL, productPage, storefront } from './storefront';
import { SOCIAL_ICONS } from './social-icons';
import { CONTACT_FORM_COPY } from './contact-form-copy';
import { SERVICE_LINES, SERVICE_LINE_CONTENT, type LineId } from './service-lines-content';
import { LINE_UI, SERVICES_PAGE } from './services-page';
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

/** The checked-in work record (scripts/build-record.mjs). */
const RECORD: unknown = JSON.parse(readFileSync(new URL('./record.json', import.meta.url), 'utf8'));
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
function socialLinks(l: Locale): string {
  const items: { id: keyof typeof SOCIAL_ICONS; url: string }[] = [];
  for (const [host, id] of SOCIAL_HOST) {
    const url = SOCIAL_SAME_AS.find(u => new URL(u).hostname.endsWith(host));
    if (url) items.push({ id, url });
  }
  if (BRAND.contact.whatsapp) items.push({ id: 'whatsapp', url: whatsappUrl() });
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

function footer(l: Locale) {
  const c = COPY[l].footer;
  const nav = COPY[l].nav;
  const col = (h: string, items: [string, string][]) =>
    `<div><h2>${h}</h2><ul>${items.map(([t, u]) => `<li><a href="${u}">${esc(t)}</a></li>`).join('')}</ul></div>`;
  const year = new Date().getUTCFullYear();
  return `<footer class="foot"><div class="wrap foot-in">
<div class="foot-brand"><p class="foot-name">${esc(l === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn)}</p><p>${c.tag}</p><p><a href="mailto:${BRAND.supportEmail}" dir="ltr">${BRAND.supportEmail}</a></p>${socialLinks(l)}</div>
${col(c.studio, [
  [nav.about, pagePath(l, 'about')],
  [nav.contact, pagePath(l, 'contact')],
])}
${col(c.products, [
  [l === 'ar' ? BRAND.product.nameAr : BRAND.product.nameEn, storePageUrl(l)],
  [l === 'ar' ? BRAND.productWhatsapp.nameAr : BRAND.productWhatsapp.nameEn, chatPageUrl(l)],
])}
${col(c.services, [[nav.services, pagePath(l, 'services')], ...LINE_IDS.filter(i => i === 'marketing').map(i => [lineName(l, i), pagePath(l, i as PageId)] as [string, string])])}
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
  opts: { script?: boolean; scripts?: string[]; css?: string[]; noindex?: boolean } = {}
) {
  const links = (opts.css ?? []).map(href => `<link rel="stylesheet" href="${href}">`).join('');
  return `<!doctype html><html lang="${l}" dir="${l === 'ar' ? 'rtl' : 'ltr'}">${head(l, id, title, desc, ld, opts.noindex).replace('</head>', `${links}</head>`)}<body>
<a class="skip" href="#main">${COPY[l].skip}</a>${header(l, id)}<main id="main">${main}</main>${footer(l)}${opts.script ? '<script src="/contact.js" defer></script>' : ''}${(opts.scripts ?? []).map(src => `<script src="${src}" defer></script>`).join('')}</body></html>`;
}

const ph = (name: string, alt: string, l: Locale, hero = false, sizes?: string) => {
  const w = hero ? 832 : 1216,
    h = hero ? 1040 : 832;
  return `<figure class="ph${hero ? ' ph-hero' : ''}"><img src="/services/${name}-640.webp" srcset="/services/${name}-640.webp 640w, /services/${name}-${w}.webp ${w}w" sizes="${sizes ?? (hero ? '(min-width: 900px) 40vw, 92vw' : '(min-width: 900px) 50vw, 92vw')}" width="${w}" height="${h}" alt="${esc(alt)}"${hero ? ' fetchpriority="high"' : ' loading="lazy" decoding="async"'}><figcaption>${LINE_UI[l].illustrative}</figcaption></figure>`;
};

/** The /how-we-build page is a real work record: one merged pull request of the public repo, its true timeline drawn to scale. The data is apps/company/src/record.json (built by
 *  scripts/build-record.mjs from GitHub, dated); the page calls no API. Segment widths and tick positions are classes in record.css (generated at build, the CSP forbids inline styles). */
type RecEvent = {
  kind: keyof (typeof COPY)['ar']['how']['record']['ev'];
  at: string;
  seconds?: number;
  ref?: string;
  url: string;
  warnings?: number;
  info?: number;
  critical?: number;
};
const REC = RECORD as unknown as {
  generatedAt: string;
  pr: {
    number: number;
    url: string;
    additions: number;
    deletions: number;
    files: number;
    commits: number;
  };
  events: RecEvent[];
  phases: { id: string; from: number; to: number }[];
  totalSeconds: number;
  numbers: { merged30: { value: number }; testFiles: { value: number } };
};
const unit = (l: Locale, n: number, f: readonly [string, string, string, string]) =>
  l === 'en'
    ? f[n === 1 ? 0 : 3]
    : n === 1
      ? f[0]
      : n === 2
        ? f[1]
        : n >= 3 && n <= 10
          ? f[2]
          : f[3];
const HOUR = ['ساعة', 'ساعتين', 'ساعات', 'ساعة'] as const;
const MIN = ['دقيقة', 'دقيقتين', 'دقايق', 'دقيقة'] as const;
const SEC = ['ثانية', 'ثانيتين', 'ثواني', 'ثانية'] as const;
// pq-allow(unused-export): read by tests/unit/company-site.test.ts
export function fmtDuration(l: Locale, total: number): string {
  const s = Math.round(total);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (l === 'en') return h ? `${h} h ${m} min` : m >= 10 ? `${m} min` : `${m} min ${r} s`;
  if (h) return `${h} ${unit(l, h, HOUR)}${m ? ` و${m} ${unit(l, m, MIN)}` : ''}`;
  return m >= 10 || !r
    ? `${m} ${unit(l, m, MIN)}`
    : `${m} ${unit(l, m, MIN)} و${r} ${unit(l, r, SEC)}`;
}
const clock = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
const dayOf = (l: Locale, iso: string) =>
  new Intl.DateTimeFormat(l === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
    timeZone: 'Africa/Cairo',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(iso));
const elapsed = (iso: string) => {
  const s = Math.round((new Date(iso).getTime() - new Date(REC.events[0].at).getTime()) / 1000);
  return `+${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
};
const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));

function record(l: Locale): string {
  const r = COPY[l].how.record;
  const L = (s: string) => `<bdi dir="ltr">${esc(s)}</bdi>`;
  const first = REC.events[0].at;
  const last = REC.events[REC.events.length - 1].at;
  const meta = fill(r.meta, {
    add: REC.pr.additions,
    del: REC.pr.deletions,
    files: REC.pr.files,
    commits: REC.pr.commits,
  });
  const segs = REC.phases.map(p => `<span class="seg seg-${p.id}"></span>`).join('');
  const ticks = REC.events
    .map((_, i) => `<span class="tk tk-${i + 1} lv${i % 3}">${i + 1}</span>`)
    .join('');
  const rows = REC.events
    .map((e, i) => {
      const text = fill(r.ev[e.kind], {
        dur: e.seconds === undefined ? '' : fmtDuration(l, e.seconds),
        warn: e.warnings ?? 0,
        info: e.info ?? 0,
        crit: e.critical ?? 0,
      });
      const ref = e.ref ? esc(e.ref) : '↗';
      return `<tr${e.kind === 'live' ? ' class="is-live"' : ''}><td class="c-n">${i + 1}</td><td class="c-t">${L(clock(e.at))}</td><td class="c-p">${L(elapsed(e.at))}</td><td class="c-w">${esc(text)}</td><td class="c-r"><a href="${esc(e.url)}" rel="noopener">${e.ref ? L(ref) : `<span class="vh">${esc(r.cols.ref)}</span><span aria-hidden="true">↗</span>`}</a></td></tr>`;
    })
    .join('');
  const num = (n: number) => `<b>${L(n.toLocaleString('en-US'))}</b>`;
  const readout = [
    fill(esc(r.readout.live), { dur: `<b>${esc(fmtDuration(l, REC.totalSeconds))}</b>` }),
    fill(esc(r.readout.merged), { n: num(REC.numbers.merged30.value) }),
    fill(esc(r.readout.tests), { n: num(REC.numbers.testFiles.value) }),
  ]
    .map(x => `<span>${x}</span>`)
    .join(' ');
  return `<section class="rec" aria-labelledby="rec-h"><p class="rec-label">${esc(r.label)} · ${esc(dayOf(l, first))}</p>
<h2 id="rec-h">${esc(r.title)}</h2>
<p class="rec-meta"><a href="${esc(REC.pr.url)}" rel="noopener">${L('PR #' + REC.pr.number)}</a> · ${esc(meta)}</p>
<div class="axis" role="img" aria-label="${esc(r.axis)}"><div class="axis-bar">${segs}</div><div class="axis-ticks" aria-hidden="true">${ticks}</div><div class="axis-ends" aria-hidden="true"><span>${L(clock(first))}</span><span>${L(clock(last))}</span></div><div class="rec-curtain" aria-hidden="true"></div></div>
<table class="log"><caption class="vh">${esc(r.title)}</caption><thead><tr><th class="c-n"><span class="vh">#</span></th><th class="c-t">${esc(r.cols.at)}</th><th class="c-p">${esc(r.cols.plus)}</th><th class="c-w">${esc(r.cols.what)}</th><th class="c-r">${esc(r.cols.ref)}</th></tr></thead><tbody>
<tr class="is-decision"><td class="c-n"></td><td class="c-t" colspan="2">${esc(r.decisionTag)}</td><td class="c-w">${esc(r.decision)}</td><td class="c-r">${esc(r.decisionRef)}</td></tr>${rows}</tbody></table>
<p class="readout">${readout}</p>
<p class="rec-foot">${esc(fill(r.source, { date: dayOf(l, REC.generatedAt) }))} ${esc(r.human)}</p></section>`;
}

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
<section class="hero-home hero-night ${film ? 'hero-film' : 'hero-type'}">${media.kind === 'film' ? filmHtml(media, h.film) : ''}<div class="wrap"><h1>${esc(h.h1)}</h1>
<div class="hero-say"><p>${esc(h.lead)}</p><a class="btn btn-gold" href="#contact">${esc(h.cta)}</a></div></div>
</section>
<section class="cases" id="work"><div class="wrap"><h2>${esc(h.casesH)}</h2>
<article class="case case-orders"><div class="case-before"><h3>${esc(h.orders.before)}</h3><ul class="msgs">${h.orders.messages.map(m => `<li>${esc(m)}</li>`).join('')}</ul></div>${result(h.orders)}</article>
<article class="case case-paper"><div class="case-before"><h3>${esc(h.paper.before)}</h3><ul class="struck">${h.paper.items.map(m => `<li><s>${esc(m)}</s></li>`).join('')}</ul></div>${result(h.paper)}</article>
<article class="case case-repeat"><div class="case-before"><h3>${esc(h.repeat.before)}</h3><div class="again"><p>${esc(h.repeat.line)}</p>${`<p aria-hidden="true">${esc(h.repeat.line)}</p>`.repeat(4)}</div></div>${result(h.repeat)}</article>
</div></section>
<section class="offer" id="services"><div class="wrap"><h2>${esc(h.offerH)}</h2>
<ul>${(Object.keys(offerUrl) as (keyof typeof offerUrl)[])
    .map(k => {
      const o = h.offer[k];
      return `<li><h3><a href="${offerUrl[k]}">${esc(o.t)}</a></h3><div><p>${esc(o.d)}</p><p class="offer-ex">${esc(h.example)} ${esc(o.ex)}</p></div></li>`;
    })
    .join('')}</ul></div></section>
<section class="products night" id="products">
<article class="product"><div class="wrap product-say"><h2>${esc(h.storeH)}</h2><p>${esc(h.storeP)}</p><p><a class="link-arrow" href="${storePageUrl(l)}">${esc(h.storeLink)}</a></p></div>${demoShow}${ringShow}</article>
<article class="product" id="chat"><div class="wrap product-say"><h2>${esc(h.chatH)}</h2><p>${esc(h.chatP)}</p></div>
<figure class="show"><figcaption><span>${esc(h.chatCap)}</span></figcaption>${chatVisual(l)}</figure>
<div class="wrap"><ul class="chat-does">${h.chat.map(([t, d]) => `<li><h3>${esc(t)}</h3><p>${esc(d)}</p></li>`).join('')}</ul>
<p class="chat-go"><a class="btn btn-line" href="${pagePath(l, 'contact')}?topic=chat-support#form">${esc(h.chatCta)}</a><a class="link-arrow" href="${chatPageUrl(l)}">${esc(h.chatLink)}</a></p></div></article></section>
<section class="steps-home"><div class="wrap"><h2>${esc(h.stepsH)}</h2>
<ol>${h.steps.map(([t, d]) => `<li><h3>${esc(t)}</h3><p>${esc(d)}</p></li>`).join('')}</ol>
<p class="steps-ai">${esc(h.ai)}</p><p class="steps-how"><a href="${pagePath(l, 'how')}">${esc(h.how)}</a></p></div></section>
<section class="contact-home" id="contact"><div class="wrap"><h2>${esc(h.contactH)}</h2><p class="contact-p">${esc(h.contactP)}</p>
<div class="ways"><div class="way-main"><h3>${esc(h.whatsapp)}</h3><p><a href="${esc(whatsappUrl())}" target="_blank" rel="noopener" dir="ltr">${esc(whatsappDisplay())}</a></p></div>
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
      css: ['/home.css'],
    }),
  };
}

/** /how-we-build: the work record, for technical visitors. One small line on the home links here; it is not in the menu. */
function how(l: Locale): Page {
  const h = COPY[l].how;
  const main = `<section class="hero hero-night"><div class="wrap"><h1>${esc(h.h1)}</h1><p class="lead">${esc(h.lead)}</p></div><div class="wrap bleed">${record(l)}</div></section>`;
  const ld = [
    orgNode(l),
    {
      '@type': 'WebPage',
      url: absoluteUrl(pagePath(l, 'how')),
      name: h.h1,
      inLanguage: l,
      isPartOf: { '@id': `${SITE_URL}/#website` },
      publisher: { '@id': ORG },
    },
  ];
  return {
    path: pagePath(l, 'how'),
    sitemap: true,
    html: shell(l, 'how', h.title, h.desc, ld, main, {
      scripts: ['/hero-tone.js'],
      css: ['/record.css'],
    }),
  };
}

/** Services index */
function servicesIndex(l: Locale): Page {
  const p = SERVICES_PAGE[l];
  const row = (id: string, t: string, d: string) =>
    `<li id="${id}"><span class="row-t">${esc(t)}</span><span class="row-d">${esc(d)}</span></li>`;
  const core = BRAND.services
    .map(s => {
      const d = l === 'ar' ? s.benefitAr : s.benefitEn;
      return row(s.id, l === 'ar' ? s.ar : s.en, s.id === 'software' ? `${d} ${p.storeNote}` : d);
    })
    .join('');
  const lines = LINE_IDS.map(id => {
    const x = SERVICE_LINE_CONTENT[id][l];
    return `<li><a href="${pagePath(l, id as PageId)}"><span class="row-t">${esc(lineName(l, id))}<span class="row-go" aria-hidden="true">→</span></span><span class="row-d">${esc(x.tagline)}. ${esc(x.what.statement)}</span></a></li>`;
  }).join('');
  const main = `<section class="page-hero"><div class="wrap"><h1>${esc(p.h1)}</h1><p class="lead">${esc(p.lead)}</p></div></section>
<section class="sec"><div class="wrap"><h2>${p.coreH}</h2><p class="sub">${p.coreLead}</p><ul class="rows rows-static">${core}</ul><p class="sub"><a class="link-arrow" href="${storePageUrl(l)}">${esc(p.storeLink)}</a></p></div></section>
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
  const line = SERVICE_LINES.find(s => s.id === id)!;
  const url = absoluteUrl(pagePath(l, id as PageId));
  const main = `<section class="line-hero"><div class="wrap line-hero-grid"><div>
<p class="crumb"><a href="${pagePath(l, 'services')}">${u.back}</a> <span aria-hidden="true">/</span> <span>${esc(name)}</span></p>
<h1>${esc(c.hero.h1)}</h1><p class="lead">${esc(c.hero.lead)}</p>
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
  const main = `<section class="page-hero"><div class="wrap"><h1>${esc(a.h1)}</h1><p class="lead">${esc(a.lead)}</p></div></section>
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
  const dropped = ['design', 'events']; // STUDIO-SERVICES-1: still valid in the shared enquiry contract, not offered here
  const support = CONTACT_TOPIC_IDS.filter(t => t === 'store-support' || t === 'chat-support');
  const core = CONTACT_TOPIC_IDS.filter(
    t =>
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
<optgroup label="${f.topicSupport}">${opts(support)}</optgroup><optgroup label="${f.topicServices}">${opts([...core, ...lineIds])}</optgroup><option value="products">${label('products')}</option><option value="other">${label('other')}</option></select></div>
<div class="cf-row"><label for="cf-message">${f.message}</label><textarea id="cf-message" name="message" rows="6" required minlength="${CONTACT_LIMITS.messageMin}" maxlength="${CONTACT_LIMITS.message}"></textarea></div>
<div class="cf-hp" aria-hidden="true"><input type="text" name="${CONTACT_HONEYPOT_FIELD}" tabindex="-1" autocomplete="off"></div>
<div class="cf-row cf-consent"><input id="cf-consent" name="consent" type="checkbox" required><label for="cf-consent">${f.consentBefore}<a href="${legalUrl(l, 'privacy')}">${f.consentLink}</a>${f.consentAfter}</label></div>
<button class="btn btn-gold" type="submit">${f.submit}</button><p class="cf-reply">${f.replyNote}</p></form></div>
<aside class="contact-side"><h2>${c.whatsappH}</h2><p><a href="${esc(whatsappUrl())}" dir="ltr" rel="noopener" target="_blank">${esc(BRAND.contact.whatsapp)}</a></p><h2>${c.emailLead}</h2><p><a href="mailto:${BRAND.supportEmail}" dir="ltr">${BRAND.supportEmail}</a></p><h2>${c.officeH}</h2><p>${esc(o.address)}</p><p class="muted">${esc(o.meeting)}</p></aside></div></section>`;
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
    out.push(
      home(l),
      servicesIndex(l),
      ...LINE_IDS.map(i => linePage(l, i)),
      about(l),
      contact(l),
      how(l)
    );
  return out;
}
