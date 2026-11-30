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
// Needs `npm run -w packages/shared build` first (it uses the built lists: the same ones signup, rename and host resolution use).
const {
  isReservedSlug,
  isLegacyReservedSlug,
} = require('../packages/shared/dist/hosts/reserved-slugs.js');
const { isUnclaimableCustomDomain } = require('../packages/shared/dist/brand/index.js');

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
