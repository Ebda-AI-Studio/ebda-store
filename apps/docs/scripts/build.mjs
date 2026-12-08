// Static build for docs.ebda.app: MDX (content/*.mdx) + the generated OpenAPI reference ->
// out/. English first, with an Arabic landing page at /ar/. No runtime API calls.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND, siteNavMap } from '@ebda/shared/brand';
import { renderMdx } from '@ebda/site-kit/build/mdx';
import {
  esc,
  renderChatGuideStart,
  renderFooter,
  renderPage,
  renderSearchMain,
  render404Main,
  renderSidebar,
  renderToc,
  writeSeoFiles,
  writeSiteCss,
} from '@ebda/site-kit/build/shell';
import { assertNoBrokenLinks } from '@ebda/site-kit/build/links';
import { writeSearchAssets } from '@ebda/site-kit/build/search';
import { loadContent as loadContentRaw, resetOut, writePage } from '@ebda/site-kit/build/site';
import { renderDocsHome } from './home.mjs';
import { renderOpenApi } from './openapi-render.mjs';

// `{{STORE_ZONE}}` in content stands for the store zone host: the ONE setting is BRAND.hosts.storeZone.
const withStoreZone = page => {
  const fill = s => (typeof s === 'string' ? s.replaceAll('{{STORE_ZONE}}', BRAND.hosts.storeZone) : s);
  return { ...page, body: fill(page.body), data: Object.fromEntries(Object.entries(page.data).map(([k, v]) => [k, fill(v)])) };
};
const loadContent = dir => loadContentRaw(dir).map(withStoreZone);


const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.env.DOCS_OUT_DIR ?? path.join(root, 'out'); // the two env overrides exist for tests/unit/chat-guide-start.test.ts
const generated = process.env.DOCS_GENERATED_DIR ?? path.join(root, '.generated');
const ORIGIN = `https://${BRAND.domains.docs}`;
const url = slug => (slug === 'index' ? '/' : `/${slug}/`);

const SECTIONS = ['Start', 'Concepts', 'Reference'];
/** Arabic section titles, in the same order as SECTIONS (the ar frontmatter uses these names). */
const SECTIONS_AR = ['ابدأ', 'المفاهيم', 'المرجع'];
/** Further products (BRAND-ARCH-1, LAUNCH-SUITE-1): content/<folder>/{en,ar}/<slug>.mdx -> /<folder>/<slug>/ (en) and /ar/<folder>/<slug>/ (ar). */
const WA = { folder: 'whatsapp', section: 'Ebda Chat', sectionAr: 'ابدأ شات' };
/** The products this site documents (BRAND-ARCH-1). A product is added when it ships; never a placeholder. */
const PRODUCT = BRAND.product.nameEn;
const EN = {
  site: `${BRAND.company.shortNameEn} Docs`,
  skip: 'Skip to content',
  search: { action: '/search/', label: 'Search', placeholder: 'Search docs' },
  sidebarLabel: 'Documentation',
  tocLabel: 'On this page',
  openapi: {
    fields: 'Fields',
    field: 'Name',
    type: 'Type',
    description: 'Description',
    required: 'required',
    in: 'In',
    parameters: 'Parameters',
    requestBody: 'Request body',
    responses: 'Responses',
    schemas: 'Schemas',
    authRequired: 'Requires authentication (Bearer access token or the auth cookie).',
    authNone: 'No authentication required.',
  },
};

resetOut(out, path.join(root, 'public'));
writeSiteCss(out);

const pages = loadContent(path.join(root, 'content'));
const waEn = loadContent(path.join(root, 'content', WA.folder, 'en')).map(p => ({
  ...p,
  slug: `${WA.folder}/${p.slug}`,
}));
const waAr = loadContent(path.join(root, 'content', WA.folder, 'ar')).map(p => ({
  ...p,
  slug: `${WA.folder}/${p.slug}`,
}));
if (waEn.map(p => p.slug).join() !== waAr.map(p => p.slug).join())
  throw new Error(
    `WhatsApp docs differ between en and ar:\n en: ${waEn.map(p => p.slug)}\n ar: ${waAr.map(p => p.slug)}`
  );
