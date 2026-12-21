// Public status page: server-rendered HTML and inline CSS; it works with NO JavaScript. The only script is the
// optional live search box (served from this same Worker, /assets/typeahead.js): without it the box is a plain GET form.
import {
  BRAND,
  BRAND_MARKETING_URL,
  ORGANIZATION_ID,
  SITE_FOOTER_CSS,
  SITE_NAV_CSS,
  SITE_SEARCH_ICON,
  brandMarkSvg,
  brandAppIconSvg,
  siteBarHtml,
  siteFooterHtml,
  siteNavHtml,
  siteWordmarkHtml,
} from '../../../packages/shared/src/brand/index';
import { surfaceCss } from '../../../packages/shared/src/foundation/tokens';
import { COMPONENTS, DEGRADED_LABEL_MS, HISTORY_DAYS, PRODUCTS } from './config';
import { HEADLINE_DAYS } from './uptime';
import type { ComponentSnapshot, ComponentStatus, Incident, Snapshot } from './types';

export type Lang = 'ar' | 'en';

const T = {
  ar: {
    title: `حالة خدمات ${BRAND.company.shortNameAr}`,
    site: 'حالة الخدمة',
    skip: 'روح للمحتوى',
    overall: {
      operational: 'كل الخدمات شغّالة عادي',
      degraded: 'فيه خدمات شغّالة ببطء',
      outage: 'فيه خدمات واقفة دلوقتي',
      unknown: 'لسه مفيش بيانات',
    },
    status: {
      operational: 'شغّال',
      degraded: 'بطيء',
      outage: 'واقف',
      unknown: 'مفيش بيانات',
    },
    components: 'الخدمات',
    uptime: (p: string, d: number) => `نسبة التشغيل في آخر ${d} يوم: ${p}`,
    uptimeLong: (p: string, d: number) => `آخر ${d} يوم: ${p}`,
    migrationWhy: 'شاملة نقل المنصة من 27 لـ 31 أكتوبر',
    migrationNote:
      'من 27 لـ 31 أكتوبر: لوحة التحكم والطلبات والـ API كانت شغّالة جزئيًا بس وإحنا بننقل المنصة. المشكلة اتحلّت.',
    noData: 'مفيش بيانات',
    activeIncidents: 'مشاكل لسه مفتوحة',
    recentIncidents: 'آخر المشاكل (14 يوم)',
    none: 'مفيش مشاكل.',
    updates: 'التحديثات',
    inc: {
      investigating: 'بندوّر على السبب',
      identified: 'عرفنا السبب',
      monitoring: 'بنتابع',
      resolved: 'اتحلّت',
    },
    checked: 'آخر فحص',
    respTime: (ms: number, slow: boolean) =>
      `زمن الاستجابة: ${(ms / 1000).toFixed(1)} ث${
        slow
          ? ' (بطيء: أكتر من 8 ثواني، وبيتحسب ضد نسبة التشغيل)'
          : ms > DEGRADED_LABEL_MS
            ? ' (أبطأ من المعتاد: أكتر من 3 ثواني)'
            : ''
      }`,
    generated: 'آخر تحديث للصفحة',
    explain:
      'بنفحص كل خدمة كل 5 دقايق من برّه منصتنا. لو كذا فحص ورا بعض فشلوا بنفتح مشكلة لوحدها، وبنقفلها أول ما الخدمة ترجع.',
    bars: 'كل شريط يوم واحد (بتوقيت جرينتش)، من الأقدم للأحدث.',
    days: 'الأيام',
    otherLang: { href: '/en', label: 'English', lang: 'en' },
    // a function of the YEAR: a module-level `new Date()` is evaluated while the Worker's clock is frozen at 0 (1970)
  },
  en: {
    title: `${BRAND.company.shortNameEn} Status`,
    site: 'Status',
    skip: 'Skip to content',
    overall: {
      operational: 'All systems operational',
      degraded: 'Some services are degraded',
      outage: 'Some services are down',
      unknown: 'No data yet',
    },
    status: {
      operational: 'Operational',
      degraded: 'Degraded',
      outage: 'Outage',
      unknown: 'No data',
    },
    components: 'Services',
    uptime: (p: string, d: number) => `${d}-day uptime: ${p}`,
    uptimeLong: (p: string, d: number) => `${d}-day: ${p}`,
    migrationWhy: 'includes the Oct 27-31 platform migration',
    migrationNote:
      'Oct 27-31: admin, orders and the API were partly unavailable during a platform migration; resolved.',
    noData: 'no data',
    activeIncidents: 'Active incidents',
    recentIncidents: 'Recent incidents (14 days)',
    none: 'No incidents.',
    updates: 'Updates',
    inc: {
      investigating: 'Investigating',
      identified: 'Identified',
      monitoring: 'Monitoring',
      resolved: 'Resolved',
    },
    checked: 'Last checked',
    respTime: (ms: number, slow: boolean) =>
      `Response time: ${(ms / 1000).toFixed(1)} s${
        slow
          ? ' (slow: over 8 s, counted against uptime)'
          : ms > DEGRADED_LABEL_MS
            ? ' (slower than usual: over 3 s)'
            : ''
      }`,
    generated: 'Page generated',
    explain:
      'Every service is probed every 5 minutes from outside our platform. An incident opens automatically after several consecutive failed probes and resolves after the service recovers.',
    bars: 'Each bar is one UTC day, oldest to newest.',
    days: 'days',
    otherLang: { href: '/', label: 'العربية', lang: 'ar' },
  },
} as const;

