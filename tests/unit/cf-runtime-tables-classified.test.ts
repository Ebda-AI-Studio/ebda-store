// A table a Durable Object creates at run time is in no migration, so the registry generator cannot see it. In a StoreDO, one
// that is neither classified nor left out of `storeTables` refuses every export and erasure of that store (erasure_retry).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STORE_DO_REGISTRY } from '../../apps/api/src/cf/erasure/registry';
import { storeTables } from '../../apps/api/src/cf/store-do/tables';

const ROOT = path.resolve(__dirname, '../..');
const SOURCES = ['packages/repo/src', 'apps/api/src/cf', 'packages/cf-migrate/src'];
/** The full generated schema: the generator already refuses an unclassified table there. */
const MIGRATIONS = path.join('apps/api/src/cf/store-do', 'migrations.ts');

/** Tables of OTHER Durable Object classes: no StoreDO ever holds them. A new name here needs that to be true. */
const NOT_IN_STORE_DO = [
  'kv', // auth-state-core
  'lst',
  'lst_exp', // auth-state-core's, created in packages/repo/src/do/auth-lists.ts
  'leases', // job-gate
  'debounce',
  'subs', // store-realtime
  'meta', // store-schedule
  'schedule',
  'premium_ai_budget_day', // PremiumAiBudget
  'premium_ai_budget_stores',
  'premium_ai_budget_attempts',
  'premium_ai_budget_reservations',
];
/** Names built at run time, with every value each takes (keyed-op.ts, analytics-ops.ts). A new token fails the test. */
const TEMPLATED: Record<string, string[]> = {
  '${table}': ['_stock_ops', '_money_ops'],
  '${LEDGER}': ['_analytics_import'],
};

/**
 * OPEN, waiting for a decision. `__seal` / `__rebase` keep the primary key of every row in it, and one of those keys holds a
 * buyer key (store_whatsapp_consents), so it is neither no-pii nor safe to leave out of `storeTables`. A store that still holds
 * it keeps refusing exports and erasures (fail closed).
 */
const OPEN = ['cf_seal_baseline'];

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(d => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === '__tests__' ? [] : sources(p);
    return /\.(ts|mjs)$/.test(d.name) && !/\.test\./.test(d.name) && p !== MIGRATIONS ? [p] : [];
  });
}
const created = SOURCES.flatMap(sources).flatMap(f =>
  [
    ...fs
      .readFileSync(path.join(ROOT, f), 'utf8')
      .matchAll(/CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\$\{\w+\}|\w+)/g),
  ].flatMap(m => TEMPLATED[m[1]] ?? [m[1]])
);
const backedUp = (names: string[]) =>
  storeTables({ exec: () => ({ toArray: () => names.map(name => ({ name })) }) });

describe('tables created at run time', () => {
  it('finds them (the scan itself works)', () => {
    expect(created).toContain('erasure_retry');
    expect(created).toContain('cf_import_ledger');
    expect(created).toContain('_analytics_import');
  });

  it('each is classified for erasure, left out of the store tables, or belongs to another object', () => {
    const open = backedUp([...new Set(created)]).filter(
      t => !(t in STORE_DO_REGISTRY) && !NOT_IN_STORE_DO.includes(t) && !OPEN.includes(t)
    );
    expect(open).toEqual([]);
  });
});
