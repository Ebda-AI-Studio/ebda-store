import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { STORE_PHOTOS, pageIssues } from '../../apps/company/src/build-guards';
import { PIECES, RING } from '../../apps/company/src/storefront';
import { HERO_MEDIA, filmHtml } from '../../apps/company/src/hero-media';
import { home } from '../../apps/company/src/render';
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

const PATHS = ['', 'services/', 'services/marketing/', 'about/', 'contact/'];

describe('company site pages', () => {
  it.each(PATHS)('Arabic /%s and English /en/%s exist, with the right lang + dir', p => {
    const ar = read(`${p}index.html`);
    const en = read(`en/${p}index.html`);
    expect(ar).toContain('<html lang="ar" dir="rtl">');
    expect(en).toContain('<html lang="en" dir="ltr">');
    expect(ar).toContain(`<link rel="canonical" href="https://${BRAND.hosts.company}/${p}">`);
    expect(en).toContain(`hreflang="ar" href="https://${BRAND.hosts.company}/${p}"`);
  });

  it('serves the marketing page ebda.app 301s to, and design and events are gone (STUDIO-SERVICES-1): redirects, not pages, not in the sitemap', () => {
    expect(existsSync(join(OUT, 'services/marketing/index.html'))).toBe(true);
    const redirects = read('_redirects');
    const sitemap = read('sitemap.xml');
    for (const id of ['design', 'events']) {
      expect(existsSync(join(OUT, `services/${id}`)), id).toBe(false);
      expect(existsSync(join(OUT, `en/services/${id}`)), id).toBe(false);
      for (const pre of ['', '/en'])
        for (const slash of ['', '/'])
          expect(redirects).toContain(`${pre}/services/${id}${slash} ${pre}/services/ 301`);
      expect(sitemap).not.toContain(`/services/${id}`);
    }
    for (const f of walk(OUT).filter(x => /\.(html|txt)$/.test(x))) {
      const t = readFileSync(f, 'utf8');
      expect(t, f).not.toMatch(
        /services\/(design|events)|ابدأ (ديزاين|إيفنتس)|Ebda (Design|Events)/
      );
    }
    // the contact form no longer offers the two topics, and the structured data offers exactly software, AI and marketing
    for (const f of ['contact/index.html', 'en/contact/index.html'])
      expect(read(f)).not.toMatch(/value="(design|events)"/);
    const g = JSON.parse(
      /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(read('en/index.html'))![1]
    ) as { '@graph': { '@type': string; makesOffer?: { itemOffered: { name: string } }[] }[] };
    const offers = g['@graph'].find(n => n['@type'] === 'Organization')!.makesOffer!;
    expect(offers.map(o => o.itemOffered.name)).toEqual([
      'Software, including online stores',
      'Artificial intelligence, including training and advice',
      'Marketing',
    ]);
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
      if (/services\/marketing\//.test(f)) {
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
      for (const s of scripts)
        expect(s, f).toMatch(/src="\/(?:contact|menu|hero-tone|hero-film)\.js"/);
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

  it('the ring page shows the catalogue’s own options, metals, size list, price and description', () => {
    const src = DAHAB_PRODUCTS.find(x => x.slug === RING.piece.slug)!;
    const opt = (n: string) => src.options!.find(o => o.name === n)!;
    expect(opt('Size').values.map(v => v.value)).toEqual(RING.sizes);
    expect(opt('Metal').values.map(v => v.value.toLowerCase().split(' ')[0])).toEqual(RING.metals);
    expect([src.description, src.descriptionAr]).toEqual([RING.en.desc, RING.ar.desc]);
    expect(src.price).toBe(RING.piece.egp * 100);
    expect(src.images).toContain(`${RING.piece.photo}.webp`);
    for (const [f, l] of [
      ['index.html', 'ar'],
      ['en/index.html', 'en'],
    ] as const) {
      const html = read(f);
      expect(html).toContain(RING[l].desc);
      for (const s of RING.sizes) expect(html).toContain(`<span>${s}</span>`);
      for (const m of RING.metals) expect(html).toContain(`metal-${m}`);
    }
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
    // Ebda Chat is not open to merchants yet: it says "opens soon" and the button asks to be told, never signs up
    const chat = /<article class="product" id="chat">.*?<\/article>/s.exec(html)![0];
    expect(chat).toContain('هيفتح قريب');
    expect(chat).toContain('قولولي لما ابدأ شات يفتح');
    expect(chat).toContain('topic=want-chat');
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

  it('the how-we-build page is gone (COMPANY-NO-BUILD-PAGE-1): no page, no data, no link, not in sitemap, llms or structured data', () => {
    for (const f of ['how-we-build', 'en/how-we-build'])
      expect(existsSync(join(OUT, f)), f).toBe(false);
    for (const f of ['record.css']) expect(existsSync(join(OUT, f)), f).toBe(false);
    expect(existsSync('apps/company/src/record.json')).toBe(false);
    for (const f of walk(OUT).filter(x => /\.(html|xml|txt|css|js)$/.test(x)))
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/how-we-build|record\.css|class="rec[ "-]/);
  });

  it('the CSP lets the Cloudflare analytics beacon load and report, by exact host, and nothing wider', () => {
    const csp = /Content-Security-Policy: (.*)/.exec(read('_headers'))![1];
    const dir = (n: string) =>
      csp
        .split(';')
        .map(x => x.trim())
        .find(x => x.startsWith(`${n} `))!;
    expect(dir('script-src')).toBe("script-src 'self' https://static.cloudflareinsights.com");
    expect(dir('connect-src')).toContain('https://cloudflareinsights.com');
    expect(csp).not.toMatch(/\*|unsafe-inline|unsafe-eval/);
    expect(dir('default-src')).toBe("default-src 'self'");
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

describe('home hero media (COMPANY-HERO-NO-DRAWING-1)', () => {
  const demoStore = (html: string) => (html.match(/class="sf-hero"/g) ?? []).length;
  const film = {
    kind: 'film',
    poster: '/hero/p.webp',
    src: '/hero/f.mp4',
    width: 1920,
    height: 1080,
  } as const;
  const label = { pause: 'Pause', play: 'Play' };
  const band = (html: string) => html.indexOf('id="products"');

  it('the film is switched off: the hero is type only', () => {
    expect(HERO_MEDIA.kind).toBe('none');
  });

  it('type only: no picture, drawing, svg scene or video in the hero; the demo store once, in the store section', () => {
    for (const l of ['ar', 'en'] as const) {
      const html = home(l, { kind: 'none' }).html;
      const hero = html.slice(html.indexOf('<section class="hero-home'), band(html));
      expect(hero).toContain('ebda-hero-type');
      expect(hero).not.toMatch(/<(img|svg|video|picture|canvas)\b/);
      expect(html).not.toContain('hero-film.js');
      expect(demoStore(html)).toBe(1);
      expect(html.indexOf('sf-hero')).toBeGreaterThan(band(html));
      expect(html).not.toMatch(/ style="/);
    }
    // no leftover of the rejected drawing anywhere in the build
    for (const f of walk(OUT).filter(x => /\.(html|css|js)$/.test(x)))
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/film-scene|sc-shutter|sc-sun|sc-dawn/);
  });

  it('film (switched off): poster + silent video that autoplays only without reduced motion, quiet dark area, store stays in its section', () => {
    const html = home('en', film).html;
    expect(html).toContain('<video muted playsinline autoplay');
    expect(html).toContain('media="(prefers-reduced-motion: no-preference)"');
    expect(html).toContain('<img src="/hero/p.webp"');
    expect(html).toContain('hero-film');
    expect(html).toContain('/hero-film.js');
    expect(demoStore(html)).toBe(1);
    expect(html.indexOf('sf-hero')).toBeGreaterThan(band(html));
    expect(filmHtml(film, label)).toContain('data-play="Play"');
    expect(filmHtml(film, label)).toContain('class="film-btn" hidden');
    const css = read('home.css');
    expect(css).toMatch(/\.hero-film::before/); // the quiet dark area behind the text
  });
});

describe('marketing page, About and tap targets (STUDIO-SERVICES-1)', () => {
  const mainText = (f: string) =>
    /<main id="main">(.*?)<\/main>/s.exec(read(f))![1].replace(/<[^>]*>/g, ' ');

  it('the marketing page is short and photo-free: four things, four steps, at most four questions, one contact button', () => {
    for (const f of ['services/marketing/index.html', 'en/services/marketing/index.html']) {
      const html = read(f);
      const main = /<main id="main">(.*?)<\/main>/s.exec(html)![1];
      expect(main, f).not.toMatch(/<(img|picture|video|figure|svg)\b/);
      expect(html, f).not.toContain('/services/marketing-');
      expect((main.match(/<li><h3>/g) ?? []).length, f).toBe(8); // 4 things + 4 steps
      expect((main.match(/<details>/g) ?? []).length, f).toBeLessThanOrEqual(4);
      expect(main.match(/class="btn btn-gold/g), f).toHaveLength(1);
      // no prices, guarantees or numbers we cannot prove
      expect(mainText(f), f).not.toMatch(/\d|guarantee|ضمان|مضمون/i);
    }
    expect(existsSync(join(OUT, 'services/marketing-hero-640.webp'))).toBe(false);
    expect(existsSync('apps/company/public/services')).toBe(false);
  });

  it('About lists marketing next to software and AI, in both languages', () => {
    expect(mainText('about/index.html')).toContain('التسويق');
    expect(mainText('en/about/index.html')).toMatch(/Marketing/);
  });

  it('stand-alone links and small buttons are 44 px tall (header links, footer links, .btn-sm, consent line)', () => {
    const css = read('site.css');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
      m => [m[1].split(',').map(s => s.trim()), m[2]] as const
    );
    const body = (sel: string) => {
      const found = rules.filter(([sels]) => sels.includes(sel)).map(r => r[1]);
      expect(found.length, sel).toBeGreaterThan(0);
      return found.join('\n');
    };
    for (const sel of [
      '.nav a',
      '.menu a',
      '.btn-sm',
      '.foot a',
      '.cf-consent',
      '.cf-consent a',
      '.contact-side a',
    ])
      expect(body(sel), sel).toMatch(/min-height:\s*44px/);
    expect(css).not.toMatch(/\.foot li\s*\{[^}]*padding:\s*5px/);
  });

  it('the ring photo is not lazy (a 6 KB file, so it is always there when the reader gets to it)', () => {
    for (const f of ['index.html', 'en/index.html'])
      expect(read(f), f).toMatch(
        /<img src="\/storefront\/ring-silver-1024\.webp"(?![^>]*loading="lazy")/
      );
  });
});
