import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND, brandUrl } from '@ebda/shared/brand';
import { pageIssues } from '../src/build-guards';
import { FONT_FACES } from '../src/fonts';
import { allPages, notFound } from '../src/render';
import { SERVICE_LINES } from '../src/service-lines-content';
import { CHAT_URL, SITE_URL, API_URL, absoluteUrl, storePageUrl } from '../src/site';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'out');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'public'), out, { recursive: true });
writeFileSync(
  join(out, 'site.css'),
  `${FONT_FACES.map(f => f.css).join('\n')}\n${readFileSync(join(root, 'src/site.css'), 'utf8')}`
);
for (const { file } of FONT_FACES)
  cpSync(join(root, '../web/public/fonts/look', file), join(out, 'fonts/look', file));
// the foundation tech language (vendored by the foundation bump); only the home and the service pages load it, after home.css
cpSync(join(root, '../../packages/shared/src/foundation/tech.css'), join(out, 'tech.css'));
writeFileSync(
  join(out, 'home.css'),
  ['home.css', 'home-products.css'].map(f => readFileSync(join(root, 'src', f), 'utf8')).join('\n')
);
cpSync(join(root, 'src/contact.js'), join(out, 'contact.js'));
cpSync(join(root, 'src/menu.js'), join(out, 'menu.js'));
cpSync(join(root, 'src/hero-tone.js'), join(out, 'hero-tone.js'));
cpSync(join(root, 'src/hero-film.js'), join(out, 'hero-film.js'));

const write = (rel: string, body: string) => {
  const f = join(out, rel);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, body);
};

const pages = allPages();
for (const p of pages) write(`${p.path.replace(/^\//, '')}index.html`, p.html);
write('404.html', notFound('ar'));
// Workers Assets "404-page" serves the NEAREST 404.html, so /en/... gets the English one.
write('en/404.html', notFound('en'));

const lastmod = new Date().toISOString().slice(0, 10);
write(
  'sitemap.xml',
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n` +
    pages
      .filter(p => p.sitemap)
      .map(p => {
        const ar = p.path.startsWith('/en/') ? p.path.replace('/en/', '/') : p.path;
        const en = ar === '/' ? '/en/' : `/en${ar}`;
        return `<url><loc>${absoluteUrl(p.path)}</loc><lastmod>${lastmod}</lastmod><xhtml:link rel="alternate" hreflang="ar" href="${absoluteUrl(ar)}"/><xhtml:link rel="alternate" hreflang="en" href="${absoluteUrl(en)}"/></url>`;
      })
      .join('\n') +
    `\n</urlset>\n`
);
// STUDIO-SERVICES-1: the studio offers software, AI and marketing only. The old design and events pages go to the services page, in one hop, in every slash form and both locales.
write(
  '_redirects',
  `# Workers Static Assets redirects. First match wins.\n` +
    ['', '/en']
      .flatMap(pre =>
        ['design', 'events'].flatMap(id => [
          `${pre}/services/${id} ${pre}/services/ 301`,
          `${pre}/services/${id}/ ${pre}/services/ 301`,
        ])
      )
      .join('\n') +
    '\n'
);
write('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
write(
  '.well-known/security.txt',
  `Contact: mailto:security@${BRAND.domains.marketing}\nExpires: 2027-09-30T00:00:00.000Z\nPreferred-Languages: ar, en\nCanonical: ${SITE_URL}/.well-known/security.txt\nPolicy: ${brandUrl(BRAND.domains.marketing)}/legal/\n`
);
const lines = SERVICE_LINES.map(
  l => `- [${l.nameEn}](${absoluteUrl(`/en/services/${l.id}/`)}): ${l.en}`
).join('\n');
write(
  'llms.txt',
  `# ${BRAND.company.shortNameEn}\n\n> ${BRAND.company.shortNameEn} (${BRAND.company.shortNameAr}) is an Egyptian AI and software studio in Cairo. It makes software products, delivers AI, software and consulting services, and runs a marketing service.\n\n## Products\n- [${BRAND.product.nameEn}](${storePageUrl('en')}): online store builder for sellers in Egypt\n- [${BRAND.productWhatsapp.nameEn}](${CHAT_URL}): shared WhatsApp inbox with order confirmation (opens soon)\n\n## Services\n${lines}\n\n## Company\n- [About](${absoluteUrl('/en/about/')})\n- [Contact](${absoluteUrl('/en/contact/')}): ${BRAND.supportEmail}\n`
);
write(
  'humans.txt',
  `/* TEAM */\nStudio: ${BRAND.company.shortNameEn} (${BRAND.company.shortNameAr})\nSite: ${SITE_URL}\nContact: ${BRAND.supportEmail}\nLocation: Cairo, Egypt\n`
);

// Static-assets headers. CSP: no inline script; form posts only to the API origin; fonts from our own address.
// The two cloudflareinsights hosts below are for the analytics script Cloudflare adds at the edge, not our build; the live site logs it as blocked today (audits/2026-12-07-public-pages-live.md).
write(
  '_headers',
  `/*
  X-Content-Type-Options: nosniff
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Content-Security-Policy: default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; script-src-attr 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self' ${API_URL} https://cloudflareinsights.com; form-action 'self' ${API_URL}; base-uri 'self'; object-src 'none'; frame-ancestors 'none'
  Permissions-Policy: camera=(), microphone=(), geolocation=()
/*.html
  Cache-Control: public, max-age=300
/site.css
  Cache-Control: public, max-age=300
/services/*
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
/img/*
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
/fonts/*
  Cache-Control: public, max-age=31536000, immutable
`
);
const issues = pages.flatMap(pg => pageIssues(pg.path, pg.html));
if (issues.length) throw new Error(issues.join('\n'));
console.log(`company site built: ${pages.length} pages -> ${out}`);
