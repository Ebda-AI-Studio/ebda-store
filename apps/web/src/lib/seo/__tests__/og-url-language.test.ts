import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const headerMap = new Map<string, string>();
vi.mock('next/headers', () => ({
  headers: async () => ({ get: (k: string) => headerMap.get(k) ?? null }),
}));

import { withLocaleAlternates, withLocaleOgUrl } from '../locale-alternates';

const store = { slug: 'amelia', domain: 'ameliaaurum.com', settings: { defaultLanguage: 'ar' } };

describe('og:url carries the page language (3339)', () => {
  beforeEach(() => {
    headerMap.clear();
  });

  it('a page with its own openGraph: og:url equals the canonical, with /ar', async () => {
    headerMap.set('x-locale-path', 'ar');
    headerMap.set('x-locale-rest', '/products/ring');
    const meta = await withLocaleAlternates(
      {
        alternates: { canonical: 'https://ameliaaurum.com/products/ring' },
        openGraph: { url: 'https://ameliaaurum.com/products/ring', title: 'Ring' },
      },
      store,
      '/products/ring'
    );
    expect(meta.alternates?.canonical).toBe('https://ameliaaurum.com/ar/products/ring');
    expect(meta.openGraph?.url).toBe(meta.alternates?.canonical);
    expect(meta.openGraph?.title).toBe('Ring');
  });

  it('the layout default: home in /en and /ar categories get their own prefixed url', async () => {
    headerMap.set('x-locale-path', 'en');
    headerMap.set('x-locale-rest', '/');
    const home = await withLocaleOgUrl({ openGraph: { url: 'https://ameliaaurum.com' } }, store);
    expect(home.openGraph?.url).toBe('https://ameliaaurum.com/en');
    headerMap.set('x-locale-path', 'ar');
    headerMap.set('x-locale-rest', '/categories');
    const cats = await withLocaleOgUrl({ openGraph: { url: 'https://ameliaaurum.com' } }, store);
    expect(cats.openGraph?.url).toBe('https://ameliaaurum.com/ar/categories');
  });

  it('an ordinary unprefixed page is untouched', async () => {
    const m = { openGraph: { url: 'https://ameliaaurum.com' } };
    expect(await withLocaleOgUrl(m, store)).toBe(m);
  });
});

describe('the layouts and the menu call the helpers (3339, 3413)', () => {
  // Wiring guard: the helpers above are only worth anything while the root layout / the chrome call them.
  const read = (p: string) => readFileSync(join(__dirname, '../../..', p), 'utf8');
  it('both root layouts pass their metadata through withLocaleOgUrl', () => {
    expect(read('app/layout.tsx')).toMatch(/withLocaleOgUrl\(\s*buildStorefrontMetadata/);
    expect(read('app/tenant-store/[tenant]/[locale]/layout.tsx')).toMatch(
      /withLocaleOgUrl\(\s*buildStorefrontMetadata/
    );
  });
  it('ShopChrome drops the hidden About link; the PO pages read the API field `total`', () => {
    expect(read('components/ShopChrome.tsx')).toContain('withoutHiddenAbout(');
    const po = '../../admin/src/app/stores/[id]/stock/purchase-orders';
    expect(read(`${po}/[poId]/page.tsx`)).toContain('po.total');
    expect(read(`${po}/[poId]/page.tsx`)).not.toContain('totalCost)');
  });
});
