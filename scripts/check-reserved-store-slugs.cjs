#!/usr/bin/env node
// READ-ONLY check (Ruling MYEBDA-LAYOUT-1): which EXISTING stores hold a slug that is reserved on the store zone
// (`<slug>.myebda.com`)? Such a store keeps serving on its legacy `<slug>.ebda.app` host, but its new-zone host is a 404 until the
// owner picks another slug. This script changes nothing and renames nothing; it reads slugs and prints a verdict.
//
//   node scripts/check-reserved-store-slugs.cjs --sql
//       prints the one SELECT to run against the platform D1 (wrangler d1 execute <db> --remote --command "<sql>" --json).
//   <slugs> | node scripts/check-reserved-store-slugs.cjs
//       reads slugs from stdin: one per line, or the JSON that `wrangler d1 execute --json` prints. Exit 1 when any is reserved.
//
// Needs `npm run -w packages/shared build` first (it uses the built reserved list: the same one signup/rename/host resolution use).
const {
  isReservedSlug,
  isLegacyReservedSlug,
} = require('../packages/shared/dist/hosts/reserved-slugs.js');

const SQL = 'SELECT slug FROM stores WHERE deleted_at IS NULL ORDER BY slug';

function slugsFrom(text) {
  const t = text.trim();
  if (!t) return [];
  if (t.startsWith('[') || t.startsWith('{')) {
    const out = [];
    const walk = v => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        if (typeof v.slug === 'string') out.push(v.slug);
        else Object.values(v).forEach(walk);
      }
    };
    walk(JSON.parse(t));
    return out;
  }
  return t
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
}

function classify(slugs) {
  const newlyReserved = slugs.filter(s => isReservedSlug(s) && !isLegacyReservedSlug(s));
  const alreadyReserved = slugs.filter(s => isLegacyReservedSlug(s));
  return { checked: slugs.length, newlyReserved, alreadyReserved };
}

if (require.main === module) {
  if (process.argv.includes('--sql')) {
    process.stdout.write(`${SQL}\n`);
    process.exit(0);
  }
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', c => (input += c));
  process.stdin.on('end', () => {
    const r = classify(slugsFrom(input));
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    process.exit(r.newlyReserved.length || r.alreadyReserved.length ? 1 : 0);
  });
}

module.exports = { classify, slugsFrom, SQL };
