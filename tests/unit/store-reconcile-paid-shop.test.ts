/**
 * The hourly directory repair must not close a shop D1 has open just because the StoreDO copy still says `suspended`:
 * that copy can be older than the payment that reopened the shop.
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, expect, vi } from 'vitest';

vi.mock('@ebda/database', () => ({
  prisma: {},
  runInTenantContext: async (_id: string, fn: () => unknown) => fn(),
  onClosedTenantTxAccess: () => undefined,
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ store: { findUnique: async () => null } }),
}));
vi.mock('../../apps/api/src/lib/store-backend', () => ({
  backendFor: async () => 'do',
  storeDo: () => ({}),
}));

import { reconcileStoreDirectory } from '../../apps/api/src/lib/store-directory-reconcile';

const ID = '11111111-1111-4111-8111-111111111111';

function platformDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(
    ['0001_init.sql', '0002_invariants.sql']
      .map(f =>
        fs.readFileSync(
          new URL(`../../packages/cf-schema/migrations/platform/${f}`, import.meta.url),
          'utf8'
        )
      )
      .join('\n')
  );
  sqlite
    .prepare(
      "INSERT INTO stores (id, name, slug, owner_id, status, storage_backend) VALUES (?, 'Alpha', 'alpha', 'o1', 'active', 'do')"
    )
    .run(ID);
  const d1 = {
    prepare: (sql: string) => ({
      bind: (...v: unknown[]) => ({
        all: async <T>() => ({ results: sqlite.prepare(sql).all(...(v as never[])) as T[] }),
        run: async () => sqlite.prepare(sql).run(...(v as never[])),
      }),
    }),
  };
  const status = () => sqlite.prepare('SELECT status FROM stores WHERE id = ?').get(ID);
  return { d1, status };
}

describe('hourly store-directory repair after a payment', () => {
  it('leaves a shop open in D1 when its StoreDO still says suspended', async () => {
    const { d1, status } = platformDb();
    const pushed: unknown[] = [];
    const noPostgres = async () => {
      throw new Error('no Postgres');
    };
    await reconcileStoreDirectory({
      d1,
      pgAll: noPostgres,
      pgLive: noPostgres,
      doRecord: async () => ({ slug: 'alpha', status: pushed.length ? 'active' : 'suspended' }),
      repairMirror: async (_id, fields) => void pushed.push(fields),
      alert: () => undefined,
    });
    expect(status()).toMatchObject({ status: 'active' });
  });
});
