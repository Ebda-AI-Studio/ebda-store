import { describe, it, expect } from 'vitest';
import {
  BRAND,
  parseStoreHost,
  storeHost,
  storeOrigin,
  isBrandHost,
  isLegacyStoreHost,
  matchStoreSuffix,
  legacyStoreRedirectTarget,
  legacyStoreRedirectEnabled,
  isMachinePath,
} from '../index';

const base = (host: string, pathname = '/', search = '', method = 'GET', enabled = true) =>
  legacyStoreRedirectTarget({ host, pathname, search, method, enabled });

describe('storefront base domain (one setting)', () => {
  it('URL builders emit the BRAND setting', () => {
    expect(storeHost('Amelia ')).toBe(`amelia${BRAND.domains.storeSuffix}`);
    expect(storeOrigin('amelia')).toBe(`https://amelia${BRAND.domains.storeSuffix}`);
  });

  it('the canonical suffix is always among the accepted ones', () => {
    expect(BRAND.domains.acceptedStoreSuffixes).toContain(BRAND.domains.storeSuffix);
  });

  it('resolver accepts BOTH ebda.app and ebda.store hosts', () => {
    expect(parseStoreHost('amelia.ebda.app')).toEqual({ kind: 'subdomain', slug: 'amelia' });
    expect(parseStoreHost('amelia.ebda.store')).toEqual({ kind: 'subdomain', slug: 'amelia' });
    expect(parseStoreHost('Amelia.EBDA.STORE:443')).toEqual({ kind: 'subdomain', slug: 'amelia' });
  });

  it('reserved labels, nested labels and the bare base domain are never stores on ebda.store', () => {
    expect(parseStoreHost('api.ebda.store').kind).toBe('platform');
    expect(parseStoreHost('www.ebda.store')).toEqual({ kind: 'platform', app: 'marketing' });
    expect(parseStoreHost('ebda.store')).toEqual({ kind: 'platform', app: 'marketing' });
    expect(parseStoreHost('a.b.ebda.store')).toEqual({ kind: 'invalid' });
    expect(parseStoreHost('evilebda.store').kind).toBe('custom');
  });

  it('matchStoreSuffix / isBrandHost cover every zone we own', () => {
    expect(matchStoreSuffix('x.ebda.store')).toBe('.ebda.store');
    expect(matchStoreSuffix('x.example.com')).toBeNull();
    for (const h of ['ebda.app', 'x.ebda.store', 'ebdaaistudio.com', 'www.ebdaaistudio.com'])
      expect(isBrandHost(h)).toBe(true);
    expect(isBrandHost('notebda.store')).toBe(false);
    expect(isBrandHost('evil-ebdaaistudio.com')).toBe(false);
  });
});

describe('legacy store host 301', () => {
  // These cases assume the post-flip canonical suffix; they inject it by checking against the live setting.
  const legacy =
    BRAND.domains.storeSuffix === '.ebda.store' ? 'amelia.ebda.app' : 'amelia.ebda.store';
  const canonicalHost = `amelia${BRAND.domains.storeSuffix}`;

  it('is off unless the flag is exactly "true"', () => {
    expect(legacyStoreRedirectEnabled({})).toBe(false);
    expect(legacyStoreRedirectEnabled({ LEGACY_STORE_HOST_REDIRECT: '1' })).toBe(false);
    expect(legacyStoreRedirectEnabled({ LEGACY_STORE_HOST_REDIRECT: 'true' })).toBe(true);
    expect(base(legacy, '/', '', 'GET', false)).toBeNull();
  });

  it('keeps path and query and lands on the canonical host', () => {
    expect(base(legacy, '/ar/products/x', '?a=1&b=%D8%B3')).toBe(
      `https://${canonicalHost}/ar/products/x?a=1&b=%D8%B3`
    );
    expect(base(legacy)).toBe(`https://${canonicalHost}/`);
    expect(base(legacy, '/', '', 'HEAD')).not.toBeNull();
  });

  it('never redirects the canonical host, custom domains, platform hosts or invalid hosts', () => {
    expect(base(canonicalHost, '/x')).toBeNull();
    expect(base('shop.example.com', '/x')).toBeNull();
    expect(base('store.ebda.app', '/x')).toBeNull();
    expect(base('a.b.ebda.app', '/x')).toBeNull();
    expect(isLegacyStoreHost(canonicalHost)).toBe(false);
  });

  it('never redirects non-GET requests or machine/API paths', () => {
    expect(base(legacy, '/checkout', '', 'POST')).toBeNull();
    for (const p of [
      '/api/x',
      '/_next/static/a.js',
      '/.well-known/security.txt',
      '/robots.txt',
      '/sitemap.xml',
      '/sitemap-1.xml',
      '/llms.txt',
      '/feeds/products.json',
      '/webhooks/pay',
      '/og',
      '/favicon.ico',
      '/manifest.webmanifest',
      '/sw.js',
    ]) {
      expect(isMachinePath(p)).toBe(true);
      expect(base(legacy, p)).toBeNull();
    }
    expect(isMachinePath('/apple')).toBe(false);
    expect(isMachinePath('/ar/products')).toBe(false);
  });

  it('is not an open redirect: path tricks stay on the canonical host', () => {
    for (const p of ['//evil.com', '/\\evil.com', '/@evil.com']) {
      const t = base(legacy, p);
      if (t !== null) expect(new URL(t).host).toBe(canonicalHost);
    }
    expect(base(legacy, '//evil.com')).toBeNull();
  });
});

describe('after the flip (storeSuffix = .ebda.store)', () => {
  it('builders emit ebda.store and ebda.app becomes the redirect source', () => {
    const d = BRAND.domains as { storeSuffix: string };
    const before = d.storeSuffix;
    d.storeSuffix = '.ebda.store';
    try {
      expect(storeOrigin('amelia')).toBe('https://amelia.ebda.store');
      expect(isLegacyStoreHost('amelia.ebda.app')).toBe(true);
      expect(base('amelia.ebda.app', '/ar/cart', '?x=1')).toBe(
        'https://amelia.ebda.store/ar/cart?x=1'
      );
      expect(base('amelia.ebda.app', '/api/health')).toBeNull();
      expect(base('amelia.ebda.store', '/ar')).toBeNull();
      expect(parseStoreHost('amelia.ebda.app')).toEqual({ kind: 'subdomain', slug: 'amelia' });
    } finally {
      d.storeSuffix = before;
    }
  });
});
