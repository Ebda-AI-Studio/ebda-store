/**
 * Ruling MKT-1130-SERVICES-1 + DOMAINS-1130: ebda.app sells software only. The marketing, design and events service lines and the
 * /services index live on the company site now. This pins (a) the old URLs 301 to the matching company-site page, in every
 * slash form, both locales; (b) no marketing source, shared brand data, workflow or public file still mentions the removed lines;
 * (c) every page's no-slash form is a 308 (audit G7).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { BRAND } from '../../packages/shared/src/brand';
import { SITE_PAGES } from '../../apps/marketing/src/lib/site';

const ROOT = path.resolve(__dirname, '../..');
const MKT = path.join(ROOT, 'apps/marketing');
const rules = readFileSync(path.join(MKT, 'public/_redirects'), 'utf8')
  .split('\n')
  .filter(l => l.trim() && !l.startsWith('#'))
  .map(l => l.trim().split(/\s+/) as [string, string, string]);
const rule = (from: string) => rules.find(r => r[0] === from);

describe('old /services URLs go to the company site', () => {
  const co = `https://${BRAND.hosts.company}`;
  it('the company base is one constant', () => expect(co).toBe('https://ebdaaistudio.com'));
  for (const [prefix, target] of [
    ['', ''],
    ['/en', '/en'],
    ['/ar', ''],
  ] as const) {
    for (const sub of ['', '/marketing', '/design', '/events']) {
      for (const slash of ['', '/']) {
        const from = `${prefix}/services${sub}${slash}`;
        // design and events have no page on the company site any more: straight to the index, never a second hop.
        const to = sub === '/design' || sub === '/events' ? '' : sub;
        it(`${from} -> ${co}${target}/services${to}/ (301)`, () => {
          const r = rule(from);
          expect(r, from).toBeTruthy();
          expect(r![1]).toBe(`${co}${target}/services${to}/`);
          expect(r![2]).toBe('301');
        });
      }
    }
    it(`${prefix}/services/* catches any other old path`, () => {
      expect(rule(`${prefix}/services/*`)![1]).toBe(`${co}${target}/services/`);
    });
  }
});

describe('no page exists for the removed lines', () => {
  it('no /services route, no service-line files, no images', () => {
    for (const p of [
      'src/app/(ar)/services',
      'src/app/(en)/en/services',
      'public/services',
      'src/lib/service-lines.ts',
      'src/lib/service-lines-content.ts',
      'src/lib/services-page.ts',
      'src/components/ServiceLinePage.tsx',
      'src/components/ServicesIndexPage.tsx',
      'scripts/service-lines-postbuild.ts',
    ])
      expect(existsSync(path.join(MKT, p)), p).toBe(false);
    expect((SITE_PAGES as readonly string[]).some(p => p.startsWith('services'))).toBe(false);
  });
});

const BANNED =
  /EBDA_SERVICE_LINES|serviceLines|service-lines|ServiceLinePage|ServicesIndexPage|siteNavServices|\/services\/(marketing|design|events)|ابدأ ماركتنج|ابدأ ديزاين|ابدأ إيفنتس|Ebda (Marketing|Design|Events)\b/;
const walk = (d: string): string[] =>
  readdirSync(d).flatMap(f => {
    const p = path.join(d, f);
    if (/node_modules|[\\/](out|\.next|dist)$/.test(p)) return [];
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

describe('nothing public or shared mentions the removed lines', () => {
  const files = [
    ...walk(path.join(MKT, 'src')),
    ...walk(path.join(MKT, 'public')).filter(f => !f.endsWith('_redirects')),
    ...walk(path.join(MKT, 'scripts')),
    path.join(MKT, 'package.json'),
    path.join(ROOT, 'packages/shared/src/brand/index.ts'),
    path.join(ROOT, 'packages/shared/src/contact-enquiry.ts'),
    ...walk(path.join(ROOT, '.github/workflows')),
  ].filter(f => /\.(ts|tsx|mjs|js|json|css|txt|yml|html|xml)$/.test(f));
  it('scans a real set of files', () => expect(files.length).toBeGreaterThan(60));
  for (const f of files)
    it(path.relative(ROOT, f), () => {
      const m = BANNED.exec(readFileSync(f, 'utf8'));
      expect(m?.[0] ?? null).toBeNull();
    });
});

describe('every page has a 308 from its no-slash form (audit G7)', () => {
  for (const p of SITE_PAGES.filter(p => p)) {
    for (const prefix of ['', '/en']) {
      it(`${prefix}/${p} -> ${prefix}/${p}/ (308)`, () => {
        const r = rule(`${prefix}/${p}`);
        expect(r?.[1]).toBe(`${prefix}/${p}/`);
        expect(r?.[2]).toBe('308');
      });
    }
  }
});
