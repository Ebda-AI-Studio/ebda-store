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
  return { d1, status, sqlite };
}

/** One tick without Postgres against one StoreDO copy. */
function repairWith(
  d1: ReturnType<typeof platformDb>['d1'],
  pushed: Array<Record<string, unknown>>,
  copy: { status: string; billingSuspendedReason: string | null },
  alerts: string[] = []
) {
  const noPostgres = async () => {
    throw new Error('no Postgres');
  };
  return reconcileStoreDirectory({
    d1,
    pgAll: noPostgres,
    pgLive: noPostgres,
    doRecord: async () => ({ slug: 'alpha', ...copy }),
    repairMirror: async (_id, fields) => void pushed.push(fields),
    alert: title => void alerts.push(title),
  });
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

  it('never empties the billing reason of a copy that is still suspended', async () => {
    const { d1 } = platformDb();
    const pushed: Array<Record<string, unknown>> = [];
    const copy = { status: 'suspended', billingSuspendedReason: 'unpaid' };
    const alerts: string[] = [];
    const report = await repairWith(d1, pushed, copy, alerts);
    expect(pushed).toEqual([]);
    expect(report.alertOnly.map(c => c.id)).toEqual([ID]);
    expect(alerts).toHaveLength(1);
  });

  it('alerts the same difference once a day, and a new one at once', async () => {
    const { d1 } = platformDb();
    const alerts: string[] = [];
    const tick = (status: string) =>
      repairWith(d1, [], { status, billingSuspendedReason: null }, alerts);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      await tick('inactive');
      await tick('inactive');
      expect(alerts).toHaveLength(1);
      // another status is another difference
      await tick('suspended');
      expect(alerts).toHaveLength(2);
      // gone, then back: forgotten, so loud again
      await tick('active');
      await tick('suspended');
      expect(alerts).toHaveLength(3);
      clock.mockReturnValue(1_000_000 + 86_400_000);
      await tick('suspended');
      expect(alerts).toHaveLength(4);
    } finally {
      clock.mockRestore();
    }
  });

  it('names every shop across ticks when there are more than one alert can hold', async () => {
    const { d1, sqlite } = platformDb();
    const ids = [ID];
    for (let i = 10; i < 34; i++) {
      const id = `22222222-2222-4222-8222-2222222222${i}`;
      ids.push(id);
      sqlite
        .prepare(
          "INSERT INTO stores (id, name, slug, owner_id, status, storage_backend) VALUES (?, 'S', ?, 'o1', 'active', 'do')"
        )
        .run(id, `s-${i}`);
    }
    const bodies: string[] = [];
    const down = async () => {
      throw new Error('no Postgres');
    };
    const tick = () =>
      reconcileStoreDirectory({
        d1,
        pgAll: down,
        pgLive: down,
        doRecord: async id => ({
          slug: id === ID ? 'alpha' : `s-${id.slice(-2)}`,
          status: 'inactive',
        }),
        alert: (_title, body) => void bodies.push(body),
      });
    await tick();
    await tick();
    await tick();
    expect(bodies).toHaveLength(2);
    for (const id of ids) expect(bodies.join()).toContain(id);
  });

  it('tries an alert again when it did not go out', async () => {
    const { d1 } = platformDb();
    let calls = 0;
    const down = async () => {
      throw new Error('no Postgres');
    };
    const tick = () =>
      reconcileStoreDirectory({
        d1,
        pgAll: down,
        pgLive: down,
        doRecord: async () => ({ slug: 'alpha', status: 'inactive' }),
        alert: () => (calls++ === 0 ? 'failed' : 'sent'),
      });
    await tick();
    await tick();
    await tick();
    expect(calls).toBe(2);
  });

  it('a shop the directory says is suspended stays suspended when the copy says open', async () => {
    const { d1, status, sqlite } = platformDb();
    sqlite
      .prepare(
        "UPDATE stores SET status = 'suspended', billing_suspended_reason = 'unpaid' WHERE id = ?"
      )
      .run(ID);
    const pushed: Array<Record<string, unknown>> = [];
    const report = await repairWith(d1, pushed, {
      status: 'active',
      billingSuspendedReason: null,
    });
    expect(report.keptRestrictive.map(c => c.id)).toEqual([ID]);
    expect(status()).toMatchObject({ status: 'suspended' });
    for (const fields of pushed) expect(fields).not.toHaveProperty('status');
  });

  it('leaves a shop open even when Postgres has it both suspended and deleted', async () => {
    const { d1, status, sqlite } = platformDb();
    const report = await reconcileStoreDirectory({
      d1,
      pgAll: async () => [
        {
          id: ID,
          slug: 'alpha',
          status: 'suspended',
          plan: 'starter',
          hasDomain: false,
          hasPendingDomain: false,
        },
      ],
      pgLive: async () => [],
      doRecord: async () => ({ slug: 'alpha', status: 'active' }),
      alert: () => undefined,
    });
    expect(report.alertOnly.map(c => c.id)).toEqual([ID]);
    expect(status()).toMatchObject({ status: 'active' });
    const row = sqlite.prepare('SELECT deleted_at FROM stores WHERE id = ?').get(ID);
    expect(row).toMatchObject({ deleted_at: null });
  });

  it('keeps a closure the directory knows when the copy still says open', async () => {
    const { d1, status, sqlite } = platformDb();
    sqlite.prepare("UPDATE stores SET status = 'inactive' WHERE id = ?").run(ID);
    const pushed: Array<Record<string, unknown>> = [];
    const report = await repairWith(d1, pushed, {
      status: 'active',
      billingSuspendedReason: null,
    });
    expect(report.keptRestrictive.map(c => c.id)).toEqual([ID]);
    expect(status()).toMatchObject({ status: 'inactive' });
  });

  it('a shop we suspended ourselves never opens through the repair', async () => {
    const { d1, status, sqlite } = platformDb();
    sqlite.prepare("UPDATE stores SET status = 'suspended' WHERE id = ?").run(ID);
    const pushed: Array<Record<string, unknown>> = [];
    await repairWith(d1, pushed, { status: 'inactive', billingSuspendedReason: 'unpaid' });
    expect(status()).toMatchObject({ status: 'suspended' });
    for (const fields of pushed) expect(fields).not.toHaveProperty('status');
  });
});
