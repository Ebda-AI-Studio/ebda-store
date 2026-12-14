import { spawnSync } from 'node:child_process';
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

/** The read-only existing-store check (Ruling MYEBDA-LAYOUT-1): it must flag a store holding a newly reserved slug and rename nothing. */
const run = (args: string[], input = '') =>
  spawnSync('node', ['scripts/check-reserved-store-slugs.cjs', ...args], {
    input,
    encoding: 'utf8',
  });

describe('scripts/check-reserved-store-slugs.cjs', () => {
  it('prints the one read-only SELECT', () => {
    const r = run(['--sql']);
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^SELECT slug FROM stores WHERE deleted_at IS NULL/);
    expect(r.stdout).not.toMatch(/\b(UPDATE|DELETE|INSERT)\b/i);
  });
  it('prints the read-only custom-domain SELECT and flags a brand host held as domain or pending_domain', () => {
    const q = run(['--sql-domains']);
    expect(q.stdout).toMatch(/^SELECT slug, domain, pending_domain FROM stores/);
    expect(q.stdout).not.toMatch(/\b(UPDATE|DELETE|INSERT)\b/i);
    const rows = JSON.stringify([
      {
        results: [
          { slug: 'amelia', domain: 'ameliaaurum.com', pending_domain: null },
          { slug: 'a', domain: 'myebda.com', pending_domain: null },
          { slug: 'b', domain: null, pending_domain: 'shop.MYEBDA.com' },
          { slug: 'c', domain: 'ebda.store', pending_domain: null },
          { slug: 'd', domain: 'ebda.app', pending_domain: null },
        ],
      },
    ]);
    const r = run([], rows);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).claimedBrandHosts.map((x: { slug: string }) => x.slug)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
    expect(run([], JSON.stringify([{ slug: 'amelia', domain: 'ameliaaurum.com' }])).status).toBe(0);
  });
  it('exits 0 for ordinary slugs and 1 with the offenders for newly reserved ones (lines or wrangler JSON)', () => {
    expect(run([], 'amelia\npecanbee\n').status).toBe(0);
    const bad = run([], 'amelia\nshop\ndemo\napi\n');
    expect(bad.status).toBe(1);
    const out = JSON.parse(bad.stdout);
    expect(out.newlyReserved).toEqual(['shop', 'demo']);
    expect(out.alreadyReserved).toEqual(['api']);
    const wrangler = JSON.stringify([{ results: [{ slug: 'amelia' }, { slug: 'checkout' }] }]);
    expect(JSON.parse(run([], wrangler).stdout).newlyReserved).toEqual(['checkout']);
  });
});

// A gate that cannot run must never read as "nothing found". A root checkout built weeks ago has a stale `dist` without
// `isLegacyReservedSlug`; the CLI used to crash with a TypeError there, and the test above only passed where CI had just built.
describe('scripts/check-reserved-store-slugs.cjs cannot pass silently', () => {
  const temps: string[] = [];
  const tempDir = (prefix: string) => {
    const d = mkdtempSync(path.join(tmpdir(), prefix));
    temps.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('a stale built list (missing an export) is a loud exit 2 with no verdict, never an empty result', () => {
    const stale = tempDir('slug-gate-stale-');
    mkdirSync(path.join(stale, 'hosts'));
    mkdirSync(path.join(stale, 'brand'));
    writeFileSync(
      path.join(stale, 'hosts/reserved-slugs.js'),
      'exports.isReservedSlug = () => true;'
    );
    writeFileSync(path.join(stale, 'brand/index.js'), '');
    const r = spawnSync('node', ['scripts/check-reserved-store-slugs.cjs'], {
      input: 'shop\n',
      encoding: 'utf8',
      env: { ...process.env, CHECK_SLUGS_DIST: stale },
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('CANNOT RUN');
    expect(r.stdout).toBe('');
  });

  it('with NO built dist at all it compiles from source, still flags a reserved slug, and leaves nothing behind', () => {
    // a throwaway repo root: the script, the tsconfig chain and a COPY of the shared sources, but no dist
    const root = tempDir('slug-gate-root-');
    mkdirSync(path.join(root, 'scripts'));
    copyFileSync(
      'scripts/check-reserved-store-slugs.cjs',
      path.join(root, 'scripts/check-reserved-store-slugs.cjs')
    );
    copyFileSync('tsconfig.base.json', path.join(root, 'tsconfig.base.json'));
    symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'));
    const shared = path.join(root, 'packages/shared');
    mkdirSync(shared, { recursive: true });
    copyFileSync('packages/shared/tsconfig.json', path.join(shared, 'tsconfig.json'));
    copyFileSync('packages/shared/package.json', path.join(shared, 'package.json'));
    cpSync('packages/shared/src', path.join(shared, 'src'), { recursive: true });
    expect(existsSync(path.join(shared, 'dist'))).toBe(false);
    // its own temp folder: in the shared one another run of the script changed the list in between
    const own = tempDir('slugs-own-tmp-');

    const r = spawnSync('node', [path.join(root, 'scripts/check-reserved-store-slugs.cjs')], {
      env: { ...process.env, TMPDIR: own },
      input: 'amelia\nshop\ndemo\napi\n',
      encoding: 'utf8',
    });
    expect(r.status).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.newlyReserved).toEqual(['shop', 'demo']); // a reserved slug is a non-empty newlyReserved
    expect(out.alreadyReserved).toEqual(['api']);
    expect(existsSync(path.join(shared, 'dist'))).toBe(false); // it never builds into the checkout
    expect(readdirSync(own).filter(n => n.startsWith('reserved-slugs-'))).toEqual([]); // and removes its temp dir
  }, 180_000);
});
