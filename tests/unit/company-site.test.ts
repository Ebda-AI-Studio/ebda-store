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

  it('home hero is a real work record: every number on the page comes from record.json, and the record is internally true', () => {
    const rec = JSON.parse(readFileSync('apps/company/src/record.json', 'utf8'));
    expect(rec.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rec.pr.url).toContain('https://github.com/Ebda-AI-Studio/ebda-store/pull/');
    const times = rec.events.map((e: { at: string }) => Date.parse(e.at));
    expect([...times].sort((a, b) => a - b)).toEqual(times); // events are in time order
    expect(rec.events.at(-1).kind).toBe('live'); // the record ends where production starts running it
    // the phases tile the axis exactly: from 0 to 1, contiguous
    expect(rec.phases[0].from).toBe(0);
    expect(rec.phases.at(-1).to).toBe(1);
    rec.phases
      .slice(1)
      .forEach((p: { from: number }, i: number) => expect(p.from).toBe(rec.phases[i].to));
    // the total is the first commit to live, to the second
    expect(Math.round((times.at(-1) - times[0]) / 1000)).toBe(Math.round(rec.totalSeconds));
    for (const [file, ev] of [
      ['index.html', 'اتدمج في main'],
      ['en/index.html', 'Merged into main'],
    ]) {
      const html = read(file);
      const hero = /<section class="hero hero-night">(.*?)<\/section>/s.exec(html)![1];
      expect(hero.match(/<tr[ >]/g)).toHaveLength(rec.events.length + 2); // head + decision + events
      expect(hero).toContain(ev);
      expect(hero).toContain(`PR #${rec.pr.number}`);
      expect(hero).toContain(rec.numbers.merged30.value.toLocaleString('en-US'));
      expect(hero).toContain(rec.numbers.testFiles.value.toLocaleString('en-US'));
      expect(hero).toContain('class="is-live"');
      expect(hero).not.toMatch(/<img|<picture|<video|<canvas/);
      expect(html).toContain('<link rel="stylesheet" href="/record.css">');
      expect(html).toContain('<script src="/hero-tone.js" defer></script>');
    }
    // the generated stylesheet carries one width per phase and one position per event
    const css = read('record.css');
    expect(css.match(/\.seg-/g)).toHaveLength(rec.phases.length);
    expect(css.match(/\.tk-/g)).toHaveLength(rec.events.length);
  });

  it('the only hero motion is the record drawing once, CSS only, and everything is readable without it', () => {
    const css = read('site.css');
    const outside = css.replace(
      /@media \(prefers-reduced-motion: no-preference\) \{(?:[^{}]|\{[^{}]*\})*\}/g,
      ''
    );
    expect(outside).not.toMatch(/animation\s*:/); // no animation outside the no-preference block
    expect(css).toMatch(/\.rec-curtain\s*\{\s*display:\s*none;/); // reduced motion: no curtain, the record is simply there
    expect(css.match(/animation\s*:/g)).toHaveLength(1);
    expect(css).not.toMatch(/\binfinite\b/);
  });

  it('the products band shows the real product screens and no other raster; Chat is a plain line on chat.ebda.app', () => {
    const html = read('index.html');
    const band = /<section class="sec sec-products" id="products">.*?<\/section>/s.exec(html)![0];
    expect(band.match(/<img\b/g)).toHaveLength(3);
    expect(band).toContain('href="https://chat.ebda.app"');
    expect(html).not.toContain('wa.ebda.app');
    // none of the removed slop patterns comes back in the hero or the products band
    for (const bad of [
      'build-tag',
      'ebda-product-panel',
      'ebda-ticket',
      'class="facts"',
      'class="pill"',
    ])
      expect(html).not.toContain(bad);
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
