import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import {
  BRAND,
  parseStoreHost,
  storeHost,
  storeOrigin,
  isBrandHost,
  isLegacyStoreHost,
  storeSuffixes,
  matchStoreSuffix,
  legacyStoreRedirectTarget,
  legacyStoreRedirectStatus,
} from '../index';

const setZone = (on: boolean) => {
  if (on) process.env.EBDA_STORE_ZONE_ENABLED = 'true';
  else delete process.env.EBDA_STORE_ZONE_ENABLED;
};
afterEach(() => setZone(false));

const base = (host: string, pathname = '/', search = '', method = 'GET', enabled = true) =>
  legacyStoreRedirectTarget({ host, pathname, search, method, enabled });

describe('storefront base domain (one setting), zone flag ON', () => {
  beforeEach(() => setZone(true));
  it('URL builders emit the BRAND setting', () => {
    expect(storeHost('Amelia ')).toBe(`amelia${BRAND.domains.storeSuffix}`);
    expect(storeOrigin('amelia')).toBe(`https://amelia${BRAND.domains.storeSuffix}`);
  });

  it('the canonical suffix is always among the accepted ones', () => {
    expect(BRAND.hosts.acceptedStoreSuffixes).toContain(BRAND.domains.storeSuffix);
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

describe('legacy store host 301 (zone flag ON)', () => {
  beforeEach(() => setZone(true));
  // These cases assume the post-flip canonical suffix; they inject it by checking against the live setting.
  const legacy =
    BRAND.domains.storeSuffix === '.ebda.store' ? 'amelia.ebda.app' : 'amelia.ebda.store';
  const canonicalHost = `amelia${BRAND.domains.storeSuffix}`;

  it('is off unless the flag is exactly "true"', () => {
    expect(legacyStoreRedirectStatus({})).toBeNull();
    expect(legacyStoreRedirectStatus({ LEGACY_STORE_HOST_REDIRECT: '1' })).toBeNull();
    expect(legacyStoreRedirectStatus({ LEGACY_STORE_HOST_REDIRECT: 'true' })).toBe(301);
    expect(legacyStoreRedirectStatus({ LEGACY_STORE_HOST_REDIRECT: 'temporary' })).toBe(302);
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
      expect(base(legacy, p)).toBeNull();
    }
  });

  it('is not an open redirect: path tricks stay on the canonical host', () => {
    for (const p of ['//evil.com', '/\\evil.com', '/@evil.com']) {
      const t = base(legacy, p);
      if (t !== null) expect(new URL(t).host).toBe(canonicalHost);
    }
    expect(base(legacy, '//evil.com')).toBeNull();
    expect(base(legacy, '/apple')).not.toBeNull();
  });
});

describe('after the flip (storeSuffix = .ebda.store)', () => {
  beforeEach(() => setZone(true));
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

describe('ebda.store is NOT trusted while EBDA_STORE_ZONE_ENABLED is off (default)', () => {
  beforeEach(() => setZone(false));

  it('the trusted suffix list is only .ebda.app', () => {
    expect(storeSuffixes()).toEqual(['.ebda.app']);
    expect(matchStoreSuffix('amelia.ebda.store')).toBeNull();
  });

  it('the resolver refuses every ebda.store host (invalid = 404, never a store, never a custom-domain lookup)', () => {
    for (const h of [
      'amelia.ebda.store',
      'Amelia.EBDA.STORE:443',
      'ebda.store',
      'www.ebda.store',
      'api.ebda.store',
      'a.b.ebda.store',
      'amelia.ebda.store.',
    ])
      expect(parseStoreHost(h), h).toEqual({ kind: 'invalid' });
    expect(parseStoreHost('amelia.ebda.app')).toEqual({ kind: 'subdomain', slug: 'amelia' });
  });

  it('only the exact value "true" arms it', () => {
    for (const v of ['1', 'TRUE', 'yes', ' true', '']) {
      process.env.EBDA_STORE_ZONE_ENABLED = v;
      expect(storeSuffixes(), v).toEqual(['.ebda.app']);
    }
    process.env.EBDA_STORE_ZONE_ENABLED = 'true';
    expect(storeSuffixes()).toEqual(['.ebda.app', '.ebda.store']);
  });

  it('the legacy redirect never fires for an untrusted host, flag or no flag', () => {
    expect(base('amelia.ebda.store', '/ar')).toBeNull();
  });

  it('an explicit env argument overrides the ambient one (Workers pass env per request)', () => {
    expect(storeSuffixes({ EBDA_STORE_ZONE_ENABLED: 'true' })).toEqual([
      '.ebda.app',
      '.ebda.store',
    ]);
    expect(storeSuffixes({})).toEqual(['.ebda.app']);
  });
});

describe('look-alike hosts are never stores, on either flag state', () => {
  const LOOKALIKES = [
    'ebda.store.evil.com',
    'amelia.ebda.store.evil.com',
    'xebda.store',
    'evil-ebda.store',
    'notebda.store',
    'amelia-ebda.store',
    'ebda-store.com',
    'amelia.ebda.app.evil.com',
    'xn--ebda-store-9nb.com',
    'amelia.xn--ebda-9ua.store',
    'ebdaa.store',
    'ebda.stores',
    'аmelia.ebda.store', // Cyrillic "а": not ASCII, refused outright
  ];
  it.each([false, true])(
    'flag %s: look-alikes resolve to custom (DB miss = 404) or invalid, never a subdomain',
    on => {
      setZone(on);
      for (const h of LOOKALIKES) expect(parseStoreHost(h).kind, h).not.toBe('subdomain');
      // a non-ASCII label under our suffix is still ours (own-host guard), and is refused by the resolver above
      for (const h of LOOKALIKES.filter(h => !h.startsWith('а')))
        expect(isBrandHost(h), h).toBe(false);
    }
  );

  it.each([false, true])(
    'flag %s: an unknown slug on .ebda.app is still a subdomain (the API 404s it at lookup)',
    on => {
      setZone(on);
      expect(parseStoreHost('no-such-store.ebda.app')).toEqual({
        kind: 'subdomain',
        slug: 'no-such-store',
      });
    }
  );

  it('isBrandHost covers every accepted suffix even with the flag off (own-host guard stays wide)', () => {
    setZone(false);
    for (const h of [
      'ebda.store',
      'x.ebda.store',
      'ebdaaistudio.com',
      'www.ebdaaistudio.com',
      'ebdaaistudio.com.',
      'x.ebda.app',
    ])
      expect(isBrandHost(h), h).toBe(true);
  });
});