const esc = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string
  );

const fmt = (ms: number): string =>
  new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

const barClass = (checks: number, ok: number): string => {
  if (!checks) return 'nd';
  const p = ok / checks;
  return p >= 0.995 ? 'up' : p >= 0.95 ? 'part-day' : 'down';
};

function bars(c: ComponentSnapshot, lang: Lang): string {
  return `<div class="bars" aria-hidden="true">${c.days
    .map(d => {
      const label = d.checks
        ? `${d.day}: ${((d.ok / d.checks) * 100).toFixed(2)}%`
        : `${d.day}: ${T[lang].noData}`;
      return `<span class="b ${barClass(d.checks, d.ok)}" title="${esc(label)}"></span>`;
    })
    .join('')}</div>`;
}

function component(c: ComponentSnapshot, lang: Lang): string {
  const t = T[lang];
  const cfg = COMPONENTS.find(x => x.id === c.id);
  const name = cfg ? cfg.name[lang] : c.id;
  // STATUS-WINDOW-1: the LAST 30 DAYS is the headline; the 90-day figure stays visible beside it as the secondary number
  const up30 = c.uptime30d === null ? t.noData : `${c.uptime30d.toFixed(2)}%`;
  const up90 = c.uptime === null ? t.noData : `${c.uptime.toFixed(2)}%`;
  // The October reason sits BESIDE the 90-day number (not only in the note on top) while the shown history still covers those days.
  const why = coversMigration(c.days)
    ? ` <span class="up90-why">(${esc(t.migrationWhy)})</span>`
    : '';
  const checked = c.lastChecked
    ? ` · ${t.checked}: <time datetime="${new Date(c.lastChecked).toISOString()}">${fmt(c.lastChecked)}</time>`
    : '';
  const resp = c.latencyMs === null ? '' : ` · ${esc(t.respTime(c.latencyMs, c.slow))}`;
  return `<li class="comp" id="c-${esc(c.id)}">
<div class="comp-head"><h4>${esc(name)}</h4><span class="state ${c.status}"><span class="dot" aria-hidden="true"></span>${esc(t.status[c.status])}</span></div>
${bars(c, lang)}
<p class="muted small"><strong class="up30">${esc(t.uptime(up30, HEADLINE_DAYS))}</strong> · <span class="up90">${esc(t.uptimeLong(up90, HISTORY_DAYS))}</span>${why}${checked}${resp}</p>
</li>`;
}

function incident(i: Incident, lang: Lang): string {
  const t = T[lang];
  const title = lang === 'ar' && i.titleAr ? i.titleAr : i.title;
  const cfg = i.component ? COMPONENTS.find(c => c.id === i.component) : null;
  return `<li class="inc inc-${i.impact}" id="i-${i.id}">
<h3>${esc(title)}</h3>
<p class="muted small"><span class="tag">${esc(t.inc[i.status])}</span> ${cfg ? esc(cfg.name[lang]) + ' · ' : ''}<time datetime="${new Date(i.openedAt).toISOString()}">${fmt(i.openedAt)}</time></p>
<ul class="upd">${i.updates
    .map(u => {
      const body = lang === 'ar' && u.bodyAr ? u.bodyAr : u.body;
      return `<li><strong>${esc(t.inc[u.status])}</strong> <time class="muted small" datetime="${new Date(u.at).toISOString()}">${fmt(u.at)}</time><br>${esc(body)}</li>`;
    })
    .join('')}</ul>
</li>`;
}

