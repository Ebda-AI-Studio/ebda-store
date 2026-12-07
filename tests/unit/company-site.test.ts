import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { STORE_PHOTOS, pageIssues } from '../../apps/company/src/build-guards';
import { PIECES } from '../../apps/company/src/storefront';
import { BRAND, SOCIAL_SAME_AS } from '../../packages/shared/src/brand';
import { cssIssues, demoRasterIssues } from '../../packages/shared/src/foundation/design-guards';
import { DAHAB_PRODUCTS } from '../../scripts/dahab-demo/catalogue.mjs';

/** ebdaaistudio.com (apps/company, Ruling DOMAINS-1): the built static site. */
const OUT = 'apps/company/out';
const read = (p: string) => readFileSync(join(OUT, p), 'utf8');
/** Drops every <script ...>...</script ...> block (any case) by scanning, not by regex, so no closing-tag variant can survive. */
const stripScripts = (html: string): string => {
  let out = '';
  let i = 0;
  const lower = html.toLowerCase();
  for (;;) {
    const open = lower.indexOf('<script', i);
    if (open === -1) return out + html.slice(i);
    out += html.slice(i, open);
    const close = lower.indexOf('</script', open);
    if (close === -1) return out;
    const end = lower.indexOf('>', close);
    if (end === -1) return out;
    i = end + 1;
  }
};
const walk = (d: string): string[] =>
  readdirSync(d).flatMap(f =>
    statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]
  );

beforeAll(() => {
  execFileSync('npx', ['tsx', 'scripts/build.ts'], { cwd: 'apps/company', stdio: 'pipe' });
}, 120_000);

const PATHS = [
  '',
  'services/',
  'services/design/',
  'services/events/',
  'services/marketing/',
  'about/',
  'contact/',
  'how-we-build/',
];

