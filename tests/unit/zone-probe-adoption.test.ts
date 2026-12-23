/**
 * Canon M09 (trust before ownership), register rows 1069 / 1098: the foundation zone-probe is vendored, it covers every host the
 * product trusts, and no new source file hard-codes a host of our zones (the base domain is ONE setting, the brand config).
 *
 * Mutation proof: delete scripts/foundation/zone-probe.mjs (or its foundation.lock.json entry) and the vendoring tests go red; add
 * `const h = 'https://x.ebda.app'` to any apps/ or packages/ source file and the ratchet goes red; change a host in
 * scripts/ci/owned-zone-hosts.json away from BRAND.hosts and the pin goes red.
 *
 * Refresh the ratchet after REMOVING hard-coded hosts: UPDATE_ZONE_HOST_BASELINE=1 npx vitest run tests/unit/zone-probe-adoption.test.ts
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error - plain .mjs script, no type declarations
import {
  extractBrandHosts,
  findHardcodedHosts,
  parseZones,
  uncovered,
  zoneOf,
} from '../../scripts/foundation/zone-probe.mjs';
import { BRAND } from '../../packages/shared/src/brand';

const ROOT = join(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const ZONES = ['ebda.app', 'myebda.com', 'ebdaaistudio.com'];

describe('zone-probe is vendored from the pinned foundation tag', () => {
  it('exists and carries the sha256 the lock pins (a hand edit or a missing file fails)', () => {
    const lock = JSON.parse(read('foundation.lock.json')) as { files: Record<string, string> };
    const p = 'scripts/foundation/zone-probe.mjs';
    expect(existsSync(join(ROOT, p))).toBe(true);
    expect(lock.files[p]).toBe(
      createHash('sha256')
        .update(readFileSync(join(ROOT, p)))
        .digest('hex')
    );
  });
});

describe('zone-probe runs in CI', () => {
  const wf = read('.github/workflows/cf-api-deploy-verify.yml');
  it('the scheduled deploy verify runs it on BOTH host lists, with a read-only token that is not the deploy key', () => {
    expect(wf).toContain(
      'node scripts/foundation/zone-probe.mjs --brand packages/shared/src/brand/index.ts --cf-token-env CF_ZONE_READ_TOKEN'
    );
    expect(wf).toContain(
      'node scripts/foundation/zone-probe.mjs --brand scripts/ci/owned-zone-hosts.json --cf-token-env CF_ZONE_READ_TOKEN'
    );
    expect(wf).toContain('CF_ZONE_READ_TOKEN: ${{ secrets.CF_ZONE_READ_TOKEN }}');
    expect(wf).not.toMatch(/zone-probe[^\n]*CLOUDFLARE_API_TOKEN/);
  });
  it('a missing token is a visible SKIP, never a silent pass', () => {
    expect(wf).toMatch(/::warning::zone-probe SKIPPED/);
  });
});

describe('every host the product trusts sits in a zone of ours', () => {
  const brandText = read('packages/shared/src/brand/index.ts');
  const owned = JSON.parse(read('scripts/ci/owned-zone-hosts.json')) as {
    domains: Record<string, string>;
  };

  it('BRAND.domains: all covered by the Cloudflare zones we own', () => {
    const hosts = extractBrandHosts(brandText, 'domains') as string[];
    expect(hosts.length).toBeGreaterThan(8);
    expect(uncovered(hosts, ZONES)).toEqual([]);
  });
  it('the probe fails a host whose zone we do not own (the guard can fail)', () => {
    const hosts = extractBrandHosts(brandText, 'domains') as string[];
    expect(uncovered(hosts, ['myebda.com'])).toContain('api.ebda.app');
    expect(uncovered(['ebda.store'], ZONES)).toEqual(['ebda.store']);
  });
  it('a zone that is not active yet does not count as owned', () => {
    expect(
      parseZones([
        { name: 'ebda.app', status: 'active' },
        { name: 'myebda.com', status: 'pending' },
      ])
    ).toEqual(['ebda.app']);
  });
  it('scripts/ci/owned-zone-hosts.json is exactly the store zone and the company host of the brand config', () => {
    expect(owned.domains).toEqual({
      storeZone: BRAND.hosts.storeZone,
      company: BRAND.hosts.company,
    });
    expect(uncovered(Object.values(owned.domains), ZONES)).toEqual([]);
  });
  it('the other hosts of BRAND.hosts are in a zone of ours, except the deliberately unclaimable ones', () => {
    const hosts = [
      BRAND.hosts.customDomainTarget,
      BRAND.hosts.chat,
      BRAND.hosts.company,
      BRAND.hosts.storeZone,
    ];
    expect(uncovered(hosts, ZONES)).toEqual([]);
    for (const h of BRAND.hosts.unclaimableCustomDomains) expect(zoneOf(h, ZONES)).toBeNull();
  });
});

// Hard-coded host literals under our zones in product code. Existing ones are frozen per file; a NEW file or a higher count fails.
const BASELINE = 'tests/unit/zone-probe-hardcoded-hosts.baseline.json';
const SKIP_DIRS = new Set([
  'node_modules',
  '.next',
  '.open-next',
  'out',
  'dist',
  '.git',
  'coverage',
  '.wrangler',
  'graphify-out',
  'fixtures',
  '__tests__',
  'tests',
  'test',
  'e2e',
  'docs',
  'generated',
]);
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const TESTISH = /\.(?:test|spec|stories|d)\.[cm]?[jt]sx?$|\.generated\.[cm]?[jt]sx?$/;
function walk(dir: string): { path: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : walk(join(dir, e.name));
    return CODE.test(e.name) && !TESTISH.test(e.name)
      ? [
          {
            path: relative(ROOT, join(dir, e.name)).split(sep).join('/'),
            text: readFileSync(join(dir, e.name), 'utf8'),
          },
        ]
      : [];
  });
}
function currentCounts(): Record<string, number> {
  const files = [...walk(join(ROOT, 'apps')), ...walk(join(ROOT, 'packages'))]
    // the brand config and the vendored foundation ARE where the hosts live
    .filter(f => !/^packages\/shared\/src\/(brand|foundation)\//.test(f.path));
  const counts: Record<string, number> = {};
  for (const line of findHardcodedHosts(files, ZONES) as string[]) {
    const p = line.slice(0, line.indexOf(':'));
    counts[p] = (counts[p] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

describe('hard-coded hosts of our zones in product code (ratchet)', () => {
  it('no new file and no higher count than the frozen baseline', () => {
    const now = currentCounts();
    if (process.env.UPDATE_ZONE_HOST_BASELINE === '1')
      writeFileSync(join(ROOT, BASELINE), `${JSON.stringify(now, null, 2)}\n`);
    const base = JSON.parse(read(BASELINE)) as Record<string, number>;
    const worse = Object.entries(now)
      .filter(([p, n]) => n > (base[p] ?? 0))
      .map(([p, n]) => `${p}: ${n} hard-coded host(s), baseline ${base[p] ?? 0}`);
    expect(
      worse,
      'import the host from BRAND (packages/shared/src/brand) instead of writing it out'
    ).toEqual([]);
  });
  it('the detector sees a hard-coded host and ignores one in the brand config', () => {
    const hit = findHardcodedHosts(
      [{ path: 'apps/x/src/a.ts', text: "const u = 'https://acme.ebda.app/x';" }],
      ZONES
    );
    expect(hit).toHaveLength(1);
    expect(
      findHardcodedHosts(
        [{ path: 'packages/shared/src/brand.ts', text: "a: 'api.ebda.app'" }],
        ZONES
      )
    ).toEqual([]);
  });
});
