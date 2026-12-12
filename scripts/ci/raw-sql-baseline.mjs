#!/usr/bin/env node
/**
 * The list of raw SQL places outside the query layer (register row 933), tests/unit/store-canon-guards.baseline.json.
 *   node scripts/ci/raw-sql-baseline.mjs --write     counts the tree and writes the numbers
 * Once the list is on main it only goes down: --write refuses a higher number or a new file, and tests/unit/store-canon-guards.test.ts compares the
 * committed list with the one on main, so a number raised by hand fails too. A new file needs a reason key before the first write.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintTree } from '../foundation/tenant-isolation.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILE = 'tests/unit/store-canon-guards.baseline.json';

export const CONFIG = {
  layerDirs: ['packages/repo/src'],
  // apps/accounts and apps/status have their own databases without shop tables
  sourceDirs: [
    'apps/api/src',
    'apps/web/src',
    'apps/admin/src',
    'apps/orders/src',
    'packages/shared/src',
    'packages/database/src',
  ],
  // only the shared database: in the store schema each shop has its own Durable Object
  migrationDirs: ['packages/cf-schema/migrations/platform'],
  tenantKey: 'store_id',
};

/** file -> number of raw SQL places */
export function perFile(root = ROOT, cfg = CONFIG) {
  const out = {};
  for (const s of lintTree(root, cfg)) out[s.file] = (out[s.file] ?? 0) + 1;
  return out;
}

/** Files whose number is higher than allowed; a file that is not listed is allowed 0. */
export const grown = (now, allowed) =>
  Object.entries(now)
    .filter(([f, n]) => n > (allowed[f]?.sites ?? 0))
    .map(([f, n]) => `${f}: ${n} raw SQL places, allowed ${allowed[f]?.sites ?? 0}`);

export const sitesOf = list =>
  Object.fromEntries(Object.entries(list).map(([f, e]) => [f, e.sites]));

/** The list on main (at the merge base when the history is there). undefined = no origin/main here; null = main has no list yet. */
export function listOnMain(root = ROOT) {
  const git = (...a) =>
    execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  let ref;
  try {
    ref = git('rev-parse', '--verify', 'origin/main').trim();
  } catch {
    return undefined;
  }
  try {
    ref = git('merge-base', ref, 'HEAD').trim();
  } catch {
    // a shallow CI checkout: the PR merge commit already contains the tip of main
  }
  if (!git('ls-tree', '--name-only', ref, '--', FILE).trim()) return null;
  return JSON.parse(git('show', `${ref}:${FILE}`)).rawSql;
}

function main(argv) {
  if (argv[0] !== '--write') throw new Error('usage: raw-sql-baseline.mjs --write');
  const before = listOnMain();
  if (before === undefined) throw new Error('origin/main is not here: git fetch origin main');
  const now = perFile();
  const worse = before ? grown(now, before) : [];
  if (worse.length) throw new Error(`the list only goes down:\n${worse.join('\n')}`);
  const doc = JSON.parse(readFileSync(path.join(ROOT, FILE), 'utf8'));
  const noReason = Object.keys(now).filter(f => !doc.rawSql[f]?.reason);
  if (noReason.length) throw new Error(`no reason for: ${noReason.join(', ')}`);
  doc.rawSql = Object.fromEntries(
    Object.keys(now)
      .sort()
      .map(f => [f, { sites: now[f], reason: doc.rawSql[f].reason }])
  );
  writeFileSync(path.join(ROOT, FILE), `${JSON.stringify(doc, null, 2)}\n`);
  const total = Object.values(now).reduce((a, b) => a + b, 0);
  console.log(`${Object.keys(now).length} files, ${total} places`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`raw-sql-baseline: ${e.message}`);
    process.exit(1);
  }
}
