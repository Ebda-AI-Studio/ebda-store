/**
 * Sitemap honesty (review finding on #1168): a legal page the merchant switched off answers 410, so the store's
 * sitemap must not list it (both languages when locale paths are on). The list is the one the footer reads
 * (`disabledCmsSlugs` through `resolveBottomBar`), plus `returns` when the returns feature is known to be off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hostRef = { host: 'legal-a.example' };
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('next/headers', () => ({
  headers: async () => ({ get: (k: string) => (k === 'x-store-domain' ? hostRef.host : null) }),
}));
vi.mock('../../apps/web/src/lib/api', () => ({ API_URL: 'https://api.test' }));

import sitemap from '../../apps/web/src/app/sitemap';

function world(extras: { disabledCmsSlugs?: string[]; enabledFeatures?: string[] }) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
      if (url.pathname.endsWith('/public/store/resolve'))
        return json({
          success: true,
          data: {
            store: { id: 's1', slug: 'shop', enabledFeatures: extras.enabledFeatures },
            enabledFeatures: extras.enabledFeatures,
            disabledCmsSlugs: extras.disabledCmsSlugs,
          },
        });
      if (url.pathname.endsWith('/public/products'))
        return json({ data: { products: [], meta: { totalPages: 1 } } });
      return { ok: false, status: 404, json: async () => ({}) };
    })
  );
}

const paths = async () => (await sitemap()).map(e => new URL(e.url).pathname);
const LEGAL = ['privacy', 'terms', 'shipping', 'returns'];

describe('sitemap: merchant-disabled legal pages', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    delete process.env.STOREFRONT_LOCALE_PATHS;
    delete process.env.STOREFRONT_LOCALE_PATHS_STORES;
  });
  afterEach(() => {
    delete process.env.STOREFRONT_LOCALE_PATHS;
    delete process.env.STOREFRONT_LOCALE_PATHS_STORES;
  });

  it('lists every legal page when none is disabled', async () => {
    hostRef.host = 'legal-a.example';
    world({ disabledCmsSlugs: [] });
    const p = await paths();
    for (const s of LEGAL) expect(p).toContain(`/${s}`);
  });

  it('leaves a disabled page out and keeps the enabled ones', async () => {
    hostRef.host = 'legal-b.example';
    world({ disabledCmsSlugs: ['privacy', 'returns'] });
    const p = await paths();
    expect(p).not.toContain('/privacy');
    expect(p).not.toContain('/returns');
    expect(p).toContain('/terms');
    expect(p).toContain('/shipping');
    expect(p).toContain('/about');
  });

  it('a store whose returns feature is off does not list /returns (as its footer)', async () => {
    hostRef.host = 'legal-c.example';
    world({ disabledCmsSlugs: [], enabledFeatures: ['products'] });
    expect(await paths()).not.toContain('/returns');
  });

  it('both languages: the disabled page is absent under /ar and /en, the enabled one present in both', async () => {
    process.env.STOREFRONT_LOCALE_PATHS = 'true';
    process.env.STOREFRONT_LOCALE_PATHS_STORES = 'all';
    hostRef.host = 'legal-d.example';
    world({ disabledCmsSlugs: ['terms'] });
    const p = await paths();
    for (const l of ['ar', 'en']) {
      expect(p).not.toContain(`/${l}/terms`);
      expect(p).toContain(`/${l}/privacy`);
    }
  });
});