const arAll = loadContent(path.join(root, 'content', 'ar'));
const arIndex = arAll.find(p => p.slug === 'index');
if (!arIndex) throw new Error('content/ar/index.mdx is missing');
/** Arabic twins of the store API pages: content/ar/<slug>.mdx -> /ar/<slug>/. */
const arPages = arAll.filter(p => p.slug !== 'index');
const storeSlugs = pages
  .filter(p => p.slug !== 'index')
  .map(p => p.slug)
  .sort();
const arSlugs = arPages.map(p => p.slug).sort();
if (storeSlugs.join() !== arSlugs.join())
  throw new Error(`Store API docs differ between en and ar:\n en: ${storeSlugs}\n ar: ${arSlugs}`);
const spec = JSON.parse(readFileSync(path.join(generated, 'openapi.json'), 'utf8'));
const coverage = JSON.parse(readFileSync(path.join(generated, 'coverage.json'), 'utf8'));
copyFileSync(path.join(generated, 'openapi.json'), path.join(out, 'openapi.json'));

const REF = {
  slug: 'api-reference',
  title: 'Generated API reference',
  section: 'Reference',
  order: 40,
  description:
    'Endpoint reference generated at build time from the OpenAPI annotations in the Ebda Store API source.',
};

const allNav = [
  ...pages.map(p => ({
    slug: p.slug,
    title: p.data.title,
    section: p.data.section,
    order: p.data.order,
  })),
  ...waEn.map(p => ({
    slug: p.slug,
    title: p.data.title,
    section: WA.section,
    order: p.data.order,
  })),
  REF,
];
const sidebarFor = current =>
  renderSidebar(
    [...SECTIONS, WA.section]
      .map(section => ({
        title: section === WA.section ? WA.section : `${PRODUCT} · ${section}`,
        items: allNav
          .filter(p => p.section === section)
          .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
          .map(p => ({ href: url(p.slug), label: p.title, current: p.slug === current })),
      }))
      .filter(g => g.items.length),
    EN.sidebarLabel
  );

const footer = renderFooter({ lang: 'en' });

const topic = (p, href) => ({ href, title: p.data.title, text: p.data.description });
const refTopic = { href: url(REF.slug), title: REF.title, text: REF.description };

const searchDocs = [];
const urls = ['/', '/ar/', '/search/'];

/** Every English page has an Arabic twin except the generated (English-only) API reference. */
const hasArTwin = slug => slug !== 'index' && slug !== REF.slug;
const arUrlOf = slug => (slug === 'index' ? '/ar/' : `/ar${url(slug)}`);

function enPage({ slug, title, description, section, top = '', main, headings, bodyHtml, home }) {
  const html = renderPage({
    lang: 'en',
    title:
      slug === 'index'
        ? `${BRAND.company.shortNameEn} Docs`
        : `${title} | ${BRAND.company.shortNameEn} Docs`,
    description,
    canonical: ORIGIN + url(slug),
    alternates: hasArTwin(slug)
      ? [
          { hreflang: 'en', href: ORIGIN + url(slug) },
          { hreflang: 'ar', href: ORIGIN + '/ar' + url(slug) },
        ]
      : [
          { hreflang: 'en', href: ORIGIN + '/' },
          { hreflang: 'ar', href: ORIGIN + '/ar/' },
        ],
    siteLabel: EN.site,
    homeHref: '/',
    active: 'docs',
    theme: 'night',
    langSwitch: {
      href: hasArTwin(slug) ? arUrlOf(slug) : '/ar/',
      label: 'العربية',
      lang: 'ar',
    },
    search: EN.search,
    sidebar: home ? undefined : sidebarFor(slug),
    main: home
      ? home.main
      : `<article class="prose"><h1>${esc(title)}</h1>${top}${renderToc(headings, EN.tocLabel)}${main}</article>`,
    hero: home?.hero,
    footer,
    skipLabel: EN.skip,
  });
  writePage(out, url(slug), html);
  if (slug !== 'index') urls.push(url(slug));
  searchDocs.push({
    url: url(slug),
    title,
    section,
    lang: 'en',
    headings: headings.map(h => h.text),
    html: bodyHtml,
  });
}

