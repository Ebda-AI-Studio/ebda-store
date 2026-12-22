import { afterEach, describe, expect, it } from 'vitest';
import { buildAdminCsp } from '../../apps/admin/src/lib/csp';
import { corsStoreOriginWhere } from '../../apps/api/src/lib/cors-cache';
import { parseCustomDomain } from '../../apps/api/src/services/store-domain.service';
import { buildStorefrontCsp } from '../../apps/web/src/lib/csp';
import { BRAND } from '../../packages/shared/src/brand';
import { cookieDomain } from '../../packages/shared/src/tracking/browser';
import { middleware } from '../../apps/web/middleware';
import { NextRequest } from 'next/server';

/**
 * Review of #1163 (Ruling DOMAINS-1): nothing under myebda.com is trusted until EBDA_STORE_ZONE_ENABLED=true, because
 * Ahmad has not registered the domain yet and a stranger who registered it would otherwise hold a credentialed-CORS origin
 * against the API. Every trust surface is pinned here, flag off and on.
 */
const setZone = (on: boolean) => {
  if (on) process.env.EBDA_STORE_ZONE_ENABLED = 'true';
  else delete process.env.EBDA_STORE_ZONE_ENABLED;
};
afterEach(() => setZone(false));

describe('credentialed CORS (corsStoreOriginWhere decides whether an Origin gets ACAO + ACAC)', () => {
  it('rejects <slug>.myebda.com with the flag off: no store lookup at all, so no Access-Control-Allow-Origin', () => {
    setZone(false);
    for (const h of ['amelia.myebda.com', 'myebda.com', 'x.myebda.com'])
      expect(corsStoreOriginWhere(h), h).toBeNull();
    expect(corsStoreOriginWhere('amelia.ebda.app')).not.toBeNull();
  });

  it('accepts it with the flag on, and still never a look-alike or an unknown platform label', () => {
    setZone(true);
    expect(corsStoreOriginWhere('amelia.myebda.com')).not.toBeNull();
    expect(corsStoreOriginWhere('api.myebda.com')).toBeNull();
    expect(corsStoreOriginWhere('a.b.myebda.com')).toBeNull();
    // look-alikes are custom-domain candidates (a DB miss rejects them), never store origins by slug
    for (const h of ['myebda.com.evil.com', 'xmyebda.com', 'evil-myebda.com']) {
      const w = corsStoreOriginWhere(h);
      expect(w === null || 'domain' in (w.where as object), h).toBe(true);
    }
  });
});

describe('Content-Security-Policy source lists', () => {
  const adminCsp = () =>
    buildAdminCsp({ nonce: 'n', pathname: '/stores', apiOrigin: 'https://api.ebda.app' });
  it('no CSP names myebda.com while the flag is off', () => {
    setZone(false);
    expect(adminCsp()).not.toContain('myebda.com');
    expect(buildStorefrontCsp('n')).not.toContain('myebda.com');
  });
  it('the admin frame-src adds *.myebda.com only when the flag is on; the storefront CSP never does', () => {
    setZone(true);
    expect(adminCsp()).toContain('https://*.myebda.com');
    expect(buildStorefrontCsp('n')).not.toContain('myebda.com');
  });
});

describe('merchant custom domains can never be our own hosts', () => {
  it.each([false, true])(
    'flag %s: refuses ebda.app, myebda.com, ebdaaistudio.com and everything under them',
    on => {
      setZone(on);
      for (const h of [
        'ebda.app',
        'shop.ebda.app',
        'myebda.com',
        'MYEBDA.COM',
        'myebda.com.',
        'shop.myebda.com',
        'a.b.myebda.com',
        'admin.myebda.com',
        // never bought, trusted nowhere, and not claimable either (a third party who buys it must not look official)
        'ebda.store',
        'EBDA.STORE',
        'shop.ebda.store',
        'ebdaaistudio.com',
        'www.ebdaaistudio.com',
        'services.ebdaaistudio.com',
        'EBDAAISTUDIO.COM',
      ])
        expect(() => parseCustomDomain(h), h).toThrow();
    }
  );
  it('still accepts an ordinary merchant domain and look-alikes that are not ours', () => {
    expect(parseCustomDomain('mystore.com')).toBe('mystore.com');
    expect(parseCustomDomain('ebdaaistudio.com.evil.example')).toBe(
      'ebdaaistudio.com.evil.example'
    );
    expect(parseCustomDomain('evil-myebda.com')).toBe('evil-myebda.com');
    expect(parseCustomDomain('myebda.com.evil.example')).toBe('myebda.com.evil.example');
    // look-alikes of the unclaimable name are ordinary domains
    expect(parseCustomDomain('evil-ebda.store')).toBe('evil-ebda.store');
  });
});

