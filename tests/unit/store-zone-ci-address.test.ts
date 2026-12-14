/**
 * The address CI uses for a shop (deploy check, warm step, production smoke) is the one the product gives to shoppers: the store zone while
 * EBDA_STORE_ZONE_ENABLED is `true`, the old address otherwise.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { storeOrigin } from '@ebda/shared';
import { DEMO_HOSTS } from '../../apps/web/src/lib/demo-hosts';
import { storeAddress } from '../../scripts/ci/store-zone.mjs';
// @ts-expect-error plain .mjs script, no types
import { warmAll } from '../../scripts/ci/warm-storefront.mjs';

const FLAGS = ['true', 'false', '', 'TRUE', '1'];
const VAR = "${{ vars.EBDA_STORE_ZONE_ENABLED || 'false' }}";
type Step = { name?: string; run?: string; env?: Record<string, string> };
const steps = (file: string, job: string) =>
  (
    yaml.load(readFileSync(`.github/workflows/${file}`, 'utf8')) as {
      jobs: Record<string, { steps: Step[] }>;
    }
  ).jobs[job].steps;

describe('the shop address in CI', () => {
  it.each(FLAGS)('flag "%s": the same address as storeOrigin()', flag => {
    for (const slug of ['ameliaaurum', 'ebda-deploy-probe', ...Object.values(DEMO_HOSTS)])
      expect(storeAddress(slug, flag)).toBe(storeOrigin(slug, { EBDA_STORE_ZONE_ENABLED: flag }));
  });
  it('the command prints it and refuses a bad slug', () => {
    const run = (slug: string, flag: string) =>
      spawnSync('node', ['scripts/ci/store-zone.mjs', slug], {
        env: { ...process.env, EBDA_STORE_ZONE_ENABLED: flag },
        encoding: 'utf8',
      });
    expect(run('storedemo', 'true').stdout).toBe('https://storedemo.myebda.com\n');
    expect(run('storedemo', 'false').stdout).toBe('https://storedemo.ebda.app\n');
    expect(run('a.b/c', 'true').status).toBe(1);
  });
  it('the warm step opens that address', async () => {
    for (const [zoneFlag, host] of [
      ['true', 'storedemo.myebda.com'],
      ['false', 'storedemo.ebda.app'],
    ]) {
      const opened = new Set<string>();
      const fetchImpl = async (url: string) => {
        if (!url.startsWith('https://api.')) opened.add(new URL(url).hostname);
        return { ok: false, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
      };
      await warmAll(['storedemo'], { fetchImpl, log: () => {}, zoneFlag });
      expect([...opened]).toEqual([host]);
    }
    const warm = steps('cf-web-deploy.yml', 'deploy').find(s => s.run?.includes('warm-storefront'));
    expect(warm?.env?.EBDA_STORE_ZONE_ENABLED).toBe(VAR);
  });
  it('the production smoke starts on that address', () => {
    const journey = steps('prod-smoke-journey.yml', 'journey').find(s => s.name === 'Run journeys');
    expect(journey?.env?.EBDA_STORE_ZONE_ENABLED).toBe(VAR);
    expect(journey?.run).toContain('url="$(node scripts/ci/store-zone.mjs "$s")"');
    expect(journey?.run).toContain('PRELAUNCH_STOREFRONT_URL="$url" PRELAUNCH_STORE_SLUG="$s"');
  });
});