for (const p of pages) {
  const { html, headings } = await renderMdx(p.body, { tableLabel: p.data.title });
  const home =
    p.slug === 'index'
      ? renderDocsHome({
          lang: 'en',
          proseHtml: html,
          api: [...pages.filter(x => x.slug !== 'index').map(x => topic(x, url(x.slug))), refTopic],
          chat: waEn.map(x => topic(x, url(x.slug))),
        })
      : undefined;
  enPage({
    slug: p.slug,
    title: p.data.title,
    description: p.data.description,
    section: p.data.section ?? 'Docs',
    main: html,
    headings: home ? home.headings : headings,
    bodyHtml: home ? home.hero + home.main : html,
    home,
  });
}

// Ebda Chat section (English at /whatsapp/<slug>/, Arabic at /ar/whatsapp/<slug>/).
/** The page that tells a merchant to connect a number carries the shared "message us" line (drawn here: the page is a pinned copy). */
const chatStart = (lang, p) =>
  p.slug === `${WA.folder}/connect-your-number` ? renderChatGuideStart(lang, p.data.title) : '';
for (const p of waEn) {
  const { html, headings } = await renderMdx(p.body, { tableLabel: p.data.title });
  enPage({
    slug: p.slug,
    title: p.data.title,
    description: p.data.description,
    section: WA.section,
    top: chatStart('en', p),
    main: html,
    headings,
    bodyHtml: html,
  });
}
const arFooter = renderFooter({ lang: 'ar' });
const arSidebar = current =>
  renderSidebar(
    [
      ...SECTIONS_AR.map(section => ({
        title: `${BRAND.product.nameAr} · ${section}`,
        items: arPages
          .filter(p => p.data.section === section)
          .sort((a, b) => (a.data.order ?? 99) - (b.data.order ?? 99))
          .map(p => ({ href: arUrlOf(p.slug), label: p.data.title, current: p.slug === current })),
      })).filter(g => g.items.length),
      {
        title: WA.sectionAr,
        items: waAr
          .slice()
          .sort((a, b) => (a.data.order ?? 99) - (b.data.order ?? 99))
          .map(p => ({
            href: `/ar${url(p.slug)}`,
            label: p.data.title,
            current: p.slug === current,
          })),
      },
    ],
    'الوثائق'
  );
for (const p of waAr) {
  const { html, headings } = await renderMdx(p.body, { tableLabel: p.data.title });
  const arUrl = `/ar${url(p.slug)}`;
  writePage(
    out,
    arUrl,
    renderPage({
      lang: 'ar',
      title: `${p.data.title} | وثائق ${BRAND.company.shortNameAr}`,
      description: p.data.description,
      canonical: ORIGIN + arUrl,
      alternates: [
        { hreflang: 'en', href: ORIGIN + url(p.slug) },
        { hreflang: 'ar', href: ORIGIN + arUrl },
      ],
      siteLabel: 'وثائق المطوّرين',
      homeHref: '/ar/',
      active: 'docs',
      theme: 'night',
      langSwitch: { href: url(p.slug), label: 'English', lang: 'en' },
      search: { action: '/search/', label: 'بحث', placeholder: 'دوّر في الوثائق' },
      sidebar: arSidebar(p.slug),
      main: `<article class="prose"><h1>${esc(p.data.title)}</h1>${chatStart('ar', p)}${renderToc(headings, 'في هذه الصفحة')}${html}</article>`,
      footer: arFooter,
      skipLabel: 'روح للمحتوى',
    })
  );
  urls.push(arUrl);
  searchDocs.push({
    url: arUrl,
    title: p.data.title,
    section: WA.sectionAr,
    lang: 'ar',
    headings: headings.map(h => h.text),
    html,
  });
}

