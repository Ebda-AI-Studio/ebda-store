/**
 * Ruling OLD-SHOP-REDIRECT-1: the storefront deploy check for every setting of the store zone and of the old-address redirect. An unknown shop must
 * end in 404 in all of them, a shop that exists must redirect, and switching the zone off (the documented way back) must get through the check.
 * The redirect answers come from the Worker's own functions. That an unknown shop is never redirected is the Worker entry's rule
 * (apps/web/sentry-worker-entry.ts, tested in web-store-legacy-redirect.test.ts); the model below repeats it. Until 2026-12-22 it did not:
 * the check expected a redirect for the unknown shop, and every storefront deploy rolled back.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { BRAND, legacyStoreRedirectStatus, legacyStoreRedirectTarget } from '@ebda/shared';
import {
  parseProbe,
  runProbe,
  unknownShopProbes,
  unknownShopRollbackProbes,
} from '../../scripts/ci/deploy-guard.mjs';

type Res = { status: number; location?: string; body?: string };
const OLD = 'ebda-deploy-probe.ebda.app';
const NEW = `ebda-deploy-probe.${BRAND.hosts.storeZone}`;
const REAL_OLD = 'storedemo.ebda.app';
const REAL_NEW = `storedemo.${BRAND.hosts.storeZone}`;
const MODES = ['false', 'temporary', 'true'];

let before: string | undefined;
beforeEach(() => {
  before = process.env.EBDA_STORE_ZONE_ENABLED;
});
afterEach(() => {
  if (before === undefined) delete process.env.EBDA_STORE_ZONE_ENABLED;
  else process.env.EBDA_STORE_ZONE_ENABLED = before;
});

/** What the unknown and the real shop get from a Worker with these two values. `route`: does the store zone reach the Worker (cf-routes.cjs: only with the zone on). */
const worker =
  (mode: string, zone = 'true', route = zone === 'true') =>
  (url: string): Res => {
    process.env.EBDA_STORE_ZONE_ENABLED = zone;
    const u = new URL(url);
    if (u.hostname.endsWith(`.${BRAND.hosts.storeZone}`) && !route)
      throw new Error('nothing answers on the store zone');
    if (u.hostname === OLD || u.hostname === NEW) return { status: 404 };
    const status = legacyStoreRedirectStatus({ LEGACY_STORE_HOST_REDIRECT: mode });
    const location = legacyStoreRedirectTarget({
      host: u.hostname,
      pathname: u.pathname,
      search: u.search,
      method: 'GET',
      enabled: status !== null,
    });
    return location && status ? { status, location } : { status: 200 };
  };
const allPass = async (probes: string[], serve: (url: string) => Res) => {
  const deps = { fetchProbe: async (url: string) => serve(url) };
  const results = await Promise.all(probes.map(p => runProbe(parseProbe(p), deps)));
  return results.every(r => r.ok);
};
const passes = (mode: string, serve: (url: string) => Res, zone = 'true') =>
  allPass(unknownShopProbes(mode, zone), serve);
/** The right Worker, except for what `answer` changes on one host. */
const except = (host: string, mode: string, answer: (url: string) => Res) => (url: string) =>
  new URL(url).hostname === host ? answer(url) : worker(mode)(url);

describe('what the check expects', () => {
  const at = (host: string, status: number, to = '') =>
    ['/', '/products?probe=1'].map(
      p => `https://${host}${p}|${status}${to && `|location=https://${to}${p}`}`
    );
  const unknown = [...at(OLD, 404), ...at(NEW, 404)];
  const zoneOff = [...at(OLD, 404), `https://${REAL_OLD}/ar|200`];
  it.each([
    ['true', 'false', unknown],
    ['true', 'temporary', [...unknown, ...at(REAL_OLD, 302, REAL_NEW)]],
    ['true', 'true', [...unknown, ...at(REAL_OLD, 301, REAL_NEW)]],
    ['false', 'false', zoneOff],
    ['false', 'temporary', zoneOff],
    ['false', 'true', zoneOff],
  ])('zone "%s", redirect "%s"', async (zone, mode, expected) => {
    expect(unknownShopProbes(mode, zone)).toEqual(expected);
    expect(await passes(mode, worker(mode, zone), zone)).toBe(true);
  });
});

describe('the store zone switched off', () => {
  it.each(MODES)('redirect "%s": a version with the zone off stays live', async mode =>
    expect(await passes(mode, worker(mode, 'false'), 'false')).toBe(true)
  );
  it.each(MODES)('redirect "%s": a 200 or a redirect on the old address fails', async mode => {
    expect(await passes(mode, () => ({ status: 200 }), 'false')).toBe(false);
    expect(await passes(mode, worker('temporary', 'true'), 'false')).toBe(false);
  });
  it('after an automatic rollback only a version that answers on the old address counts as restored', async () => {
    const probes = unknownShopRollbackProbes('false');
    expect(await allPass(probes, worker('false', 'true', false))).toBe(true);
    expect(await allPass(probes, worker('true', 'false'))).toBe(true);
    expect(await allPass(probes, worker('temporary', 'true', false))).toBe(false);
  });
});