describe('web middleware: a myebda.com host is a 404, never a store, while the flag is off', () => {
  const get = (host: string) =>
    middleware(new NextRequest(`https://${host}/ar`, { headers: { host } }));
  it('404s <slug>.myebda.com, the bare domain and nested labels', () => {
    setZone(false);
    for (const h of ['amelia.myebda.com', 'myebda.com', 'a.b.myebda.com'])
      expect(get(h).status, h).toBe(404);
  });
  it('an unknown <slug> on either suffix is handed to the resolver as exactly that slug (a miss 404s there), never defaulted to another store', () => {
    setZone(true);
    for (const h of ['no-such-store.myebda.com', 'no-such-store.ebda.app']) {
      const res = get(h);
      expect(res.status, h).toBe(200); // passes through to the resolver, which answers the 404 on a miss
      const forwarded = (k: string) => res.headers.get(`x-middleware-request-${k}`);
      expect(forwarded('x-is-platform'), h).toBe('false');
      // the identity forwarded is the canonical host of THE SAME slug on both suffixes (one tenant namespace): the store zone with the flag on
      expect(forwarded('x-store-identifier'), h).toBe('no-such-store.myebda.com');
      expect(forwarded('x-store-domain'), h).toBe('no-such-store.myebda.com');
      expect(forwarded('x-original-host'), h).toBe(h);
    }
  });
  it('with the flag off a myebda.com host forwards NO store identity at all', () => {
    setZone(false);
    const res = get('no-such-store.myebda.com');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-middleware-request-x-store-identifier')).toBeNull();
  });
});

describe('web middleware on the store zone (flag on)', () => {
  const get = (host: string, path = '/ar') =>
    middleware(new NextRequest(`https://${host}${path}`, { headers: { host } }));
  it('a reserved first-level word is a 404: never a store, never the platform app, no store identity forwarded', () => {
    setZone(true);
    for (const l of ['admin', 'store', 'api', 'chat', 'wa', 'invite', 'go', 'shop', 'accounts']) {
      const res = get(`${l}.myebda.com`);
      expect(res.status, l).toBe(404);
      expect(res.headers.get('x-middleware-request-x-store-identifier'), l).toBeNull();
      expect(res.headers.get('location'), l).toBeNull();
    }
  });
  it('the apex is not a store: a redirect to the ONE configured page, whatever the path asks for', () => {
    setZone(true);
    for (const h of [
      'myebda.com',
      'MYEBDA.COM',
      'myebda.com.',
      'www.myebda.com',
      'WWW.MYEBDA.COM.',
    ]) {
      const res = get(h, '/ar/products/x?next=https://evil.com');
      expect(res.status, h).toBe(302);
      expect(res.headers.get('location'), h).toBe(BRAND.hosts.storeZoneApexRedirect);
      expect(res.headers.get('x-middleware-request-x-store-identifier'), h).toBeNull();
    }
  });
  it('www. is answered for the bare zone only: other hosts keep their 404, and so does the zone while the flag is off', () => {
    setZone(true);
    for (const h of ['www.www.myebda.com', 'www.admin.myebda.com', 'www.amelia.myebda.com'])
      expect(get(h).status, h).toBe(404);
    setZone(false);
    expect(get('www.myebda.com').status).toBe(404);
  });
  it('multi-label, empty-label and look-alike hosts are never a store', () => {
    setZone(true);
    for (const h of ['a.b.myebda.com', '.myebda.com']) expect(get(h).status, h).toBe(404);
    for (const h of ['xmyebda.com', 'myebda.com.evil.com', 'evil-myebda.com']) {
      const res = get(h);
      // a custom-domain candidate: handed to the resolver as exactly that host (a DB miss 404s), never a myebda store
      expect(res.headers.get('x-middleware-request-x-store-domain'), h).toBe(h);
    }
  });
  it('a valid slug resolves on the zone host, and the legacy host serves the SAME tenant', () => {
    setZone(true);
    for (const h of ['amelia.myebda.com', 'amelia.ebda.app']) {
      const res = get(h);
      expect(res.headers.get('x-middleware-request-x-store-identifier'), h).toBe(
        'amelia.myebda.com'
      );
    }
  });
});

describe('cookie scope: the store zone gets host-only cookies (never Domain=.myebda.com)', () => {
  it.each([false, true])('flag %s', on => {
    setZone(on);
    expect(cookieDomain('ebda.app')).toBe('; domain=.ebda.app');
    expect(cookieDomain('amelia.ebda.app')).toBe('; domain=.ebda.app');
    for (const h of [
      'amelia.myebda.com',
      'myebda.com',
      'a.b.myebda.com',
      'myebda.com.evil.com',
      'shop.example.com',
    ])
      expect(cookieDomain(h), h).toBe('');
  });
});
