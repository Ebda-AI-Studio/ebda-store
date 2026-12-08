// A DO store with no customer-auth marker on a Worker WITHOUT Postgres: created in its DO -> served there and marked; moved in ->
// 503 + one P1; freeze and "unreadable = 503" win. `origin` runs for real on SQLite, with the tables the data move leaves behind.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { origin } from '../../packages/repo/src/do/customer-auth';

const h = vi.hoisted(() => ({
  keys: new Map<string, string>(),
  readFails: false,
  writeFails: false,
  originFails: false,
  db: null as unknown,
  alerts: [] as Array<Record<string, unknown>>,
}));
vi.mock('../../apps/api/src/lib/postgres-present', () => ({
  postgresRemovedOnThisWorker: () => true,
}));
vi.mock('../../apps/api/src/cf/bindings', () => ({
  cfBindings: () => ({
    PLATFORM_DB: {
      prepare: () => ({
        bind: (...v: string[]) => ({
          all: async () => {
            if (h.readFails) throw new Error('d1 down');
            return {
              results: v.filter(k => h.keys.has(k)).map(k => ({ key: k, value: h.keys.get(k) })),
            };
          },
          run: async () => {
            if (h.writeFails) throw new Error('d1 down');
            h.keys.set(v[1]!, v[2]!);
          },
        }),
      }),
    },
  }),
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({
  sendAlert: async (a: Record<string, unknown>) => {
    h.alerts.push(a);
  },
}));
vi.mock('../../apps/api/src/lib/store-backend', () => ({
  backendFor: async () => 'do',
  storeDo: () => ({
    authOp: async (_id: string, op: string) => {
      if (h.originFails || op !== 'origin') throw new Error('do down');
      const r = origin(h.db as never);
      return r.ok ? { ok: true, json: JSON.stringify(r.data) } : r;
    },
  }),
}));

import {
  customerAuthOnDo,
  customerAuthRoute,
  freezeKey,
  markerKey,
  resetCustomerAuthCaches,
} from '../../apps/api/src/lib/customer-auth';

const S = '11111111-1111-4111-8111-111111111111';
let sqlite: DatabaseSync;
const created = () => sqlite.exec(`INSERT INTO store_profile VALUES ('${S}')`);
const ledger = (rows: number) => {
  sqlite.exec('CREATE TABLE cf_import_ledger (batch TEXT)');
  sqlite.exec('CREATE TABLE cf_import_state (k TEXT, v TEXT)');
  for (let i = 0; i < rows; i++) sqlite.exec("INSERT INTO cf_import_ledger VALUES ('b')");
};

beforeEach(() => {
  h.keys.clear();
  h.readFails = h.writeFails = h.originFails = false;
  h.alerts.length = 0;
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE store_profile (store_id TEXT)');
  h.db = {
    all: (sql: string, v: unknown[] = []) => sqlite.prepare(sql).all(...(v as never[])),
    run: (sql: string, v: unknown[] = []) => sqlite.prepare(sql).run(...(v as never[])),
    transactionSync: <T>(fn: () => T) => fn(),
  };
  resetCustomerAuthCaches();
});

describe('a DO store without a marker, Postgres gone', () => {
  it.each([true, false])('created in its DO: served there and marked (write: %s)', async write => {
    created();
    expect((await customerAuthRoute(S, { write })).kind).toBe('do');
    expect(h.keys.has(markerKey(S))).toBe(true);
    expect(h.alerts).toEqual([]);
  });

  it('an asked-but-never-used move surface (empty ledger tables) is still "created here"', async () => {
    created();
    ledger(0);
    expect((await customerAuthRoute(S, { write: true })).kind).toBe('do');
  });

  it('a failed marker write does not stop the shopper', async () => {
    created();
    h.writeFails = true;
    expect((await customerAuthRoute(S, { write: true })).kind).toBe('do');
  });

  it('moved in: 503 and one P1 that names the store, no marker, and the copy channel stays open', async () => {
    created();
    ledger(1);
    for (const write of [true, false])
      await expect(customerAuthRoute(S, { write })).rejects.toMatchObject({
        statusCode: 503,
        code: 'CUSTOMER_ACCOUNTS_NOT_MOVED',
      });
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ level: 'p1', context: { storeId: S } });
    expect(h.alerts[0]!.title).toContain(S); // alerts are throttled per title
    expect(h.keys.size).toBe(0);
    expect(await customerAuthOnDo(S)).toBe(false); // cf/cutover.ts closes imports on true
  });

  it('a DO with no store in it is not "created here"', async () => {
    await expect(customerAuthRoute(S, { write: true })).rejects.toMatchObject({
      code: 'CUSTOMER_ACCOUNTS_NOT_MOVED',
    });
  });

  it('the freeze, an unreadable marker and a silent DO all stay 503', async () => {
    created();
    h.keys.set(freezeKey(S), JSON.stringify({ expiresAt: Date.now() + 60_000 }));
    await expect(customerAuthRoute(S, { write: true })).rejects.toMatchObject({
      code: 'CUSTOMER_AUTH_FROZEN',
    });
    h.keys.clear();
    h.readFails = true;
    await expect(customerAuthRoute(S, { write: true })).rejects.toMatchObject({
      code: 'CUSTOMER_AUTH_CUTOVER_UNREADABLE',
    });
    h.readFails = false;
    h.originFails = true;
    await expect(customerAuthRoute(S, { write: true })).rejects.toMatchObject({
      code: 'CUSTOMER_AUTH_CUTOVER_UNREADABLE',
    });
  });
});
