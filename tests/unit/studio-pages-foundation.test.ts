import { BRAND } from '../../packages/shared/src/brand';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  HSTS_VALUE,
  pickStudioLang,
  renderStudioPage,
  renderStudioPageLive,
  STUDIO_COMING_SOON_LABELS,
  STUDIO_PAGE_HEADERS,
  STUDIO_REDIRECT_LABELS,
  studioHostPlan,
} from '../../packages/shared/src/studio-pages';

/**
 * F8: the studio-pages renderer moved to the foundation (`createStudioPages(BRAND, brandMarkSvg)`). These hashes were taken from the Store's
 * previous in-repo renderer on main BEFORE the swap, so a pass proves the output is byte-for-byte what ebda.app served until now.
 * (The footer year is pinned by the fake clock.)
 * v0.4.14 re-take of the 8 page hashes (headers, labels, plans unchanged): the 44 px footer links, a ready WhatsApp message and no empty
 * "coming soon" heading when no product is coming (foundation studio-pages.ts); the pages were read in ar + en at 390 and 1280 first.
 */
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const PAGES = [
  ['ar', 'not-found', undefined],
  ['en', 'not-found', undefined],
  ['ar', 'coming-soon', 'crm'],
  ['en', 'coming-soon', 'crm'],
  ['ar', 'coming-soon', 'erp'],
  ['en', 'coming-soon', 'erp'],
  ['ar', 'coming-soon', 'reserved'],
  ['en', 'coming-soon', 'reserved'],
] as const;
const GOLDEN: Record<string, string> = {
  'ar/not-found/-': '9020c5b0755cd78d618ce8960fbe10c281c3fd701ede045b2fab1dc2f611ead1',
  'en/not-found/-': '1dd64b2ed73de2df5dc6a979b4b06896fdf43760cf77ddfc1b4b1cb4272c7c22',
  'ar/coming-soon/crm': '3a43fb0ce44dcb63d4424314fc38922cf10509c520bbfd38b7e4a3b6d6b99d59',
  'en/coming-soon/crm': '942d15683fae67edb70eac65b7b98460fdf1aca9cb3be218fa662a3311c527d9',
  'ar/coming-soon/erp': 'd1b7e5ac29e2e9a11b217032eaa5c4eb1dc1c96fb30fcc6f5da15aff1254ac00',
  'en/coming-soon/erp': '40f23c351fd715f56f47dbd494d0e4aac5ff86c21d4547f119bd7095e8af9910',
  'ar/coming-soon/reserved': '63598346492a301b797cc83d9d39e78a7d3a0645de0dfa9b446998355e18b195',
  'en/coming-soon/reserved': '610d99eba85fe63a31cfe3808a9c3310f97403d5931f318982c465ad50bc8cf1',
  'ar/not-found/live': 'ef9955ce869939ef1a4a07b8bd949adf20b87dc8b45c7c1852dc20354448f02d',
  'en/not-found/live': '5d8c84cae277af30a200a22a0a0be4c87c22927e86454016f8c407f7dc52e596',
  headers: 'f400e35097625fbd808ac1dc5a36754ae7503c4d2494c31df2b63424bceabc34',
  labels: 'ef7f3c17c10b80776e17549bf1c1689a5f59e52bde43e87225e60821e09b9f69',
  plans: '86e714640179e37d87f8f0cb373b3a295b379cba463982f521e033619a3d64b4',
};

describe('studio pages: byte-identical to the pre-foundation renderer', () => {
  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-23T10:00:00Z'));
  });
  afterAll(() => vi.useRealTimers());
  it.each(PAGES)('%s %s %s', (lang, kind, product) => {
    const key = `${lang}/${kind}/${product ?? '-'}`;
    const hash = sha(renderStudioPage({ lang, kind, product }));
    expect(hash, key).toBe(GOLDEN[key] ?? `UNSET ${key}`);
  });
  // The status page's 404 uses the shell without the "what is next" group: no CRM or ERP is named there.
  it.each(['ar', 'en'] as const)('%s not-found without an upcoming product', lang => {
    const html = renderStudioPageLive({ lang, kind: 'not-found' });
    for (const p of BRAND.comingProducts) {
      expect(html).not.toContain(p.nameEn);
      expect(html).not.toContain(p.nameAr);
    }
    expect(sha(html), lang).toBe(GOLDEN[`${lang}/not-found/live`] ?? `UNSET ${lang}`);
    // the page with the group still names them (the live renderer is a real difference, not a stub)
    expect(renderStudioPage({ lang, kind: 'not-found' })).toContain(
      lang === 'ar' ? BRAND.comingProducts[0]!.nameAr : BRAND.comingProducts[0]!.nameEn
    );
  });
  it('headers, labels and host plans', () => {
    expect(sha(JSON.stringify(STUDIO_PAGE_HEADERS))).toBe(GOLDEN['headers']!);
    expect(HSTS_VALUE).toBe('max-age=31536000; includeSubDomains; preload');
    expect(sha(JSON.stringify([STUDIO_COMING_SOON_LABELS, STUDIO_REDIRECT_LABELS]))).toBe(
      GOLDEN['labels']!
    );
    const plans = ['crm', 'ERP ', 'hub', 'whatsapp', 'chat', 'wa', 'zzz', 'quote-studio'].map(
      studioHostPlan
    );
    expect(sha(JSON.stringify(plans))).toBe(GOLDEN['plans']!);
    expect([
      pickStudioLang('en-US'),
      pickStudioLang('ar'),
      pickStudioLang(null),
      pickStudioLang('fr', 'en'),
    ]).toEqual(['en', 'ar', 'ar', 'en']);
  });
});
