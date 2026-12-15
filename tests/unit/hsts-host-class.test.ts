/**
 * Ruling HSTS-HOST-CLASS-1: HSTS is decided per host class. Red if a merchant's own domain gets includeSubDomains/preload,
 * a look-alike host is treated as ours, a layer appends a second header, or a redirect loses the baseline headers.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { BRAND, hstsValueForHost, ownZones } from '@ebda/shared';
import { middleware } from '../../apps/web/middleware';
import { withHostSecurityHeaders } from '../../apps/web/host-security-headers';

const OWN = 'max-age=31536000; includeSubDomains; preload';
const CUSTOM = 'max-age=31536000';

describe('hstsValueForHost', () => {
  it.each([
    'ebda.app',
    'store.ebda.app',
    'storedemo.ebda.app',
    'a.b.ebda.app',
    'myebda.com',
    'shop.myebda.com',
    'ebdaaistudio.com',
    'www.ebdaaistudio.com',
    'STOREDEMO.EBDA.APP',
    'storedemo.ebda.app:443',
    'ebda.app.',
  ])('own zone: %s', host => {
    expect(hstsValueForHost(host)).toBe(OWN);
  });
  it.each([
    'ameliaaurum.com',
    'www.ameliaaurum.com',
    'ebda.app.evil.com',
    'xebda.app',
    'myebda.com.evil.com',
    'xmyebda.com',
    'evil-ebdaaistudio.com',
    'ebda.app@evil.com',
    'AMELIAAURUM.COM:8443',
    '',
    '   ',
    null,
    undefined,
  ])('custom or unknown: %s', host => {
    expect(hstsValueForHost(host)).toBe(CUSTOM);
  });
});

const hsts = (res: Response) => res.headers.get('strict-transport-security');
const count = (res: Response) =>
  [...res.headers.entries()].filter(([k]) => k.toLowerCase() === 'strict-transport-security')
    .length;

describe('middleware (every response it builds)', () => {
  const run = (url: string) =>
    middleware(new NextRequest(url, { headers: { host: new URL(url).host } })) as Response;
  it.each([
    ['https://storedemo.ebda.app/ar', OWN],
    ['https://shop.myebda.com/ar', OWN],
    ['https://ameliaaurum.com/en', CUSTOM],
    ['https://ebda.app.evil.com/en', CUSTOM],
  ])('page on %s', (url, expected) => {
    const res = run(url);
    expect(hsts(res)).toBe(expected);
    expect(count(res)).toBe(1);
  });
  it('404 for a non-store host keeps one header of the right class', () => {
    const res = run('https://x.y.ebda.app/');
    expect(res.status).toBe(404);
    expect(hsts(res)).toBe(OWN);
  });
});

describe('Worker wrapper (last layer, every response class)', () => {
  const html = () =>
    new Response('<html></html>', {
      headers: { 'Strict-Transport-Security': OWN, 'content-type': 'text/html' },
    });
  const redirect = (u: string) => Response.redirect(u, 308);
  it.each([
    ['https://storedemo.ebda.app/', OWN],
    ['https://shop.myebda.com/', OWN],
    ['https://ameliaaurum.com/', CUSTOM],
    ['https://xebda.app/', CUSTOM],
  ])('page + / redirect on %s', (url, expected) => {
    // a stale static value from an inner layer (next.config) is replaced, never doubled
    const page = withHostSecurityHeaders(html(), url);
    expect(hsts(page)).toBe(expected);
    expect(count(page)).toBe(1);
    expect(page.headers.has('x-content-type-options')).toBe(false); // pages get theirs from next.config, not here

    const red = withHostSecurityHeaders(redirect(`${url}ar`), url);
    expect(red.status).toBe(308);
    expect(hsts(red)).toBe(expected);
    expect(count(red)).toBe(1);
    expect(red.headers.get('x-content-type-options')).toBe('nosniff');
    expect(red.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(red.headers.has('content-security-policy')).toBe(false);
  });
  it('covers 404, JSON route handlers and a bare Response with no HSTS at all', () => {
    for (const status of [404, 200, 500]) {
      const res = withHostSecurityHeaders(
        new Response('x', { status }),
        'https://ameliaaurum.com/api/x'
      );
      expect(hsts(res)).toBe(CUSTOM);
      expect(count(res)).toBe(1);
    }
  });
  it('unparsable request URL takes the safe value', () => {
    expect(hsts(withHostSecurityHeaders(new Response('x'), 'not a url'))).toBe(CUSTOM);
  });
});

describe('no static HSTS left in apps/web', () => {
  const read = (p: string) => readFileSync(join(__dirname, '../..', p), 'utf8');
  it('next.config.js and public/_headers do not set Strict-Transport-Security (a static value cannot be per host)', () => {
    const cfg = read('apps/web/next.config.js').replace(/\/\/.*$/gm, '');
    expect(cfg).not.toMatch(/Strict-Transport-Security/i);
    expect(read('apps/web/public/_headers').replace(/^#.*$/gm, '')).not.toMatch(
      /Strict-Transport-Security/i
    );
  });
  it('the Worker wrapper applies the host-class headers to every response', () => {
    expect(read('apps/web/sentry-worker-entry.ts')).toMatch(
      /withHostSecurityHeaders\(res, request\.url\)/
    );
  });
});

describe('OWN_ZONES is derived from the brand config (Ruling DOMAINS-1130-B)', () => {
  it('is the platform zone, every store suffix zone and the company host: no second list', () => {
    expect(ownZones()).toEqual([
      ...new Set([
        BRAND.domains.marketing,
        ...BRAND.hosts.acceptedStoreSuffixes.map(s => s.slice(1)),
        BRAND.hosts.company,
      ]),
    ]);
    expect(ownZones()).toEqual(['ebda.app', 'myebda.com', 'ebdaaistudio.com']);
    for (const zone of ownZones()) {
      expect(hstsValueForHost(zone), zone).toBe(OWN);
      expect(hstsValueForHost(`x.${zone}`), zone).toBe(OWN);
    }
  });
  it('hsts.ts holds no zone literal and no ebda.store (it is not ours)', () => {
    const src = readFileSync(join(__dirname, '../../packages/shared/src/hosts/hsts.ts'), 'utf8')
      .split('\n')
      .filter(
        l => !l.trim().startsWith('*') && !l.trim().startsWith('//') && !l.trim().startsWith('/*')
      )
      .join('\n');
    expect(src).not.toMatch(/myebda|ebdaaistudio|ebda\.app|ebda\.store/);
    expect(hstsValueForHost('ebda.store')).toBe(CUSTOM);
    expect(hstsValueForHost('shop.ebda.store')).toBe(CUSTOM);
  });
});
