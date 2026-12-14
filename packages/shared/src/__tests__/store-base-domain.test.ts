import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import {
  BRAND,
  parseStoreHost,
  storeHost,
  storeOrigin,
  isBrandHost,
  isLegacyStoreHost,
  storeSuffixes,
  canonicalStoreSuffix,
  matchStoreSuffix,
  ownZones,
  isReservedSlug,
  isUnclaimableCustomDomain,
  storefrontOrigin,
  validateStoreSlug,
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
  it('URL builders emit the store zone', () => {
    expect(canonicalStoreSuffix()).toBe('.myebda.com');
    expect(storeHost('Amelia ')).toBe('amelia.myebda.com');
    expect(storeOrigin('amelia')).toBe('https://amelia.myebda.com');
  });

  it('the accepted suffixes derive from the one config: legacy suffix + the store zone, never ebda.store', () => {
    expect(BRAND.hosts.acceptedStoreSuffixes).toEqual([
      BRAND.domains.storeSuffix,
      `.${BRAND.hosts.storeZone}`,
    ]);
    expect(BRAND.hosts.storeZone).toBe('myebda.com');
    expect(BRAND.hosts.acceptedStoreSuffixes.join()).not.toContain('ebda.store');
  });

  it('resolver accepts BOTH ebda.app and myebda.com hosts', () => {
    expect(parseStoreHost('amelia.ebda.app')).toEqual({ kind: 'subdomain', slug: 'amelia' });
    expect(parseStoreHost('amelia.myebda.com')).toEqual({ kind: 'subdomain', slug: 'amelia' });
    expect(parseStoreHost('Amelia.MYEBDA.COM:443')).toEqual({ kind: 'subdomain', slug: 'amelia' });
  });

  it('reserved labels, nested labels and the apex are never stores on myebda.com', () => {
    for (const l of ['api', 'www', 'admin', 'store', 'chat', 'invite', 'go', 'shop', 'checkout'])
      expect(parseStoreHost(`${l}.myebda.com`), l).toEqual({ kind: 'invalid' });
    expect(parseStoreHost('myebda.com')).toEqual({ kind: 'platform', app: 'storeZoneApex' });
    expect(parseStoreHost('myebda.com.')).toEqual({ kind: 'platform', app: 'storeZoneApex' });
    expect(parseStoreHost('MYEBDA.COM')).toEqual({ kind: 'platform', app: 'storeZoneApex' });
    expect(parseStoreHost('a.b.myebda.com')).toEqual({ kind: 'invalid' });
    expect(parseStoreHost('.myebda.com')).toEqual({ kind: 'invalid' });
    expect(parseStoreHost('evilmyebda.com').kind).toBe('custom');
  });

  it('only a legacy-reserved label keeps a platform surface, and only under .ebda.app', () => {
    expect(parseStoreHost('api.ebda.app')).toEqual({ kind: 'platform', app: 'api' });
    expect(parseStoreHost('store.ebda.app')).toEqual({ kind: 'platform', app: 'storeApp' });
    expect(parseStoreHost('www.ebda.app')).toEqual({ kind: 'platform', app: 'marketing' });
    // a newly reserved word that an existing store may hold keeps resolving on the LEGACY host (legacy behaviour unchanged)
    expect(parseStoreHost('shop.ebda.app')).toEqual({ kind: 'subdomain', slug: 'shop' });
    expect(parseStoreHost('shop.myebda.com')).toEqual({ kind: 'invalid' });
  });

  it('matchStoreSuffix / isBrandHost cover every zone we own', () => {
    expect(matchStoreSuffix('x.myebda.com')).toBe('.myebda.com');
    expect(matchStoreSuffix('x.example.com')).toBeNull();
    for (const h of [
      'ebda.app',
      'x.myebda.com',
      'myebda.com',
      'ebdaaistudio.com',
      'www.ebdaaistudio.com',
    ])
      expect(isBrandHost(h)).toBe(true);
    expect(isBrandHost('notmyebda.com')).toBe(false);
    expect(isBrandHost('evil-ebdaaistudio.com')).toBe(false);
  });
});

