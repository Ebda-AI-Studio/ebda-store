/**
 * "Email me every new order" is on for every NEW shop, whoever creates it. The guard lists every place in the repo that writes a
 * new store row: a new one fails here until it is added, and a product one must pass through `newStoreSettings`.
 * The shops really made are tested per way: sign-up, super admin and POST /stores on workerd with the Durable Object
 * (apps/api/workers-test/owner-new-order-mail.test.ts), the same two services on Postgres in provisioning-store-timezone and
 * store-service-slug-rules.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { newStoreSettings } from '../../apps/api/src/lib/new-store-settings';

const ROOT = join(__dirname, '..', '..');
const WRITES_A_STORE =
  /\bstore\.(?:create|createMany|createManyAndReturn|upsert)\(|\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+(?:public\.)?["`]?stores["`]?[\s(]|\.bootstrapStore\(/gi;

function storeWriters(): Record<string, string> {
  const files = execFileSync('git', ['ls-files', 'apps', 'packages', 'scripts', 'loadtests'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .filter(f => /\.(?:ts|tsx|mts|js|mjs)$/.test(f))
    .filter(f => !/(?:^|\/)(?:__tests__|test|tests|workers-test|workers-do)\/|\.test\./.test(f));
  const out: Record<string, string> = {};
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    if (src.match(WRITES_A_STORE)) out[f] = src;
  }
  return out;
}

/** file -> how many store rows it writes through `newStoreSettings`. */
const PRODUCT: Record<string, number> = {
  'apps/api/src/lib/store-create-do.ts': 1,
  'apps/api/src/services/provisioning.service.ts': 1,
  'apps/api/src/services/store.service.ts': 1,
};
/** Not a new shop: copies the directory columns of an existing store row to D1, never its settings. */
const MIRROR = 'apps/api/src/lib/store-directory-sync.ts';
/** Our own demo, test and load-test shops: no key = off. */
const SEEDS = [
  'scripts/ci/workerd-smoke.mjs',
  'scripts/ops/drill-fixture.mjs',
  'loadtests/search-local/seed.ts',
  'packages/database/prisma/seed-loadtest-stores.ts',
  'packages/database/prisma/seed.ts',
  'scripts/storedemo/scenario-stores.mjs',
  'scripts/storedemo/seed.mjs',
  'scripts/visual/seed-card-overflow.mjs',
];

describe('every way to create a shop', () => {
  const found = storeWriters();

  it('is listed here', () => {
    expect(Object.keys(found).sort()).toEqual([...Object.keys(PRODUCT), MIRROR, ...SEEDS].sort());
  });

  it.each(Object.entries(PRODUCT))('%s: the new-order mail is on', (file, n) => {
    const src = found[file];
    expect(src.match(/settings: newStoreSettings\(/g) ?? []).toHaveLength(n);
    // one more `store.create` in a listed file is seen too
    expect((src.match(/\bstore\.(?:create|createMany|upsert)\(/g) ?? []).length).toBe(
      file.endsWith('store-create-do.ts') ? 0 : n
    );
  });

  it.each(SEEDS)('%s: our own shops stay off', file => {
    expect(found[file]).not.toMatch(/emailMeNewOrders|newStoreSettings/);
  });
});

describe('newStoreSettings', () => {
  it('on unless the creator said no, the other settings unchanged', () => {
    expect(newStoreSettings({ currency: 'EGP' })).toEqual({
      currency: 'EGP',
      emailMeNewOrders: true,
    });
    expect(newStoreSettings({ emailMeNewOrders: undefined }).emailMeNewOrders).toBe(true);
    expect(newStoreSettings({ emailMeNewOrders: false }).emailMeNewOrders).toBe(false);
  });
});
