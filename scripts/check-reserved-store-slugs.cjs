#!/usr/bin/env node
// READ-ONLY pre-flip checks (Rulings MYEBDA-LAYOUT-1, DOMAINS-1130-B). Both must come back EMPTY before EBDA_STORE_ZONE_ENABLED is set.
// This script changes nothing and renames nothing; it reads rows and prints a verdict.
//
//  1. slugs: which EXISTING stores hold a slug that is reserved on the store zone (`<slug>.myebda.com`)? Such a store keeps serving on
//     its legacy `<slug>.ebda.app` host (links and redirects stay there), but it never gets a zone host until the owner picks another slug.
//  2. domains: which stores hold (as `domain` or `pending_domain`) a brand host as a custom domain, e.g. `myebda.com` or `x.myebda.com`
//     (main did not refuse them before the store zone existed)? Those would shadow the zone.
//
//   node scripts/check-reserved-store-slugs.cjs --sql           prints the slug SELECT
//   node scripts/check-reserved-store-slugs.cjs --sql-domains   prints the custom-domain SELECT
//   <rows> | node scripts/check-reserved-store-slugs.cjs        reads rows from stdin: slugs one per line, or the JSON that
//                                                               `wrangler d1 execute --json` prints (objects with slug / domain /
//                                                               pending_domain). Exit 1 when anything is found.
// It uses the built lists (the same ones signup, rename and host resolution use) and needs NO manual build step: when
// `packages/shared/dist` is missing or stale (a root checkout built weeks ago has no `isLegacyReservedSlug`), it compiles
// the shared package from source into a temp dir (never into the checkout), loads the lists, and removes the temp dir. When
// the lists still cannot be loaded it exits 2 with a message: a gate that cannot run must never read as "nothing found".
// CHECK_SLUGS_DIST (a dist-shaped dir) and CHECK_SLUGS_NO_BUILD=1 exist for the test of exactly that failure.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const NEEDED = [
  ['hosts/reserved-slugs.js', ['isReservedSlug', 'isLegacyReservedSlug']],
  ['brand/index.js', ['isUnclaimableCustomDomain']],
];

function tryLoad(dir) {
  try {
    const fns = {};
    for (const [file, names] of NEEDED) {
      const mod = require(path.join(dir, file));
      for (const name of names) {
        if (typeof mod[name] !== 'function') return null;
        fns[name] = mod[name];
      }
    }
    return fns;
  } catch {
    return null;
  }
}

function cannotRun(why) {
  process.stderr.write(
    `check-reserved-store-slugs: CANNOT RUN (${why}). This is not "no problems found": fix it and rerun.\n`
  );
  process.exit(2);
}

let lists = null;
function loadLists() {
  if (lists) return lists;
  const forced = process.env.CHECK_SLUGS_DIST;
  lists = tryLoad(forced || path.join(ROOT, 'packages/shared/dist'));
  if (lists) return lists;
  if (forced || process.env.CHECK_SLUGS_NO_BUILD)
    cannotRun('the built reserved-slug lists are missing or stale and the auto-build is off');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reserved-slugs-'));
  try {
    const tsc = require.resolve('typescript/bin/tsc', { paths: [ROOT] });
    spawnSync(process.execPath, [tsc, '-p', path.join(ROOT, 'packages/shared'), '--outDir', tmp], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    lists = tryLoad(tmp);
  } catch (e) {
    cannotRun(`compiling packages/shared failed: ${e.message}`);
  } finally {
    // every module the lists need is already in memory once loaded (CommonJS requires are eager)
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (!lists) cannotRun('compiling packages/shared did not produce the reserved-slug lists');
  return lists;
}

const SQL = 'SELECT slug FROM stores WHERE deleted_at IS NULL ORDER BY slug';
const DOMAIN_SQL =
  'SELECT slug, domain, pending_domain FROM stores WHERE deleted_at IS NULL AND (domain IS NOT NULL OR pending_domain IS NOT NULL) ORDER BY slug';

function rowsFrom(text) {
  const t = text.trim();
  if (!t) return [];
  if (t.startsWith('[') || t.startsWith('{')) {
    const out = [];
    const walk = v => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        if ('slug' in v || 'domain' in v || 'pending_domain' in v) out.push(v);
        else Object.values(v).forEach(walk);
      }
    };
    walk(JSON.parse(t));
    return out;
  }
  return t
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .map(slug => ({ slug }));
}

function classify(rows) {
  const { isReservedSlug, isLegacyReservedSlug, isUnclaimableCustomDomain } = loadLists();
  const slugs = rows.map(r => r.slug).filter(s => typeof s === 'string');
  const claimedBrandHosts = [];
  for (const r of rows)
    for (const col of ['domain', 'pending_domain'])
      if (typeof r[col] === 'string' && isUnclaimableCustomDomain(r[col]))
        claimedBrandHosts.push({ slug: r.slug ?? null, column: col, host: r[col] });
  return {
    checked: rows.length,
    newlyReserved: slugs.filter(s => isReservedSlug(s) && !isLegacyReservedSlug(s)),
    alreadyReserved: slugs.filter(s => isLegacyReservedSlug(s)),
    claimedBrandHosts,
  };
}

if (require.main === module) {
  if (process.argv.includes('--sql')) {
    process.stdout.write(`${SQL}\n`);
    process.exit(0);
  }
  if (process.argv.includes('--sql-domains')) {
    process.stdout.write(`${DOMAIN_SQL}\n`);
    process.exit(0);
  }
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', c => (input += c));
  process.stdin.on('end', () => {
    const r = classify(rowsFrom(input));
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    process.exit(
      r.newlyReserved.length || r.alreadyReserved.length || r.claimedBrandHosts.length ? 1 : 0
    );
  });
}

module.exports = { classify, rowsFrom, SQL, DOMAIN_SQL };