// The light strength of the tech language: ebda.app's night header, the answer on a night band, then a calm cream page of hairlines.
const CSS =
  `${surfaceCss('/fonts')}
:root{--night:${BRAND.colors.night};--gold:${BRAND.colors.gold};--lift:${BRAND.colors.lift};--canvas:var(--ebda-cream-app);--panel:#fffdf9;--raise:#f1eee6;--line:#e4dfd3;--line-strong:#85806f;--fg:#14130f;--muted:#58554b;--accent-text:color-mix(in srgb,var(--gold) 70%,#000);--ok:#0d7a43;--warn:#7a5f33;--bad:#b42318}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--canvas);color:var(--fg);font-family:${BRAND.fonts.stacks.sans};line-height:1.65}
html[lang=ar] body{font-family:${BRAND.fonts.stacks.arabic};line-height:1.85}
a{color:var(--accent-text);text-underline-offset:3px}a:hover{color:var(--fg)}
:focus-visible{outline:3px solid var(--fg);outline-offset:3px;border-radius:4px}
[id]{scroll-margin-top:80px}
.wrap{max-width:1280px;margin-inline:auto;padding-inline:16px}
.skip{position:absolute;inset-inline-start:8px;top:-80px;z-index:100;background:var(--lift);color:var(--night);padding:10px 14px;border-radius:8px;font-weight:600}
.skip:focus{top:8px;color:var(--night)}
.sr-only{position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.muted{color:var(--muted)}.small{font-size:.875rem}
h2,h3{line-height:1.4;font-weight:600}
h2{font-size:clamp(1.5rem,3vw,2rem);margin:0 0 16px}h3{font-size:1.125rem;margin:0}
.now{--ok:#5fc48d;--warn:${BRAND.colors.lift};--bad:#ff8f84;padding-block:clamp(40px,6vw,80px);border-bottom:1px solid var(--line)}
.banner{display:flex;align-items:baseline;gap:.4em;margin:0 0 16px}
.banner h1{margin:0;font-size:clamp(2.25rem,5.4vw,3.5rem);line-height:1.12;font-weight:600;text-wrap:balance}
.banner h1:lang(ar){line-height:1.3}.banner h1:lang(en){letter-spacing:-.025em}
.banner .dot{flex:none;width:18px;height:18px}
.now p{max-width:68ch;margin:0;color:var(--muted)}.now .note{margin-top:12px}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--muted)}
.operational .dot{background:var(--ok)}.degraded .dot{background:var(--warn)}.outage .dot{background:var(--bad)}
.part{padding-block:clamp(32px,4vw,56px)}.part+.part{border-top:1px solid var(--line)}.part>p{margin:0}
.comps,.incs,.upd{list-style:none;padding:0;margin:0}
.prod{padding-block:24px;border-top:1px solid var(--line-strong)}
.prod>h3{font-size:1.25rem;margin-bottom:8px}
.comp{min-width:0;padding-block:20px}.comp+.comp{border-top:1px solid var(--line)}
.comp-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.comp h4{margin:0;font-size:1.0625rem;font-weight:600}.comp p{margin:0}
.state{display:inline-flex;align-items:center;gap:8px;font-size:.9375rem;font-weight:600}
.state.operational{color:var(--ok)}.state.degraded{color:var(--warn)}.state.outage{color:var(--bad)}.state.unknown{color:var(--muted)}
.bars{display:flex;gap:2px;height:32px;direction:ltr;margin-bottom:8px;min-width:0;overflow:hidden}
.b{flex:1 1 0;min-width:1px;border-radius:1px;background:var(--line)}
.b.up{background:var(--ok)}.b.part-day{background:var(--warn)}.b.down{background:var(--bad)}
.inc{padding-block:20px;border-top:1px solid var(--line-strong)}
.inc>p{margin:4px 0 0}.tag{font-weight:600;color:var(--warn)}.inc-outage .tag{color:var(--bad)}
.upd{margin-top:12px}.upd li{padding:10px 0;border-top:1px solid var(--line)}
.made a{display:inline-flex;align-items:center;min-height:44px}
@media (min-width:1000px){.prod{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,9fr);gap:0 48px}.prod>h3{margin:20px 0 0}.prod{padding-block:8px}}
`.replace(/\n/g, '') +
  SITE_NAV_CSS +
  SITE_FOOTER_CSS;

