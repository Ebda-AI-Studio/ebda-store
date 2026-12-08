// A DO store with no customer-auth marker on a Worker WITHOUT Postgres: created in its DO -> served there and marked; moved in ->
// 503 + one P1; freeze and "unreadable = 503" win. `origin` runs for real on SQLite, with the tables the data move leaves behind.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { origin } from '../../packages/repo/src/do/customer-auth';
import { handleStoreAdmin } from '../../packages/cf-migrate/src/store-admin.mjs';
import { ndjson, storeDo } from '../../packages/cf-migrate/test/helpers';

const h = vi.hoisted(() => ({
  keys: new Map<string, string>(),
  readFails: false,
  writeFails: false,
  originFails: false,
  db: null as unknown,
  alerts: [] as Array<Record<string, unknown>>,
  alertOutcome: 'sent',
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
    return h.alertOutcome;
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
import {
  customerRow,
  customerRows,
  searchCustomerRows,
} from '../../apps/api/src/lib/customer-directory';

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
  h.alertOutcome = 'sent';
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

  it('the REAL data move on the real DO schema: imported, sealed or wiped again, a store is never "created here"', async () => {
    const ctx = storeDo();
    const createdHere = () => {
      const r = origin({
        all: (sql: string, v: unknown[] = []) => ctx.db.prepare(sql).all(...(v as never[])),
      } as never);
      return r.ok && r.data.createdHere;
    };
    const move = async (action: string, body: string) =>
      (
        await handleStoreAdmin(
          new Request(`https://do.test/cutover/stores/${S}/${action}`, { method: 'POST', body }),
          ctx
        )
      ).status;
    const columns = [
      'store_id',
      'slug',
      'name',
      'owner_id',
      'currency',
      'created_at',
      'updated_at',
    ];
    const head = { batch: 'moved-1', table: 'store_profile', page: 0, columns, pk: ['store_id'] };
    expect(await move('__import', ndjson(head, [[S, 's', 'S', 'o', 'EGP', 1, 1]]))).toBe(200);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM store_profile').get()).toEqual({ n: 1 });
    expect(createdHere()).toBe(false);
    expect(await move('__seal', '{}')).toBe(200);
    expect(createdHere()).toBe(false);
    // the only code that clears the ledger also clears store_profile, in one transaction
    expect(await move('__unseal', JSON.stringify({ confirm: 'wipe-and-unseal' }))).toBe(200);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM cf_import_ledger').get()).toEqual({ n: 0 });
    expect(createdHere()).toBe(false);
  });

  it('an alert that was not delivered is tried again on the next refusal', async () => {
    h.alertOutcome = 'failed';
    const refused = () =>
      expect(customerAuthRoute(S, { write: true })).rejects.toMatchObject({ statusCode: 503 });
    await refused();
    await new Promise(r => setTimeout(r, 0));
    await refused();
    expect(h.alerts).toHaveLength(2);
  });

  it('directory reads go on as "not DO-served"; a silent DO still throws', async () => {
    expect(await customerRows(S, [])).toBeNull();
    expect(await customerRow(S, null)).toBeUndefined();
    expect(await searchCustomerRows(S, 'mona')).toBeNull();
    h.originFails = true;
    await expect(customerRows(S, [])).rejects.toMatchObject({
      code: 'CUSTOMER_AUTH_CUTOVER_UNREADABLE',
    });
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
