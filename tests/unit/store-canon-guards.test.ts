/**
 * The vendored foundation guards, run on this repo (register rows 925, 933, 939). They sit in ONE unit test file on purpose: the unit job
 * already has a machine and an install, so no CI job is added. The file walks the tree (readdirSync), so it runs on every PR (row 800).
 *   tenant   raw SQL outside the query layer may only go down, per file (store-canon-guards.baseline.json); every table of the SHARED
 *            database carries store_id or has a written reason. The behaviour proof stays apps/api/workers-do/two-store-isolation.test.ts.
 *   runtime  the money and tenant proofs below are tagged and run on workerd, not on a look-alike.
 *   crons    every schedule in a wrangler file is one Cloudflare accepts.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
// @ts-expect-error - plain .mjs script, no type declarations
import * as tenant from '../../scripts/foundation/tenant-isolation.mjs';
// @ts-expect-error - plain .mjs script, no type declarations
import * as rawSql from '../../scripts/ci/raw-sql-baseline.mjs';
// @ts-expect-error - plain .mjs script, no type declarations
import * as runtime from '../../scripts/foundation/runtime-tests-guard.mjs';
// @ts-expect-error - plain .mjs script, no type declarations
import * as cron from '../../scripts/foundation/cron-lint.mjs';
import baseline from './store-canon-guards.baseline.json';

const ROOT = path.resolve(__dirname, '../..');
type Entry = { sites: number; reason: string };
const RAW_SQL = baseline.rawSql as Record<string, Entry>;

const { perFile, grown, sitesOf, listOnMain } = rawSql;
const CONFIG = {
  ...rawSql.CONFIG,
  exemptTables: Object.keys(baseline.sharedTablesWithoutStoreId),
};

const tmp = mkdtempSync(path.join(tmpdir(), 'store-canon-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const put = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
  writeFileSync(path.join(tmp, rel), text);
};

describe('tenant isolation', () => {
  it('no new raw SQL outside the query layer (the baseline only goes down)', () => {
    const now = perFile(ROOT, CONFIG);
    expect(Object.keys(now).length).toBeGreaterThan(0);
    expect(grown(now, RAW_SQL)).toEqual([]);
  });
  it('every baseline entry says why', () => {
    const reasons = baseline.reasons as Record<string, string>;
    for (const [f, e] of Object.entries(RAW_SQL))
      expect(reasons[e.reason]?.length ?? 0, f).toBeGreaterThan(20);
    for (const [t, why] of Object.entries(baseline.sharedTablesWithoutStoreId))
      expect(why.length, t).toBeGreaterThan(10);
  });
  it('no number in the list is higher than on main, and no file is new', () => {
    const before = listOnMain();
    // a pull request job fetches main, so there the comparison always happens
    if (process.env.GITHUB_EVENT_NAME === 'pull_request') expect(before).not.toBeUndefined();
    if (before) expect(grown(sitesOf(RAW_SQL), before)).toEqual([]);
    // the list starts with 246 places (main on 2026-12-12, written by raw-sql-baseline.mjs --write)
    const total = Object.values(RAW_SQL).reduce((n, e) => n + e.sites, 0);
    expect(total).toBeLessThanOrEqual(246);
  });
  it('a number raised by hand and a new file are both refused', () => {
    const [file, entry] = Object.entries(RAW_SQL)[0]!;
    const raised = {
      ...RAW_SQL,
      [file]: { ...entry, sites: entry.sites + 1 },
      'apps/api/src/new.ts': { sites: 1, reason: 'older' },
    };
    expect(grown(sitesOf(raised), RAW_SQL)).toHaveLength(2);
    expect(grown(sitesOf(RAW_SQL), RAW_SQL)).toEqual([]);
  });
  it('every table of the shared database carries store_id or a written reason', () => {
    const r = tenant.coverageTree(ROOT, CONFIG);
    expect(r.tenantTables.length).toBeGreaterThan(10);
    expect(r.problems.filter((p: { why: string }) => p.why.includes('has no'))).toEqual([]);
  });
  it('refuses a new raw query and a new shared table without the key', () => {
    put('src/route.ts', "db.prepare('SELECT * FROM orders');\n");
    put('migrations/1.sql', 'CREATE TABLE notes (id TEXT, body TEXT);\n');
    const cfg = { layerDirs: ['src/db'], sourceDirs: ['src'], migrationDirs: ['migrations'] };
    expect(grown(perFile(tmp, cfg), {})).toHaveLength(1);
    expect(tenant.coverageTree(tmp, cfg).problems).toHaveLength(1);
  });
});

describe('money and tenant proofs run on the production runtime', () => {
  const PROOFS = [
    'apps/api/workers-do/two-store-isolation.test.ts',
    'apps/api/workers-do/refund-documents.test.ts',
    'apps/api/workers-test/tenant-isolation.test.ts',
    'apps/api/workers-test/money-path.test.ts',
    'apps/api/workers-test/money-journeys.test.ts',
  ];
  const CONFIGS = ['apps/api/vitest.workers-do.config.mts', 'apps/api/vitest.workers.config.mts'];
  it.each(PROOFS)('%s is tagged and imports no look-alike database', f => {
    expect(runtime.taggedTests(ROOT, [f])).toEqual([f]);
    expect(readFileSync(path.join(ROOT, f), 'utf8')).not.toMatch(
      /from ['"](@electric-sql\/pglite|better-sqlite3|node:sqlite|sql\.js|@ebda\/database)['"]/
    );
  });
  it('both API worker configs still use the workers pool', () => {
    expect(runtime.workersConfigs(ROOT, CONFIGS).map((c: { file: string }) => c.file)).toEqual(
      CONFIGS
    );
  });
  it('a tagged test may not sit where the Node runner collects it', () => {
    // assembled, so this file does not tag itself
    const tag = new RegExp(`^\\s*//\\s*@runtime:\\s*${'workers'}\\b`, 'm');
    const wrong: string[] = [];
    const visit = (dir: string) => {
      for (const e of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const p = `${dir}/${e.name}`;
        if (e.isDirectory()) visit(p);
        else if (/\.test\.tsx?$/.test(p) && tag.test(readFileSync(path.join(ROOT, p), 'utf8')))
          wrong.push(p);
      }
    };
    visit('tests');
    expect(wrong).toEqual([]);
  });
});

describe('crons', () => {
  it('every schedule of every Worker is one Cloudflare accepts', () => {
    let seen = 0;
    for (const app of readdirSync(path.join(ROOT, 'apps'))) {
      const file = path.join(ROOT, 'apps', app, 'wrangler.jsonc');
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue; // an app without a Worker
      }
      for (const c of cron.cronsFromWrangler(text, file)) {
        seen++;
        expect(cron.lintCron(c), `${app}: ${c}`).toEqual([]);
      }
    }
    expect(seen).toBeGreaterThan(5);
  });
  it('refuses a weekday written as a number', () => {
    expect(cron.lintCron('0 3 * * 0')).not.toEqual([]);
  });
});
