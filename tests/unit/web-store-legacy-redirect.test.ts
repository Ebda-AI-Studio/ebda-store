import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { BRAND } from '../../packages/shared/src/brand';
import { middleware } from '../../apps/web/middleware';

/** Ruling DOMAINS-1: the middleware safety net for the legacy store host 301 (flag off by default). */
const req = (host: string, path: string, method = 'GET') =>
  new NextRequest(`https://${host}${path}`, { method, headers: { host } });
const legacyHost = 'amelia.ebda.app';

describe('web middleware legacy store host', () => {
  beforeEach(() => {
    process.env.EBDA_STORE_ZONE_ENABLED = 'true';
  });
  afterEach(() => {
    delete process.env.EBDA_STORE_ZONE_ENABLED;
  });
  it('does not redirect while the flag is off', () => {
    delete process.env.LEGACY_STORE_HOST_REDIRECT;
    const res = middleware(req(legacyHost, '/ar?x=1'));
    expect(res.headers.get('location')).toBeNull();
  });
  it('301s GET page paths with path+query, never API/machine paths or POST', () => {
    process.env.LEGACY_STORE_HOST_REDIRECT = 'true';
    try {
      const res = middleware(req(legacyHost, '/ar/products/x?a=1'));
      expect(res.status).toBe(301);
      expect(res.headers.get('location')).toBe(
        `https://amelia.${BRAND.hosts.storeZone}/ar/products/x?a=1`
      );
      for (const p of ['/robots.txt', '/sitemap.xml', '/.well-known/security.txt']) {
        expect(middleware(req(legacyHost, p)).status).not.toBe(301);
      }
      expect(middleware(req(legacyHost, '/cart', 'POST')).status).not.toBe(301);
    } finally {
      delete process.env.LEGACY_STORE_HOST_REDIRECT;
    }
  });
  it('never redirects a store whose slug is reserved on the zone (it keeps serving on the legacy host)', () => {
    process.env.LEGACY_STORE_HOST_REDIRECT = 'true';
    try {
      const res = middleware(req('shop.ebda.app', '/ar/products/x'));
      expect(res.status).not.toBe(301);
      expect(res.headers.get('location')).toBeNull();
      expect(res.headers.get('x-middleware-request-x-store-identifier')).toBe('shop.ebda.app');
    } finally {
      delete process.env.LEGACY_STORE_HOST_REDIRECT;
    }
  });
});
