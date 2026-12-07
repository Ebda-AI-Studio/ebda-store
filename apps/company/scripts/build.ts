import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND, brandUrl } from '@ebda/shared/brand';
import { allPages, notFound } from '../src/render';
import { SERVICE_LINES } from '../src/service-lines-content';
import { CHAT_URL, SITE_URL, API_URL, absoluteUrl } from '../src/site';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'out');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'public'), out, { recursive: true });
cpSync(join(root, 'src/site.css'), join(out, 'site.css'));
cpSync(join(root, 'src/contact.js'), join(out, 'contact.js'));
cpSync(join(root, 'src/hero-tone.js'), join(out, 'hero-tone.js'));

const write = (rel: string, body: string) => {
  const f = join(out, rel);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, body);
};

const pages = allPages();
for (const p of pages) write(`${p.path.replace(/^\//, '')}index.html`, p.html);
write('404.html', notFound('ar'));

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
  `# ${BRAND.company.shortNameEn}\n\n> ${BRAND.company.shortNameEn} (${BRAND.company.shortNameAr}) is an Egyptian AI and software studio in Cairo. It makes software products, delivers AI, software and consulting services, and runs marketing, design and events services.\n\n## Products\n- [${BRAND.product.nameEn}](${brandUrl(BRAND.domains.marketing)}/en/store/): online store builder for sellers in Egypt\n- [${BRAND.productWhatsapp.nameEn}](${CHAT_URL}): WhatsApp inbox for sales and support\n\n## Services\n${lines}\n\n## Company\n- [About](${absoluteUrl('/en/about/')})\n- [Contact](${absoluteUrl('/en/contact/')}): ${BRAND.supportEmail}\n`
);
write(
  'humans.txt',
  `/* TEAM */\nStudio: ${BRAND.company.shortNameEn} (${BRAND.company.shortNameAr})\nSite: ${SITE_URL}\nContact: ${BRAND.supportEmail}\nLocation: Cairo, Egypt\n`
);

// Static-assets headers. CSP: no inline script; form posts only to the API origin; fonts from Google Fonts like ebda.app.
write(
  '_headers',
  `/*
  X-Content-Type-Options: nosniff
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Content-Security-Policy: default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' ${API_URL}; form-action 'self' ${API_URL}; base-uri 'self'; object-src 'none'; frame-ancestors 'none'
  Permissions-Policy: camera=(), microphone=(), geolocation=()
/*.html
  Cache-Control: public, max-age=300
/site.css
  Cache-Control: public, max-age=300
/services/*
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
/img/*
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
`
);
// Build guards (Ahmad review 2026-11-30): exactly one social-links group per page, no chip frame, no <img> inside the products band.
for (const pg of pages) {
  const n = (pg.html.match(/<nav class="ebda-social"/g) ?? []).length;
  if (n !== 1) throw new Error(`${pg.path}: expected exactly one social-links group, found ${n}`);
  if (pg.html.includes('ebda-social-chip'))
    throw new Error(`${pg.path}: social chip frame is banned (bare glyphs only)`);
  const band =
    pg.html.match(/<section class="sec sec-products" id="products">[\s\S]*?<\/section>/)?.[0] ?? '';
  if (/<img\b/.test(band)) throw new Error(`${pg.path}: the products band must not contain <img>`);
}
console.log(`company site built: ${pages.length} pages -> ${out}`);