// Arabic twins of the store API pages (/ar/<slug>/), hreflang-paired with the English page.
for (const p of arPages) {
  const { html, headings } = await renderMdx(p.body, { tableLabel: p.data.title });
  const arUrl = arUrlOf(p.slug);
  writePage(
    out,
    arUrl,
    renderPage({
      lang: 'ar',
      title: `${p.data.title} | وثائق ${BRAND.company.shortNameAr}`,
      description: p.data.description,
      canonical: ORIGIN + arUrl,
      alternates: [
        { hreflang: 'en', href: ORIGIN + url(p.slug) },
        { hreflang: 'ar', href: ORIGIN + arUrl },
      ],
      siteLabel: 'وثائق المطوّرين',
      homeHref: '/ar/',
      active: 'docs',
      theme: 'night',
      langSwitch: { href: url(p.slug), label: 'English', lang: 'en' },
      search: { action: '/search/', label: 'بحث', placeholder: 'دوّر في الوثائق' },
      sidebar: arSidebar(p.slug),
      main: `<article class="prose"><h1>${esc(p.data.title)}</h1>${renderToc(headings, 'في هذه الصفحة')}${html}</article>`,
      footer: arFooter,
      skipLabel: 'تخطَّ إلى المحتوى',
    })
  );
  urls.push(arUrl);
  searchDocs.push({
    url: arUrl,
    title: p.data.title,
    section: p.data.section,
    lang: 'ar',
    headings: headings.map(h => h.text),
    html,
  });
}

// Generated API reference page.
{
  const { html, toc } = renderOpenApi(spec, EN.openapi, `${spec.servers?.[1]?.url ?? ''}`);
  const intro = `<p>${esc(REF.description)} The raw document is available as <a href="/openapi.json"><code>/openapi.json</code></a> (OpenAPI ${esc(spec.openapi)}).</p>
<aside class="callout callout-soon"><strong>Coverage</strong><p>${coverage.operations} operations are annotated out of roughly ${coverage.handlers} route handlers in the API. Annotating the rest is tracked as a follow-up; for the endpoints that are not listed here, see the hand-written <a href="/storefront-api/">storefront</a> and <a href="/merchant-api/">merchant</a> API pages.</p></aside>`;
  enPage({
    slug: REF.slug,
    title: REF.title,
    description: REF.description,
    section: REF.section,
    main: intro + html,
    headings: toc,
    bodyHtml: intro + html,
  });
}

// Arabic landing page.
{
  const { html } = await renderMdx(arIndex.body, { tableLabel: arIndex.data.title });
  const home = renderDocsHome({
    lang: 'ar',
    proseHtml: html,
    api: arPages
      .slice()
      .sort((a, b) => (a.data.order ?? 99) - (b.data.order ?? 99))
      .map(x => topic(x, arUrlOf(x.slug))),
    chat: waAr.map(x => topic(x, `/ar${url(x.slug)}`)),
  });
  const page = renderPage({
    lang: 'ar',
    title: `وثائق ${BRAND.company.shortNameAr}`,
    description: arIndex.data.description,
    canonical: ORIGIN + '/ar/',
    alternates: [
      { hreflang: 'en', href: ORIGIN + '/' },
      { hreflang: 'ar', href: ORIGIN + '/ar/' },
    ],
    siteLabel: 'وثائق المطوّرين',
    active: 'docs',
    theme: 'night',
    homeHref: '/ar/',
    langSwitch: { href: '/', label: 'English', lang: 'en' },
    search: {
      action: '/search/',
      label: 'بحث',
      placeholder: 'دوّر في الوثائق',
      index: '/search-index.en.json',
    },
    hero: home.hero,
    main: home.main,
    footer: renderFooter({ lang: 'ar' }),
    skipLabel: 'روح للمحتوى',
  });
  writePage(out, '/ar/', page);
}

// Search page + index.
writePage(
  out,
  '/search/',
  renderPage({
    lang: 'en',
    title: `Search | ${BRAND.company.shortNameEn} Docs`,
    description: 'Search the Ebda Store developer documentation.',
    canonical: ORIGIN + '/search/',
    siteLabel: EN.site,
    homeHref: '/',
    active: 'docs',
    theme: 'night',
    langSwitch: { href: '/ar/', label: 'العربية', lang: 'ar' },
    search: EN.search,
    sidebar: sidebarFor(''),
    main: `<div class="prose">${renderSearchMain({
      lang: 'en',
      title: 'Search',
      intro: 'Type to search every page of the docs.',
      indexUrl: '/search-index.en.json',
      messages: {
        loading: 'Loading the search index…',
        none: 'No results.',
        count: '{n} results',
        error: 'The search index could not be loaded.',
        noscript: 'Search needs JavaScript. You can browse the topics from the sidebar instead.',
      },
    })}</div>`,
    footer,
    scripts: ['/assets/search.js'],
    skipLabel: EN.skip,
  }).replace('<head>', '<head>\n<meta name="robots" content="noindex">')
);
await writeSearchAssets(out, searchDocs);