describe('legacy store host 301 (zone flag ON)', () => {
  beforeEach(() => setZone(true));
  const legacy = 'amelia.ebda.app';
  const canonicalHost = 'amelia.myebda.com';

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

describe('with the flag on, ebda.app is the redirect source and myebda.com the target', () => {
  beforeEach(() => setZone(true));
  it('builders emit myebda.com and the legacy host redirects there', () => {
    expect(storeOrigin('amelia')).toBe('https://amelia.myebda.com');
    expect(isLegacyStoreHost('amelia.ebda.app')).toBe(true);
    expect(base('amelia.ebda.app', '/ar/cart', '?x=1')).toBe(
      'https://amelia.myebda.com/ar/cart?x=1'
    );
    expect(base('amelia.ebda.app', '/api/health')).toBeNull();
    expect(base('amelia.myebda.com', '/ar')).toBeNull();
    expect(parseStoreHost('amelia.ebda.app')).toEqual({ kind: 'subdomain', slug: 'amelia' });
  });
});

describe('the flag OFF: nothing about myebda.com is generated or trusted', () => {
  beforeEach(() => setZone(false));
  it('builders stay on the current hosts and the legacy redirect has no source', () => {
    expect(canonicalStoreSuffix()).toBe('.ebda.app');
    expect(storeOrigin('amelia')).toBe('https://amelia.ebda.app');
    expect(isLegacyStoreHost('amelia.ebda.app')).toBe(false);
    expect(base('amelia.ebda.app', '/ar')).toBeNull();
  });
});

describe('myebda.com is NOT trusted while EBDA_STORE_ZONE_ENABLED is off (default)', () => {
  beforeEach(() => setZone(false));

  it('the trusted suffix list is only .ebda.app', () => {
    expect(storeSuffixes()).toEqual(['.ebda.app']);
    expect(matchStoreSuffix('amelia.myebda.com')).toBeNull();
  });

  it('the resolver refuses every myebda.com host (invalid = 404, never a store, never a custom-domain lookup)', () => {
    for (const h of [
      'amelia.myebda.com',
      'Amelia.MYEBDA.COM:443',
      'myebda.com',
      'www.myebda.com',
      'api.myebda.com',
      'a.b.myebda.com',
      'amelia.myebda.com.',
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
    expect(storeSuffixes()).toEqual(['.myebda.com', '.ebda.app']);
  });

  it('the legacy redirect never fires for an untrusted host, flag or no flag', () => {
    expect(base('amelia.myebda.com', '/ar')).toBeNull();
  });

  it('an explicit env argument overrides the ambient one (Workers pass env per request)', () => {
    expect(storeSuffixes({ EBDA_STORE_ZONE_ENABLED: 'true' })).toEqual([
      '.myebda.com',
      '.ebda.app',
    ]);
    expect(storeSuffixes({})).toEqual(['.ebda.app']);
  });
});

describe('look-alike hosts are never stores, on either flag state', () => {
  const LOOKALIKES = [
    'myebda.com.evil.com',
    'amelia.myebda.com.evil.com',
    'xmyebda.com',
    'evil-myebda.com',
    'notmyebda.com',
    'amelia-myebda.com',
    'my-ebda.com',
    'amelia.ebda.app.evil.com',
    'xn--myebda-9ua.com',
    'amelia.xn--ebda-9ua.com',
    'myebda.co',
    'myebda.coms',
    'ebda.store',
    'amelia.ebda.store',
    'аmelia.myebda.com', // Cyrillic "а": not ASCII, refused outright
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
    'flag %s: slugs with a dot, underscore, double hyphen (punycode) or no label are never a subdomain on the zone',
    on => {
      setZone(on);
      for (const h of [
        'a_b.myebda.com',
        'a.b.myebda.com',
        'xn--abc.myebda.com',
        '-ab.myebda.com',
        'ab-.myebda.com',
        '.myebda.com',
        'ab.myebda.com',
        '..myebda.com',
      ])
        expect(parseStoreHost(h).kind, h).not.toBe('subdomain');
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

  it('ebda.store is not ours and is trusted nowhere: a plain custom-domain candidate, and no suffix list contains it', () => {
    for (const on of [false, true]) {
      setZone(on);
      expect(parseStoreHost('amelia.ebda.store').kind).toBe('custom');
      expect(storeSuffixes().some(s => s.includes('ebda.store'))).toBe(false);
      expect(ownZones().some(z => z.includes('ebda.store'))).toBe(false);
    }
  });

  it('isBrandHost covers every accepted suffix even with the flag off (own-host guard stays wide)', () => {
    setZone(false);
    for (const h of [
      'myebda.com',
      'x.myebda.com',
      'MYEBDA.COM',
      'myebda.com.',
      'ebdaaistudio.com',
      'www.ebdaaistudio.com',
      'ebdaaistudio.com.',
      'x.ebda.app',
    ])
      expect(isBrandHost(h), h).toBe(true);
  });
});

describe('reserved first-level words (MYEBDA-LAYOUT-1)', () => {
  const REQUIRED =
    `www app api admin accounts chat wa help docs status mail email smtp mx ns ns1 ns2 static cdn media assets img store shop my ebda invite go link pay checkout billing support security abuse postmaster hostmaster webmaster root test staging dev preview demo`.split(
      ' '
    );
  it('every required word is refused as a slug (create/rename) and on the store zone host', () => {
    setZone(true);
    expect(new Set(REQUIRED).size).toBe(44);
    for (const w of REQUIRED) {
      expect(isReservedSlug(w), w).toBe(true);
      expect(isReservedSlug(w.toUpperCase()), w).toBe(true);
      expect(parseStoreHost(`${w}.myebda.com`), w).toEqual({ kind: 'invalid' });
      const v = validateStoreSlug(w);
      // 2-char words fail on length first; either way never ok
      expect(v.ok, w).toBe(false);
    }
    expect(isReservedSlug('preview-abc')).toBe(true);
    expect(parseStoreHost('amelia.myebda.com').kind).toBe('subdomain');
  });
});

describe('a store whose slug is reserved on the zone never gets a zone host (flag on)', () => {
  beforeEach(() => setZone(true));
  it('the legacy redirect leaves it alone, and every generated host stays on the legacy host', () => {
    expect(base('shop.ebda.app', '/ar')).toBeNull();
    expect(base('demo.ebda.app', '/ar/cart')).toBeNull();
    expect(base('amelia.ebda.app', '/ar')).toBe('https://amelia.myebda.com/ar');
    expect(storeHost('shop')).toBe('shop.ebda.app');
    expect(storeOrigin('Shop ')).toBe('https://shop.ebda.app');
    expect(storefrontOrigin({ slug: 'shop' })).toBe('https://shop.ebda.app');
    expect(storefrontOrigin({ slug: 'shop', domain: 'shop.example.com' })).toBe(
      'https://shop.example.com'
    );
    expect(storeHost('amelia')).toBe('amelia.myebda.com');
  });
  it('flag off: both kinds of slug stay on the legacy host', () => {
    setZone(false);
    expect(storeHost('shop')).toBe('shop.ebda.app');
    expect(storeHost('amelia')).toBe('amelia.ebda.app');
  });
});

describe('custom domains that can never be claimed', () => {
  it('brand hosts and the unbought .store zone (and subdomains), case-insensitively', () => {
    for (const h of [
      'ebda.store',
      'EBDA.STORE',
      'x.ebda.store',
      'myebda.com',
      'a.myebda.com',
      'ebda.app',
    ])
      expect(isUnclaimableCustomDomain(h), h).toBe(true);
    for (const h of ['evil-ebda.store', 'ebda.stores', 'mystore.com', 'myebda.com.evil.com'])
      expect(isUnclaimableCustomDomain(h), h).toBe(false);
  });
});

describe('payment BRAND names stay protected, not reserved (a verified owner can still be granted one)', () => {
  it.each(['paymob', 'kashier', 'fawry', 'instapay'])('%s', w => {
    expect(isReservedSlug(w)).toBe(false);
    expect(validateStoreSlug(w)).toMatchObject({ ok: false, code: 'SLUG_PROTECTED' });
    expect(validateStoreSlug(w, { allowProtected: true })).toEqual({ ok: true, slug: w });
  });
});

describe('look-alike auth and payment words are reserved on the zone', () => {
  const ADDED =
    `login signin signup signon logout auth sso oauth secure verify account acc0unts password wallet payment payments bank official verified`.split(
      ' '
    );
  it.each([false, true])('flag %s: refused as a slug and as a zone host', on => {
    setZone(on);
    for (const w of ADDED) {
      expect(isReservedSlug(w), w).toBe(true);
      expect(validateStoreSlug(w).ok, w).toBe(false);
      expect(parseStoreHost(`${w}.myebda.com`), w).toEqual({ kind: 'invalid' });
    }
  });
});
