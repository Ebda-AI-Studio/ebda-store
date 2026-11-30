import { afterEach, describe, expect, it } from 'vitest';
import { buildAdminCsp } from '../../apps/admin/src/lib/csp';
import { corsStoreOriginWhere } from '../../apps/api/src/lib/cors-cache';
import { parseCustomDomain } from '../../apps/api/src/services/store-domain.service';
import { buildStorefrontCsp } from '../../apps/web/src/lib/csp';
import { middleware } from '../../apps/web/middleware';
import { NextRequest } from 'next/server';

/**
 * Review of #1163 (Ruling DOMAINS-1): nothing under ebda.store is trusted until EBDA_STORE_ZONE_ENABLED=true, because
 * Ahmad has not registered the domain yet and a stranger who registered it would otherwise hold a credentialed-CORS origin
 * against the API. Every trust surface is pinned here, flag off and on.
 */
const setZone = (on: boolean) => {
  if (on) process.env.EBDA_STORE_ZONE_ENABLED = 'true';
  else delete process.env.EBDA_STORE_ZONE_ENABLED;
};
afterEach(() => setZone(false));

describe('credentialed CORS (corsStoreOriginWhere decides whether an Origin gets ACAO + ACAC)', () => {
  it('rejects <slug>.ebda.store with the flag off: no store lookup at all, so no Access-Control-Allow-Origin', () => {
    setZone(false);
    for (const h of ['amelia.ebda.store', 'ebda.store', 'x.ebda.store'])
      expect(corsStoreOriginWhere(h), h).toBeNull();
    expect(corsStoreOriginWhere('amelia.ebda.app')).not.toBeNull();
  });

  it('accepts it with the flag on, and still never a look-alike or an unknown platform label', () => {
    setZone(true);
    expect(corsStoreOriginWhere('amelia.ebda.store')).not.toBeNull();
    expect(corsStoreOriginWhere('api.ebda.store')).toBeNull();
    expect(corsStoreOriginWhere('a.b.ebda.store')).toBeNull();
    // look-alikes are custom-domain candidates (a DB miss rejects them), never store origins by slug
    for (const h of ['ebda.store.evil.com', 'xebda.store', 'evil-ebda.store']) {
      const w = corsStoreOriginWhere(h);
      expect(w === null || 'domain' in (w.where as object), h).toBe(true);
    }
  });
});

describe('Content-Security-Policy source lists', () => {
  const adminCsp = () =>
    buildAdminCsp({ nonce: 'n', pathname: '/stores', apiOrigin: 'https://api.ebda.app' });
  it('no CSP names ebda.store while the flag is off', () => {
    setZone(false);
    expect(adminCsp()).not.toContain('ebda.store');
    expect(buildStorefrontCsp('n')).not.toContain('ebda.store');
  });
  it('the admin frame-src adds *.ebda.store only when the flag is on; the storefront CSP never does', () => {
    setZone(true);
    expect(adminCsp()).toContain('https://*.ebda.store');
    expect(buildStorefrontCsp('n')).not.toContain('ebda.store');
  });
});

describe('merchant custom domains can never be our own hosts', () => {
  it.each([false, true])(
    'flag %s: refuses ebda.app, ebda.store, ebdaaistudio.com and everything under them',
    on => {
      setZone(on);
      for (const h of [
        'ebda.app',
        'shop.ebda.app',
        'ebda.store',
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
    expect(parseCustomDomain('evil-ebda.store')).toBe('evil-ebda.store');
  });
});

describe('web middleware: an ebda.store host is a 404, never a store, while the flag is off', () => {
  const get = (host: string) =>
    middleware(new NextRequest(`https://${host}/ar`, { headers: { host } }));
  it('404s <slug>.ebda.store, the bare domain and nested labels', () => {
    setZone(false);
    for (const h of ['amelia.ebda.store', 'ebda.store', 'a.b.ebda.store'])
      expect(get(h).status, h).toBe(404);
  });
  it('an unknown <slug> on either suffix is handed to the resolver as exactly that slug (a miss 404s there), never defaulted to another store', () => {
    setZone(true);
    for (const h of ['no-such-store.ebda.store', 'no-such-store.ebda.app']) {
      const res = get(h);
      expect(res.status, h).toBe(200); // passes through to the resolver, which answers the 404 on a miss
      const forwarded = (k: string) => res.headers.get(`x-middleware-request-${k}`);
      expect(forwarded('x-is-platform'), h).toBe('false');
      // the identity forwarded is the canonical host of THE SAME slug on both suffixes (one tenant namespace)
      expect(forwarded('x-store-identifier'), h).toBe('no-such-store.ebda.app');
      expect(forwarded('x-store-domain'), h).toBe('no-such-store.ebda.app');
      expect(forwarded('x-original-host'), h).toBe(h);
    }
  });
  it('with the flag off an ebda.store host forwards NO store identity at all', () => {
    setZone(false);
    const res = get('no-such-store.ebda.store');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-middleware-request-x-store-identifier')).toBeNull();
  });
});
