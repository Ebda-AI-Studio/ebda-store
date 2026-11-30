import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { BRAND } from '../../packages/shared/src/brand';

/** ebdaaistudio.com (apps/company, Ruling DOMAINS-1): the built static site. */
const OUT = 'apps/company/out';
const read = (p: string) => readFileSync(join(OUT, p), 'utf8');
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
    expect(ar).toContain(`<link rel="canonical" href="https://${BRAND.domains.company}/${p}">`);
    expect(en).toContain(`hreflang="ar" href="https://${BRAND.domains.company}/${p}"`);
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
      for (const s of scripts) expect(s, f).toContain('src="/contact.js"');
      // visible copy only: the Organization `sameAs` list legitimately holds the studio's social profile URLs
      expect(html.replace(/<script.*?<\/script>/gs, ''), f).not.toMatch(
        /cloudflare|gemini|posthog|facebook/i
      );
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
    expect(read('robots.txt')).toContain(`Sitemap: https://${BRAND.domains.company}/sitemap.xml`);
    expect(read('llms.txt')).toContain(BRAND.company.shortNameEn);
    expect(read('.well-known/security.txt')).toContain(
      `https://${BRAND.domains.company}/.well-known/security.txt`
    );
  });

  it('English pages use no Arabic text, and the legal links go to the ebda.app documents', () => {
    expect(
      read('en/index.html')
        .replace(/<script.*?<\/script>/gs, '')
        .replace(/<a class="lang".*?<\/a>/g, '')
    ).not.toMatch(/[؀-ۿ]/);
    expect(read('index.html')).toContain('https://ebda.app/privacy/');
    expect(read('en/index.html')).toContain('https://ebda.app/en/legal/');
  });
});
