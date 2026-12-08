/**
 * Ruling OLD-SHOP-REDIRECT-1: the storefront deploy check with the old-address redirect off and on. An unknown shop must end in 404 either way.
 * The "good" answers come from the Worker's own redirect functions, so the check and the Worker cannot drift apart.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

let zone: string | undefined;
beforeEach(() => {
  zone = process.env.EBDA_STORE_ZONE_ENABLED;
  process.env.EBDA_STORE_ZONE_ENABLED = 'true';
});
afterEach(() => {
  if (zone === undefined) delete process.env.EBDA_STORE_ZONE_ENABLED;
  else process.env.EBDA_STORE_ZONE_ENABLED = zone;
});

/** What the Worker answers for an unknown shop when its variable is `mode`. */
const worker =
  (mode: string) =>
  (url: string): Res => {
    const u = new URL(url);
    const status = legacyStoreRedirectStatus({ LEGACY_STORE_HOST_REDIRECT: mode });
    const location = legacyStoreRedirectTarget({
      host: u.hostname,
      pathname: u.pathname,
      search: u.search,
      method: 'GET',
      enabled: status !== null,
    });
    return location && status ? { status, location } : { status: 404 };
  };
const passes = async (mode: string, serve: (url: string) => Res) => {
  const deps = { fetchProbe: async (url: string) => serve(url) };
  const results = await Promise.all(
    unknownShopProbes(mode).map((p: string) => runProbe(parseProbe(p), deps))
  );
  return results.every(r => r.ok);
};
/** The right Worker, except for what `old` changes on the old address. */
const onOld = (mode: string, old: (url: string) => Res) => (url: string) =>
  new URL(url).hostname === OLD ? old(url) : worker(mode)(url);

describe('an unknown shop after a storefront deploy', () => {
  it.each(['false', 'temporary', 'true', '', '1'])(
    'mode "%s": the Worker with the same value passes',
    async mode => expect(await passes(mode, worker(mode))).toBe(true)
  );
  it.each([
    ['false', 'temporary'],
    ['false', 'true'],
    ['temporary', 'false'],
    ['temporary', 'true'],
    ['true', 'temporary'],
    ['true', 'false'],
  ])('expected "%s" but the Worker runs "%s": fails', async (want, live) =>
    expect(await passes(want, worker(live))).toBe(false)
  );
  it.each(['false', 'temporary', 'true'])('mode "%s": a 200 fails on either zone', async mode => {
    expect(
      await passes(
        mode,
        onOld(mode, () => ({ status: 200 }))
      )
    ).toBe(false);
    const newZone200 = (url: string) =>
      new URL(url).hostname === OLD ? worker(mode)(url) : { status: 200 };
    expect(await passes(mode, newZone200)).toBe(false);
  });
  it.each([
    ['another host', () => 'https://example.com/'],
    ['another shop', (u: URL) => `https://other.myebda.com${u.pathname}${u.search}`],
    ['the bare zone', (u: URL) => `https://myebda.com${u.pathname}${u.search}`],
    ['the path dropped', () => 'https://ebda-deploy-probe.myebda.com/'],
    ['the query dropped', (u: URL) => `https://ebda-deploy-probe.myebda.com${u.pathname}`],
    ['plain http', (u: URL) => `http://ebda-deploy-probe.myebda.com${u.pathname}${u.search}`],
    ['no location', () => ''],
  ])('a redirect with %s fails', async (_name, target) => {
    const serve = onOld('temporary', url => ({ status: 302, location: target(new URL(url)) }));
    expect(await passes('temporary', serve)).toBe(false);
  });
  it('a redirect probe must name its target, so it can never pass on the status alone', () => {
    expect(() => parseProbe('https://a/|302')).toThrow();
    expect(() => parseProbe('https://a/|302|location=')).toThrow();
    expect(() => parseProbe('https://a/|302|location=http://b/')).toThrow();
  });
  it('uses the store zone of BRAND', () => {
    const hosts = new Set(
      unknownShopProbes('false').map((p: string) => new URL(p.split('|')[0]).hostname)
    );
    expect(hosts).toEqual(new Set([OLD, `ebda-deploy-probe.${BRAND.hosts.storeZone}`]));
  });
});

describe('cf-web-deploy.yml', () => {
  const y = readFileSync('.github/workflows/cf-web-deploy.yml', 'utf8');
  it('checks the mode it deploys: the same variable with the same default', () => {
    const value = "${{ vars.LEGACY_STORE_HOST_REDIRECT || 'false' }}";
    expect(y).toContain(`--var "LEGACY_STORE_HOST_REDIRECT:${value}"`);
    expect(y).toContain(`LEGACY_REDIRECT: ${value}`);
    expect(y).toContain('--unknown-shop "$LEGACY_REDIRECT"');
  });
  it('the rollback probes hold in every mode of the previous version', async () => {
    const inFile = [...y.matchAll(/--rollback-probe "([^"]+)"/g)].map(m => m[1]);
    expect(inFile).toEqual([`https://${OLD}/health|200`]);
    const [unknown, ...more] = unknownShopRollbackProbes().map(parseProbe);
    expect(more).toEqual([]);
    expect(unknown.status).toBe(404);
    const ask = (serve: (url: string) => Res) =>
      runProbe(unknown, { fetchProbe: async (u: string) => serve(u) });
    for (const mode of ['false', 'temporary', 'true'])
      expect((await ask(worker(mode))).ok).toBe(true);
    expect((await ask(() => ({ status: 200 }))).ok).toBe(false);
  });
});