const SEARCH = {
  ar: { label: 'بحث', placeholder: 'دوّر في الخدمات' },
  en: { label: 'Search', placeholder: 'Search status' },
};
const HELP = `https://${BRAND.domains.help}`;

/** The header search: components + incidents from this Worker, and the help articles that mention the status page. */
function searchForm(lang: Lang): string {
  const c = SEARCH[lang];
  const sources = [
    `/search.json?lang=${lang}||docs`,
    `${HELP}/search-index.${lang}.json|${HELP}|index|${lang === 'ar' ? 'حالة,انقطاع,status' : 'status,outage,incident'}`,
  ].join(';');
  return `<form class="search" role="search" action="${HELP}${lang === 'ar' ? '' : '/en'}/search/" method="get" data-sources="${esc(sources)}">
<label class="sr-only" for="q">${esc(c.label)}</label>
${SITE_SEARCH_ICON}<input id="q" name="q" type="search" placeholder="${esc(c.placeholder)}" autocomplete="off" enterkeyhint="search">
<button type="submit">${esc(c.label)}</button>
</form>`;
}

/**
 * The status page's own searchable content (components and incidents), localized: the live search loads it as
 * `/search.json` and indexes it in the browser. Hrefs are on-page anchors, so a result scrolls to the item.
 */
export function statusSearchDocs(s: Snapshot, lang: Lang) {
  const t = T[lang];
  const home = lang === 'ar' ? '/' : '/en';
  const comps = s.components.map(c => {
    const cfg = COMPONENTS.find(x => x.id === c.id);
    const product = PRODUCTS.find(p => p.id === cfg?.product);
    return {
      id: `${home}#c-${c.id}`,
      title: cfg ? cfg.name[lang] : c.id,
      section: product ? product.name[lang] : t.components,
      snippet: t.status[c.status],
    };
  });
  const incs = [...s.active, ...s.recent].map(i => ({
    id: `${home}#i-${i.id}`,
    title: lang === 'ar' && i.titleAr ? i.titleAr : i.title,
    section: t.recentIncidents,
    snippet:
      `${t.inc[i.status]} ${i.updates.map(u => (lang === 'ar' && u.bodyAr ? u.bodyAr : u.body)).join(' ')}`.slice(
        0,
        200
      ),
  }));
  return [...comps, ...incs];
}

/** Social card (og + twitter) and JSON-LD for the status page: the shared 1200x630 card, the studio as publisher. */
function socialHead(
  t: { title: string; explain: string; site: string },
  lang: Lang,
  origin: string,
  home: string
): string {
  const url = origin + (home === '/' ? '/' : home);
  const image = `${BRAND_MARKETING_URL}/og.png`;
  const ld = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': ORGANIZATION_ID,
        name: lang === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn,
        url: `https://${BRAND.hosts.company}`,
        logo: `${BRAND_MARKETING_URL}/icon-512.png`,
      },
      {
        '@type': 'WebSite',
        url,
        name: t.site,
        inLanguage: lang,
        publisher: { '@id': ORGANIZATION_ID },
      },
    ],
  }).replace(/</g, '\\u003c');
  return (
    `<meta property="og:title" content="${esc(t.title)}"><meta property="og:description" content="${esc(t.explain)}">` +
    `<meta property="og:url" content="${url}"><meta property="og:type" content="website">` +
    `<meta property="og:site_name" content="${esc(t.site)}"><meta property="og:locale" content="${lang === 'ar' ? 'ar_EG' : 'en_US'}">` +
    `<meta property="og:image" content="${image}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">` +
    `<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(t.title)}">` +
    `<meta name="twitter:description" content="${esc(t.explain)}"><meta name="twitter:image" content="${image}">` +
    `<script type="application/ld+json">${ld}</script>`
  );
}

