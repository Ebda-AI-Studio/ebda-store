import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { BRAND, SOCIAL_SAME_AS } from '../../packages/shared/src/brand';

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
      for (const s of scripts) expect(s, f).toMatch(/src="\/(?:contact|hero-tone)\.js"/);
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

  it('home hero is the studio agents building a feature: a night hero with an <ol> of 5 real-text stages, an example pill, the product result, no image, no screenshot', () => {
    for (const [file, first, last, pill] of [
      ['index.html', 'التخطيط', 'النشر', 'مثال'],
      ['en/index.html', 'Plan', 'Ship', 'Example'],
    ]) {
      const html = read(file);
      const hero = /<section class="hero hero-night">(.*?)<\/section>/s.exec(html)![1];
      const ol = /<ol class="build-rows">(.*?)<\/ol>/s.exec(hero)![1];
      expect(ol.match(/<li[ >]/g)).toHaveLength(5);
      expect(ol).toContain(first);
      expect(ol).toContain(last);
      // the working label is decoration: a screen reader reads the finished state only
      expect(ol.match(/class="b-w" aria-hidden="true"/g)).toHaveLength(5);
      expect(hero).toContain(`<span class="build-tag">${pill}</span>`);
      expect(hero).toContain('class="ebda-ticket"');
      expect(hero).not.toMatch(/<img|<picture|<video/);
      expect(html).toContain('<script src="/hero-tone.js" defer></script>');
    }
  });

  it('hero motion is CSS only, once, and complete under reduced motion', () => {
    const css = read('site.css');
    const outside = css.replace(
      /@media \(prefers-reduced-motion: no-preference\) \{(?:[^{}]|\{[^{}]*\})*\}/g,
      ''
    );
    // every build-console animation sits under no-preference, so reduced motion shows the finished rows
    expect(outside).not.toMatch(/\.(?:build|b-w|b-ok)[^{]*\{[^}]*animation/);
    expect(css).toMatch(/\.b-w\s*\{\s*display:\s*none;/);
    expect(css).not.toMatch(/animation-iteration-count:\s*infinite|\binfinite\b/);
  });

  it('the CSP has no style-src unsafe-inline, so no page ships an inline style attribute (the build order is :nth-child)', () => {
    const csp = /Content-Security-Policy: ([^\n]+)/.exec(read('_headers'))?.[1] ?? '';
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toMatch(/style-src[^;]*unsafe-inline/);
    for (const f of walk(OUT).filter(x => x.endsWith('.html')))
      expect(stripScripts(readFileSync(f, 'utf8')), f).not.toMatch(/\sstyle=/);
    expect(read('site.css')).toMatch(/\.build-rows li:nth-child\(3\)\s*\{\s*--i:\s*2;/);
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