writeSeoFiles(out, ORIGIN, urls);
// 404 pages: Workers Static Assets serves the NEAREST 404.html (/ar/* gets the Arabic one). Apple-style: one calm
// sentence, live search, a compact map. The search index is English, so the Arabic page searches the English index.
const NF = {
  en: {
    line: "The page you're looking for can't be found.",
    hint: 'Search for what you meant, or pick a section below.',
    mapLabel: 'Documentation sections',
    docs: 'Documentation',
    ebda: BRAND.company.shortNameEn,
    home: 'Docs home',
    contact: 'Contact',
  },
  ar: {
    line: 'الصفحة اللي بتدوّر عليها مش موجودة.',
    hint: 'دوّر على اللي كنت تقصده (الوثائق بالإنجليزية)، أو اختار قسم من تحت.',
    mapLabel: 'أقسام الوثائق',
    docs: 'الوثائق',
    ebda: BRAND.company.shortNameAr,
    home: 'الصفحة الرئيسية للوثائق',
    contact: 'تواصل معانا',
  },
};
const firstOfSection = SECTIONS.flatMap(section => {
  const first = allNav
    .filter(p => p.section === section)
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))[0];
  return first ? [{ label: section, href: url(first.slug) }] : [];
});
for (const lang of ['en', 'ar']) {
  const c = NF[lang];
  const ar = lang === 'ar';
  writeFileSync(
    path.join(out, ar ? 'ar/404.html' : '404.html'),
    renderPage({
      lang,
      title: ar
        ? `الصفحة مش موجودة | وثائق المطوّرين`
        : `Not found | ${BRAND.company.shortNameEn} Docs`,
      description: ar ? 'الصفحة مش موجودة.' : 'Page not found.',
      canonical: ORIGIN + (ar ? '/ar/' : '/'),
      siteLabel: ar ? 'وثائق المطوّرين' : EN.site,
      homeHref: ar ? '/ar/' : '/',
      active: 'docs',
      theme: 'night',
      search: ar
        ? {
            action: '/search/',
            label: 'بحث',
            placeholder: 'دوّر في الوثائق',
            index: '/search-index.en.json',
          }
        : EN.search,
      noHeaderSearch: true,
      main: render404Main({
        lang,
        search: ar
          ? {
              action: '/search/',
              label: 'بحث',
              placeholder: 'دوّر في الوثائق',
              index: '/search-index.en.json',
            }
          : EN.search,
        line: c.line,
        hint: c.hint,
        mapLabel: c.mapLabel,
        groups: [
          {
            title: c.docs,
            links: [
              { href: ar ? '/ar/' : '/', label: c.home },
              ...firstOfSection,
              { href: '/openapi.json', label: 'OpenAPI' },
            ],
          },
          {
            title: c.ebda,
            links: [
              ...siteNavMap(lang).map(i => ({ href: i.href, label: i.label })),
              { href: `mailto:${BRAND.supportEmail}`, label: c.contact },
            ],
          },
        ],
      }),
      footer,
      skipLabel: ar ? 'روح للمحتوى' : EN.skip,
    }).replace('<head>', '<head>\n<meta name="robots" content="noindex">')
  );
}
writeFileSync(
  path.join(out, 'llms.txt'),
  `# ${BRAND.company.shortNameEn} Docs\n\n> Developer documentation for ${BRAND.product.nameEn}, from ${BRAND.company.shortNameEn}. Products are added here as they ship.\n\n${pages
    .map(p => `- [${p.data.title}](${ORIGIN}${url(p.slug)}): ${p.data.description}`)
    .join(
      '\n'
    )}\n${waEn.map(p => `- [${p.data.title}](${ORIGIN}${url(p.slug)}): ${p.data.description}`).join('\n')}\n- [OpenAPI document](${ORIGIN}/openapi.json)\n`
);
assertNoBrokenLinks(out, ORIGIN);
console.log(`docs built: ${urls.length} pages -> ${out}`);