describe('company site pages', () => {
  it.each(PATHS)('Arabic /%s and English /en/%s exist, with the right lang + dir', p => {
    const ar = read(`${p}index.html`);
    const en = read(`en/${p}index.html`);
    expect(ar).toContain('<html lang="ar" dir="rtl">');
    expect(en).toContain('<html lang="en" dir="ltr">');
    expect(ar).toContain(`<link rel="canonical" href="https://${BRAND.hosts.company}/${p}">`);
    expect(en).toContain(`hreflang="ar" href="https://${BRAND.hosts.company}/${p}"`);
  });

  it('serves the exact service paths ebda.app will 301 to', () => {
    for (const id of ['design', 'events', 'marketing'])
      expect(existsSync(join(OUT, `services/${id}/index.html`))).toBe(true);
  });

  it('every page parses its JSON-LD; service pages carry Service + FAQPage; the org is the studio', () => {
    for (const f of walk(OUT).filter(f => f.endsWith('index.html'))) {
      const html = readFileSync(f, 'utf8');
      const m = /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html);
      expect(m, f).not.toBeNull();
      const g = JSON.parse(m![1]) as { '@graph': { '@type': string; name?: string }[] };
      expect(
        g['@graph'].some(n => n['@type'] === 'Organization' && n.name === BRAND.company.shortNameEn)
      ).toBe(true);
      if (/services\/(design|events|marketing)\//.test(f)) {
        const types = g['@graph'].map(n => n['@type']);
        expect(types).toContain('Service');
        expect(types).toContain('FAQPage');
      }
    }
  });

  it('has no inline script (only JSON-LD data), no tracking, and no provider names', () => {
    for (const f of walk(OUT).filter(f => f.endsWith('.html'))) {
      const html = readFileSync(f, 'utf8');
      const scripts = [...html.matchAll(/<script(?![^>]*application\/ld\+json)[^>]*>/g)].map(
        x => x[0]
      );
      for (const s of scripts) expect(s, f).toMatch(/src="\/(?:contact|hero-tone|hero-film)\.js"/);
      // visible copy only: the Organization `sameAs` list legitimately holds the studio's social profile URLs
      expect(
        stripScripts(html).replace(/<a class="ebda-social-link".*?<\/a>/gs, ''),
        f
      ).not.toMatch(/cloudflare|gemini|posthog|facebook/i);
    }
  });

  it('internal links resolve to built files', () => {
    const exists = (u: string) => {
      const clean = u.split('#')[0].split('?')[0];
      if (!clean || !clean.startsWith('/')) return true;
      return existsSync(join(OUT, clean)) && statSync(join(OUT, clean)).isFile()
        ? true
        : existsSync(join(OUT, clean, 'index.html'));
    };
    for (const f of walk(OUT).filter(f => f.endsWith('.html'))) {
      for (const m of readFileSync(f, 'utf8').matchAll(/(?:href|src)="(\/[^"]*)"/g))
        expect(exists(m[1]), `${f} -> ${m[1]}`).toBe(true);
    }
  });

  it('the contact form posts to the existing public enquiry endpoint, with the honeypot and the company marker', () => {
    const html = read('contact/index.html');
    expect(html).toContain(`action="https://${BRAND.domains.api}/api/v1/public/contact/enquiry"`);
    expect(html).toContain('name="website"');
    expect(html).toContain('name="site" value="company"');
    expect(read('_headers')).toContain(`form-action 'self' https://${BRAND.domains.api}`);
  });

  it('sitemap, robots, llms.txt and security.txt are present and point at the company origin', () => {
    expect(read('sitemap.xml').match(/<loc>/g)).toHaveLength(PATHS.length * 2);
    expect(read('robots.txt')).toContain(`Sitemap: https://${BRAND.hosts.company}/sitemap.xml`);
    expect(read('llms.txt')).toContain(BRAND.company.shortNameEn);
    expect(read('.well-known/security.txt')).toContain(
      `https://${BRAND.hosts.company}/.well-known/security.txt`
    );
  });

  it('English pages use no Arabic text, and the legal links go to the ebda.app documents', () => {
    expect(stripScripts(read('en/index.html')).replace(/<a class="lang".*?<\/a>/g, '')).not.toMatch(
      /[؀-ۿ]/
    );
    expect(read('index.html')).toContain('https://ebda.app/privacy/');
    expect(read('en/index.html')).toContain('https://ebda.app/en/legal/');
  });

  it('link audit: no dead anchors, no duplicate target inside one nav/column block, language switch lands on the equivalent page', () => {
    for (const f of walk(OUT).filter(f => f.endsWith('index.html'))) {
      const html = readFileSync(f, 'utf8');
      expect(html, f).not.toMatch(/href="#?"/);
      for (const block of html.matchAll(/<(?:ul|nav)[^>]*>(.*?)<\/(?:ul|nav)>/gs)) {
        const hrefs = [...block[1].matchAll(/href="([^"]+)"/g)].map(m => m[1]);
        expect(new Set(hrefs).size, `${f}: duplicate link in one block`).toBe(hrefs.length);
      }
      const sw = /<a class="lang" href="([^"]+)" hreflang="(ar|en)"/.exec(html);
      expect(sw, f).not.toBeNull();
      const here = f.slice(OUT.length + 1).replace(/index\.html$/, '');
      const expected = here.startsWith('en/') ? '/' + here.slice(3) : '/en/' + here;
      expect(sw![1], f).toBe(expected);
    }
  });

  it('the home speaks to a business owner: no builders’ words, no provider or competitor names, one gold button in the first screen', () => {
    const text = (f: string) => {
      const main = /<main id="main">(.*?)<\/main>/s.exec(read(f))![1];
      return main.replace(/<[^>]*>/g, ' ');
    };
    const banned =
      /\b(?:commits?|PR|CI|repo(?:sitory)?|deploy\w*|agents?|MCP|stack|API|GitHub|Google|Shopify)\b|ريبو|وكيل|وكلاء/i;
    expect('اتفتح الـ PR').toMatch(banned); // negative control
    for (const f of ['index.html', 'en/index.html']) {
      expect(text(f), f).not.toMatch(banned);
      const html = read(f);
      expect(html.match(/class="btn btn-gold/g), f).toHaveLength(1);
      expect(html, f).toContain('href="#contact"');
      expect(html, f).toContain('id="contact"');
      // the work record is one small link away, never in the menu
      expect(/<header.*?<\/header>/s.exec(html)![0], f).not.toContain('how-we-build');
      expect(html.match(/how-we-build\//g), f).toHaveLength(1);
    }
  });

  it('the product visual is HTML, and its names and prices are the demo catalogue’s fixed prices', () => {
    for (const p of PIECES) {
      const src = DAHAB_PRODUCTS.find(x => x.slug === p.slug)!;
      expect(src.gold, p.slug).toBeUndefined(); // gold-rate pieces only carry placeholder prices
      expect([src.nameAr, src.name, src.price], p.slug).toEqual([p.ar, p.en, p.egp * 100]);
      expect(src.images).toContain(`${p.photo}.webp`);
    }
    for (const f of walk(OUT).filter(x => x.endsWith('.html') || x.endsWith('.css')))
      expect(demoRasterIssues(readFileSync(f, 'utf8')), f).toEqual([]);
    expect(existsSync(join(OUT, 'store'))).toBe(false); // the v2 demo-store screenshots are gone
  });

  it('the home’s only images are the demo store’s own photos, by exact file name (a screenshot in the same folder fails)', () => {
    const photos = STORE_PHOTOS;
    const strangers = (html: string) =>
      [...html.matchAll(/<(?:img|source)\b[^>]*>/g)]
        .flatMap(m => [...m[0].matchAll(/\bsrc(?:set)?="([^"]+)"/g)])
        .flatMap(m => m[1].split(',').map(s => s.trim().split(/\s+/)[0]))
        .filter(u => !photos.has(u));
    expect(strangers('<img src="/storefront/home-screen.webp">')).toHaveLength(1); // negative control
    for (const f of ['index.html', 'en/index.html']) expect(strangers(read(f)), f).toEqual([]);
    expect(read('home.css')).not.toMatch(/url\(/);
  });

  it('build guard: a raster in the products band fails, and so does a home without the band', () => {
    const html = read('index.html');
    expect(pageIssues('/', html)).toEqual([]);
    expect(
      pageIssues('/', html.replace('<article class="product">', '<img src="/storefront/x.webp">'))
    ).toEqual(["/: /storefront/x.webp is not one of the demo store's product photos"]);
    expect(pageIssues('/', html.replace('id="products"', 'id="renamed"'))).toHaveLength(1);
    // Ebda Chat: the button talks to us, never signs up (new merchants cannot connect a number by themselves yet)
    const chat = /<article class="product" id="chat">.*?<\/article>/s.exec(html)![0];
    expect(chat).toContain('كلّمنا عن ابدأ شات');
    expect(chat).toContain('مثال للتوضيح');
    expect(chat).not.toMatch(/ابدأ دلوقتي|سجّل|اشترك|chat\.ebda\.app|wa\.ebda\.app/);
  });

  it('home motion: one scroll-driven move, only under no-preference, nothing looping', () => {
    const css = read('home.css');
    expect(css.match(/animation\s*:/g)).toHaveLength(1);
    expect(css.indexOf('animation:')).toBeGreaterThan(
      css.indexOf('@media (prefers-reduced-motion: no-preference)')
    );
    expect(read('site.css')).not.toMatch(/animation\s*:/);
    expect(css).not.toMatch(/\binfinite\b/);
    expect(cssIssues(css)).toEqual([]);
  });

  it('/how-we-build is a real work record: every number comes from record.json, and the record is internally true', () => {
    const rec = JSON.parse(readFileSync('apps/company/src/record.json', 'utf8'));
    expect(rec.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rec.pr.url).toContain('https://github.com/Ebda-AI-Studio/ebda-store/pull/');
    const times = rec.events.map((e: { at: string }) => Date.parse(e.at));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(rec.events.at(-1).kind).toBe('live');
    expect(rec.phases[0].from).toBe(0);
    expect(rec.phases.at(-1).to).toBe(1);
    rec.phases
      .slice(1)
      .forEach((p: { from: number }, i: number) => expect(p.from).toBe(rec.phases[i].to));
    expect(Math.round((times.at(-1) - times[0]) / 1000)).toBe(Math.round(rec.totalSeconds));
    for (const f of ['how-we-build/index.html', 'en/how-we-build/index.html']) {
      const html = read(f);
      expect(html.match(/<tr[ >]/g), f).toHaveLength(rec.events.length + 2); // head + decision + events
      expect(html).toContain(`PR #${rec.pr.number}`);
      expect(html).toContain(rec.numbers.merged30.value.toLocaleString('en-US'));
      expect(html).toContain(rec.numbers.testFiles.value.toLocaleString('en-US'));
      expect(html).toContain('<link rel="stylesheet" href="/record.css">');
    }
    const css = read('record.css');
    const generated = css.slice(css.indexOf('/* generated by'));
    expect(generated.match(/\.seg-/g)).toHaveLength(rec.phases.length);
    expect(generated.match(/\.tk-/g)).toHaveLength(rec.events.length);
    expect(css).toMatch(/\.rec-curtain\s*\{\s*display:\s*none;/); // reduced motion: the record is simply there
    expect(css.match(/animation\s*:/g)).toHaveLength(1);
  });

  it('the CSP has no style-src unsafe-inline, so no page ships an inline style attribute', () => {
    const csp = /Content-Security-Policy: ([^\n]+)/.exec(read('_headers'))?.[1] ?? '';
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toMatch(/style-src[^;]*unsafe-inline/);
    for (const f of walk(OUT).filter(x => x.endsWith('.html')))
      expect(stripScripts(readFileSync(f, 'utf8')), f).not.toMatch(/\sstyle=/);
  });

  it('social links: bare official marks, once per page, only real profiles, accessible name, new tab with noopener, no X', () => {
    const ar = read('contact/index.html');
    // one social-links group per page, in the footer; no chip frame
    for (const f of walk(OUT).filter(f => f.endsWith('.html'))) {
      const html = readFileSync(f, 'utf8');
      expect((html.match(/<nav class="ebda-social"/g) ?? []).length, f).toBe(1);
      expect(html, f).not.toContain('ebda-social-chip');
    }
    expect(ar).not.toContain('<h2>تابعنا</h2>');
    const chips = [
      ...ar.matchAll(
        /<a class="ebda-social-link" href="([^"]+)" aria-label="([^"]+)" rel="me noopener" target="_blank">/g
      ),
    ];
    const urls = chips.map(c => c[1]);
    for (const u of SOCIAL_SAME_AS) expect(urls).toContain(u);
    expect(urls.some(u => u.startsWith('https://wa.me/'))).toBe(true);
    expect(urls.some(u => /twitter\.com|x\.com/.test(u))).toBe(false);
    expect(chips.map(c => c[2])).toContain('إنستجرام ابدأ ستوديو للذكاء الاصطناعي');
    expect(read('en/index.html')).toContain('aria-label="Ebda AI Studio on LinkedIn"');
    for (const hex of ['#FF0069', '#0866FF', '#0A66C2', '#FF0000', '#25D366', '#000000'])
      expect(ar).toContain(`fill="${hex}"`);
    expect(read('site.css')).toMatch(
      /\.ebda-social-link\s*\{[^}]*inline-size:\s*var\(--ebda-chip-size\)/s
    );
    expect(read('site.css')).not.toMatch(/\.ebda-social-chip\s*\{/);
    expect(read('site.css')).toContain('--ebda-chip-size: 44px');
  });
});
