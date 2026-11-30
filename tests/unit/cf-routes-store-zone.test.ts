import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND } from '../../packages/shared/src/brand';

/** Ruling DOMAINS-1: the myebda.com store-zone route is emitted only after the zone exists (EBDA_STORE_ZONE_ENABLED). */
function webRoutes(zoneReady: boolean): { pattern: string; zone_name?: string }[] {
  const root = mkdtempSync(join(tmpdir(), 'ebda-cf-store-zone-'));
  try {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    mkdirSync(join(root, 'packages/shared/dist/brand'), { recursive: true });
    writeFileSync(
      join(root, 'packages/shared/dist/brand/index.js'),
      `exports.BRAND = ${JSON.stringify(BRAND)};`
    );
    cpSync('scripts/cf-routes.cjs', join(root, 'scripts/cf-routes.cjs'));
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (zoneReady) env.EBDA_STORE_ZONE_ENABLED = 'true';
    else delete env.EBDA_STORE_ZONE_ENABLED;
    const out = execFileSync('node', [join(root, 'scripts/cf-routes.cjs'), 'web'], {
      env,
    }).toString();
    return JSON.parse(`{${out.trim().replace(/,$/, '')}}`).routes;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('storefront wildcard routes per store zone', () => {
  it('without the flag only the main zone wildcard and */* are emitted', () => {
    const r = webRoutes(false);
    expect(r.map(x => x.zone_name)).toEqual([BRAND.domains.marketing, BRAND.domains.marketing]);
  });
  it('with the flag every accepted store suffix gets a wildcard in its own zone', () => {
    const r = webRoutes(true);
    expect(r).toContainEqual({ pattern: '*.ebda.app/*', zone_name: 'ebda.app' });
    expect(r).toContainEqual({ pattern: '*.myebda.com/*', zone_name: 'myebda.com' });
    expect(JSON.stringify(r)).not.toContain('ebda.store');
    expect(r[r.length - 1]).toEqual({ pattern: '*/*', zone_name: BRAND.domains.marketing });
  });
});