/** A resolved-incident note for the Oct 27-31 2026 platform migration, shown while the shown history (90 days) still covers any of those days. */
const MIGRATION_DAYS = ['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31'];
const coversMigration = (days: Array<{ day: string }>): boolean => {
  const shown = new Set(days.map(d => d.day));
  return MIGRATION_DAYS.some(d => shown.has(d));
};
// pq-allow(unused-export): unit-tested directly (apps/status/test/uptime-window.test.ts)
export function migrationNote(s: Snapshot, t: { migrationNote: string }): string {
  return coversMigration(s.components[0]?.days ?? [])
    ? `<p class="muted small note" id="migration-note">${esc(t.migrationNote)}</p>`
    : '';
}

export function renderStatusPage(s: Snapshot, lang: Lang, origin: string): string {
  const t = T[lang];
  const home = lang === 'ar' ? '/' : '/en';
  const alt = lang === 'ar' ? '/en' : '/';
  const icon = `data:image/svg+xml,${encodeURIComponent(brandAppIconSvg())}`;
  const active = s.active.length
    ? `<ul class="incs">${s.active.map(i => incident(i, lang)).join('')}</ul>`
    : `<p class="muted">${t.none}</p>`;
  const recent = s.recent.length
    ? `<ul class="incs">${s.recent.map(i => incident(i, lang)).join('')}</ul>`
    : `<p class="muted">${t.none}</p>`;
  return `<!doctype html>
<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t.title)}</title>
<meta name="description" content="${esc(t.explain)}">
<meta name="theme-color" content="${BRAND.colors.night}">
<link rel="canonical" href="${origin}${home === '/' ? '/' : home}">
<link rel="alternate" hreflang="ar" href="${origin}/">
<link rel="alternate" hreflang="en" href="${origin}/en">
<link rel="icon" href="${icon}">
${socialHead(t, lang, origin, home)}
<style>${CSS}</style>
</head>
<body>
<a class="skip" href="#main">${esc(t.skip)}</a>
<header class="site-header band-dark"><div class="wrap header-row">
${siteWordmarkHtml(lang, brandMarkSvg({ size: 28, cls: 'wm-mk' }))}
${siteNavHtml(lang, 'status')}
${searchForm(lang)}
<a class="lang-switch" href="${alt}" hreflang="${t.otherLang.lang}" lang="${t.otherLang.lang}">${t.otherLang.label}</a>
</div></header>
${siteBarHtml(lang, 'status')}
<main id="main">
<div class="now band-dark"><div class="wrap">
<div class="banner ${s.overall}" role="status"><span class="dot" aria-hidden="true"></span><h1>${esc(t.overall[s.overall])}</h1></div>
<p>${esc(t.explain)} ${esc(t.bars)}</p>
</div></div>
<div class="wrap">
<div class="part"><h2>${esc(t.activeIncidents)}</h2>
${active}</div>
<div class="part"><h2>${esc(t.components)}</h2>
${migrationNote(s, t)}
${PRODUCTS.map(prod => {
  const list = s.components.filter(c => COMPONENTS.find(x => x.id === c.id)?.product === prod.id);
  return list.length
    ? `<section class="prod" aria-labelledby="prod-${prod.id}"><h3 id="prod-${prod.id}">${esc(prod.name[lang])}</h3><ul class="comps">${list.map(c => component(c, lang)).join('')}</ul></section>`
    : '';
}).join('')}</div>
<div class="part"><h2>${esc(t.recentIncidents)}</h2>
${recent}</div>
<p class="muted small made">${esc(t.generated)}: <time datetime="${new Date(s.generatedAt).toISOString()}">${fmt(s.generatedAt)}</time> · <a href="/api/status.json">/api/status.json</a></p>
</div>
</main>
${siteFooterHtml(lang, brandMarkSvg({ size: 24, cls: 'sf-mark' }), new Date(s.generatedAt).getUTCFullYear(), `${origin}${home}`)}
<script src="/assets/site-nav.js" defer></script>
<script src="/assets/typeahead.js" defer></script>
</body>
</html>
`;
}

export type { ComponentStatus };