describe('the store zone on', () => {
  // Expected "false" is not in the list: with the redirect off the real shop is not asked.
  it.each([
    ['temporary', 'false'],
    ['temporary', 'true'],
    ['true', 'temporary'],
    ['true', 'false'],
  ])('expected "%s" but the Worker runs "%s": fails', async (want, live) =>
    expect(await passes(want, worker(live))).toBe(false)
  );
  it.each(MODES)('mode "%s": an unknown shop with a 200 fails on either zone', async mode => {
    for (const host of [OLD, NEW]) {
      const serve = except(host, mode, () => ({ status: 200 }));
      expect(await passes(mode, serve)).toBe(false);
    }
  });
  it.each(MODES)('mode "%s": an unknown shop that redirects first fails', async mode => {
    const serve = except(OLD, mode, url => ({ status: 301, location: url.replace(OLD, NEW) }));
    expect(await passes(mode, serve)).toBe(false);
  });
  it.each([
    ['another host', () => 'https://example.com/'],
    ['another shop', (u: URL) => `https://other.myebda.com${u.pathname}${u.search}`],
    ['the bare zone', (u: URL) => `https://myebda.com${u.pathname}${u.search}`],
    ['the path dropped', () => 'https://storedemo.myebda.com/'],
    ['the query dropped', (u: URL) => `https://storedemo.myebda.com${u.pathname}`],
    ['plain http', (u: URL) => `http://storedemo.myebda.com${u.pathname}${u.search}`],
    ['no location', () => ''],
  ])('a redirect with %s fails', async (_name, target) => {
    const answer = (url: string) => ({ status: 302, location: target(new URL(url)) });
    const serve = except(REAL_OLD, 'temporary', answer);
    expect(await passes('temporary', serve)).toBe(false);
  });
  it('a redirect probe must name its target, so it can never pass on the status alone', () => {
    expect(() => parseProbe('https://a/|302')).toThrow();
    expect(() => parseProbe('https://a/|302|location=')).toThrow();
    expect(() => parseProbe('https://a/|302|location=http://b/')).toThrow();
  });
  it('the rollback probe holds in every mode of the previous version, zone on or off', async () => {
    const probes = unknownShopRollbackProbes('true');
    for (const mode of MODES)
      for (const zone of ['true', 'false'])
        expect(await allPass(probes, worker(mode, zone, true))).toBe(true);
    expect(await allPass(probes, () => ({ status: 200 }))).toBe(false);
  });
});

describe('settings that do not fit together stop before the deploy', () => {
  const ask = (...args: string[]) =>
    spawnSync('node', ['scripts/ci/deploy-guard.mjs', 'unknown-shop', ...args], {
      encoding: 'utf8',
    });
  it('zone on: a redirect value the Worker does not know is refused by name', () => {
    for (const mode of ['302', 'permanent', 'TRUE']) {
      const r = ask('--unknown-shop', mode, '--store-zone', 'true');
      expect(r.status).toBe(2);
      expect(r.stdout).toContain(`LEGACY_STORE_HOST_REDIRECT is "${mode}"`);
      expect(legacyStoreRedirectStatus({ LEGACY_STORE_HOST_REDIRECT: mode })).toBeNull();
    }
  });
  it('zone off: the redirect is not read, so no value of it blocks the way back', () => {
    for (const mode of [...MODES, 'permanent']) {
      const r = ask('--unknown-shop', mode, '--store-zone', 'false');
      expect(r.status).toBe(0);
      expect(r.stdout.includes('::warning::')).toBe(mode !== 'false');
    }
  });
  it('one setting without the other is refused', () => {
    expect(ask('--unknown-shop', 'false').status).toBe(2);
    expect(ask('--store-zone', 'true').status).toBe(2);
  });
});

describe('cf-web-deploy.yml', () => {
  const y = readFileSync('.github/workflows/cf-web-deploy.yml', 'utf8');
  it('checks what it deploys: the same two variables with the same defaults, before and after the deploy', () => {
    for (const [name, env] of [
      ['LEGACY_STORE_HOST_REDIRECT', 'LEGACY_REDIRECT'],
      ['EBDA_STORE_ZONE_ENABLED', 'STORE_ZONE'],
    ]) {
      const value = `\${{ vars.${name} || 'false' }}`;
      expect(y).toContain(`--var "${name}:${value}"`);
      expect(y.split(`          ${env}: ${value}\n`).length - 1).toBe(2);
    }
    const args = '--unknown-shop "$LEGACY_REDIRECT" --store-zone "$STORE_ZONE"';
    expect(y.split(args).length - 1).toBe(2);
    const early = y.indexOf(`deploy-guard.mjs unknown-shop ${args}`);
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(y.indexOf('- run: npm ci'));
  });
  it('its own rollback probe is the health address', () => {
    const inFile = [...y.matchAll(/--rollback-probe "([^"]+)"/g)].map(m => m[1]);
    expect(inFile).toEqual([`https://${OLD}/health|200`]);
  });
});
