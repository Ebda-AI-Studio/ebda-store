import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import ts from 'typescript';
import { BRAND, storeSuffixes } from '../../packages/shared/src/brand';

/**
 * Review follow-ups of #1163 (Ruling DOMAINS-1): the EBDA_STORE_ZONE_ENABLED flag must actually reach every place that decides trust,
 * and the zone has no second switch.
 */
const read = (p: string) => readFileSync(p, 'utf8');
const jsonc = (p: string) => {
  const r = ts.parseConfigFileTextToJson(p, read(p));
  if (r.error) throw new Error(`cannot parse ${p}`);
  return r.config as { compatibility_date: string; compatibility_flags: string[] };
};
afterEach(() => {
  delete process.env.EBDA_STORE_ZONE_ENABLED;
});

describe('the flag reaches process.env in every Worker that decides trust', () => {
  // Workers expose `vars` on process.env by default only from compat date 2025-04-01 (with nodejs_compat); older dates need the explicit flag.
  const populates = (c: { compatibility_date: string; compatibility_flags: string[] }) =>
    c.compatibility_flags.includes('nodejs_compat_populate_process_env') ||
    (c.compatibility_flags.includes('nodejs_compat') && c.compatibility_date >= '2025-04-01');
  it.each(['web', 'admin', 'api'])(
    '%s: nodejs_compat + a date or flag that populates process.env',
    app => {
      expect(populates(jsonc(`apps/${app}/wrangler.jsonc`))).toBe(true);
    }
  );
  it('the generator emits the populate flag for the old-date Workers (admin, orders) too', () => {
    const gen = read('scripts/cf-setup-local.sh');
    expect(gen).toContain(
      '"compatibility_flags": ["nodejs_compat", "nodejs_compat_populate_process_env"]'
    );
  });
});

describe('deploy workflows carry the flag', () => {
  it.each(['web', 'admin'])('cf-%s-deploy passes it to the config generator step', app => {
    const wf = read(`.github/workflows/cf-${app}-deploy.yml`);
    const step = wf.slice(
      wf.indexOf(`Generate the ${app} Worker config`),
      wf.indexOf(`Build ${app} for Cloudflare`)
    );
    expect(step).toContain(
      "EBDA_STORE_ZONE_ENABLED: ${{ vars.EBDA_STORE_ZONE_ENABLED || 'false' }}"
    );
  });
  it.each(['web', 'admin', 'api'])(
    'cf-%s-deploy passes it to the Worker as a var (default false)',
    app => {
      expect(read(`.github/workflows/cf-${app}-deploy.yml`)).toContain(
        `--var "EBDA_STORE_ZONE_ENABLED:\${{ vars.EBDA_STORE_ZONE_ENABLED || 'false' }}"`
      );
    }
  );
});

describe('the store zone has ONE switch: the flag (no constant to flip)', () => {
  it('BRAND.domains.storeSuffix stays the legacy suffix; the zone is BRAND.hosts.storeZone, trusted only by the flag', () => {
    expect(BRAND.domains.storeSuffix).toBe('.ebda.app');
    expect(storeSuffixes({})).toEqual(['.ebda.app']);
    expect(storeSuffixes({ EBDA_STORE_ZONE_ENABLED: 'true' })).toEqual([
      `.${BRAND.hosts.storeZone}`,
      '.ebda.app',
    ]);
  });
  it('the admin BROWSER bundle gets the same repo variable at build time (store links shown in the dashboard)', () => {
    const wf = read('.github/workflows/cf-admin-deploy.yml');
    const build = wf.slice(
      wf.indexOf('Build admin for Cloudflare'),
      wf.indexOf('Record the version')
    );
    expect(build).toContain(
      "NEXT_PUBLIC_EBDA_STORE_ZONE_ENABLED: ${{ vars.EBDA_STORE_ZONE_ENABLED || 'false' }}"
    );
  });
  it('the route generator emits the zone wildcard only with the flag (a zone route for a zone not in the account fails the deploy)', () => {
    const root = mkdtempSync(join(tmpdir(), 'ebda-flag-'));
    try {
      mkdirSync(join(root, 'scripts'), { recursive: true });
      mkdirSync(join(root, 'packages/shared/dist/brand'), { recursive: true });
      writeFileSync(
        join(root, 'packages/shared/dist/brand/index.js'),
        `exports.BRAND = ${JSON.stringify(BRAND)};`
      );
      cpSync('scripts/cf-routes.cjs', join(root, 'scripts/cf-routes.cjs'));
      const run = (env: NodeJS.ProcessEnv) =>
        execFileSync('node', [join(root, 'scripts/cf-routes.cjs'), 'web'], {
          env,
          stdio: 'pipe',
        }).toString();
      const base = { ...process.env };
      delete base.EBDA_STORE_ZONE_ENABLED;
      expect(run(base)).not.toContain('myebda.com');
      expect(run({ ...base, EBDA_STORE_ZONE_ENABLED: 'true' })).toContain('*.myebda.com/*');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
