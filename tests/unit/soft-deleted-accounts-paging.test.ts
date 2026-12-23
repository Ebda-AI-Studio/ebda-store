/**
 * The monthly erasure of accounts deleted over a year ago. Without ERASE_WHOLE_BACKLOG it tries 200 a month as it always did, but an
 * account that failed no longer holds the place of others, and the rest is reported as a number. With it, everybody is reached.
 * Driven through the real job and the store's real account table.
 */
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nodeSyncSql } from '../../packages/repo/test/node-sync-sql';
import * as accounts from '../../packages/repo/src/do/customer-auth';
import { answerAuthOp } from '../../packages/repo/src/rpc/customer-auth';
import { decodeRpc, encodeRpc } from '../../packages/repo/src/rpc/codec';

type Db = ReturnType<typeof nodeSyncSql>;
const h = vi.hoisted(() => ({
  stores: new Map<string, unknown>(),
  broken: new Set<string>(),
  /** fails once, then answers */
  hiccup: new Set<string>(),
  /** answers, fails once when asked for the accounts that failed before, then answers */
  secondReadFails: new Set<string>(),
  failing: new Set<string>(),
  alerts: [] as Array<{ level: string; body: string; context?: Record<string, unknown> }>,
  warned: [] as string[],
}));
vi.mock('@ebda/database', async () =>
  (await import('./helpers/database-mock')).databaseMock({
    defaultStoreIds: [],
    prisma: {},
    // the job's order filter reads it when the module loads
    extra: { Prisma: { DbNull: null } },
  })
);
vi.mock('@api/lib/postgres-present', () => ({ postgresRemovedOnThisWorker: () => true }));
// unordered on purpose: the job must not depend on the directory's order
vi.mock('@api/lib/store-backend', () => ({
  doStoreIdList: async () => [...h.stores.keys()].reverse(),
}));
vi.mock('@api/lib/customer-auth', () => ({
  CUSTOMER_ACCOUNTS_NOT_MOVED: 'CUSTOMER_ACCOUNTS_NOT_MOVED',
  customerAuthRoute: async (storeId: string) => ({
    kind: 'do',
    client: {
      // through the store's own call table, so an operation that is not exposed there fails here too
      call: async (op: string, a: unknown) => {
        const secondRead = (a as { failedBefore?: boolean }).failedBefore === true;
        if (
          h.hiccup.delete(storeId) ||
          h.broken.has(storeId) ||
          (secondRead && h.secondReadFails.delete(storeId))
        )
          throw new Error('store does not answer');
        const r = await answerAuthOp(h.stores.get(storeId) as Db, op, encodeRpc(a));
        if (!r.ok) throw new Error(r.code);
        return decodeRpc(r.json);
      },
    },
  }),
}));
vi.mock('@api/services/auth.service', () => ({
  AuthService: {
    eraseAccount: async (id: string, o: { storeHint: string }) => {
      if (h.failing.has(id)) throw new Error('erase failed');
      accounts.eraseCustomer(h.stores.get(o.storeHint) as Db, { userId: id });
      return {};
    },
  },
  eraseNeedsCrmReview: () => false,
}));
vi.mock('@api/services/alerts.service', () => ({
  sendAlert: async (a: never) => void h.alerts.push(a),
}));
vi.mock('@api/lib/repo-factory', () => ({ storeRepo: vi.fn(), storeMoney: vi.fn() }));
vi.mock('@api/middleware/security', () => ({ auditLog: vi.fn(async () => undefined) }));
vi.mock('@api/lib/logger', () => ({
  default: {
    info: vi.fn(),
    warn: (_f: unknown, m: string) => void h.warned.push(m),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { createFunction: (options: unknown, handler: unknown) => ({ options, handler }) },
}));
vi.mock('@api/services/payment-providers/instapay-receipt.service', () => ({
  InstapayReceiptService: {},
}));
vi.mock('@api/services/search-log.service', () => ({
  SEARCH_LOG_RETENTION_DAYS: 90,
  purgeSearchLogAcrossStores: vi.fn(),
}));
vi.mock('@api/services/catalogue-replace-backup.service', () => ({
  purgeReplaceBackupsAcrossStores: vi.fn(),
}));
vi.mock('@api/services/ai-call-meter-rollup', () => ({ rollUpAiCallMeter: vi.fn() }));

import { softDeletedUserAnonymize } from '@api/lib/inngest/functions/data-retention';

const LONG_AGO = Date.now() - 400 * 86_400_000;
type Ev = { name: string; data?: Record<string, unknown> };
type Out = { anonymized: number; failed: number; done: boolean; waiting?: number | null };
const job = softDeletedUserAnonymize as unknown as {
  options: { triggers: Array<{ event?: string }> };
  handler: (a: unknown) => Promise<Out>;
};

function store(id: string, count: number): Db {
  const db = nodeSyncSql(new DatabaseSync(':memory:'));
  accounts.ensureCustomerAuthSchema(db);
  // inserted backwards: insertion order is not id order
  for (let i = count - 1; i >= 0; i--) {
    const userId = `${id}-u${String(i).padStart(4, '0')}`;
    db.run(
      `INSERT INTO _cauth_users (id, email, password_hash, first_name, last_name, created_at, updated_at) VALUES (?, ?, 'h', 'A', 'B', 1, 1)`,
      [userId, `${userId}@x.test`]
    );
    accounts.softDelete(db, { userId }, LONG_AGO);
  }
  h.stores.set(id, db);
  return db;
}
const left = (db: Db) =>
  db.all('SELECT id FROM _cauth_users WHERE erased_at IS NULL ORDER BY id', []).map(r => r.id);

async function runToTheEnd() {
  const queue: Ev[] = [{ name: 'inngest/scheduled.timer', data: { cron: '0 2 1 * *' } }];
  const results: Out[] = [];
  while (queue.length > 0) {
    if (results.length > 10) throw new Error('the job keeps queueing itself');
    results.push(
      await job.handler({
        event: queue.shift(),
        step: {
          run: async (_id: string, fn: () => unknown) => fn(),
          sendEvent: async (_id: string, ev: Ev) => void queue.push(ev),
        },
      })
    );
  }
  return results;
}

beforeEach(() => {
  h.stores.clear();
  h.broken.clear();
  h.hiccup.clear();
  h.secondReadFails.clear();
  h.failing.clear();
  h.alerts.length = 0;
  h.warned.length = 0;
  vi.stubEnv('ERASE_WHOLE_BACKLOG', '');
});

describe('monthly erasure past 200 accounts, setting off (the default)', () => {
  it('201 accounts: 200 as always, one run, and the last one is reported as a number', async () => {
    const a = store('a', 150);
    const b = store('b', 51);
    const runs = await runToTheEnd();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ anonymized: 200, failed: 0, waiting: 1, done: false });
    expect(left(a).length + left(b).length).toBe(1);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ level: 'info', context: { waiting: 1 } });
    expect(JSON.stringify(h.alerts)).not.toMatch(/-u\d{4}|@x\.test/);
  });

  it('exactly 200 accounts: nobody waits and the run is done', async () => {
    store('a', 200);
    expect((await runToTheEnd()).at(-1)).toMatchObject({ anonymized: 200, waiting: 0, done: true });
    expect(h.alerts).toEqual([]);
  });

  it('200 failing accounts never cause more than 200 tries, and next month the others go first', async () => {
    const a = store('a', 200);
    const b = store('b', 1); // a later store: the failing ones of the first must not hide it
    for (let i = 0; i < 200; i++) h.failing.add(`a-u${String(i).padStart(4, '0')}`);
    expect(await runToTheEnd()).toMatchObject([{ failed: 200, waiting: 1, done: false }]);
    expect(left(b)).toHaveLength(1);
    expect(await runToTheEnd()).toMatchObject([{ anonymized: 1, failed: 199 }]);
    expect(left(b)).toEqual([]);
    expect(left(a)).toHaveLength(200);
  });

  it('a store that fails to answer once is asked again in the same run, inside the limit of 200', async () => {
    const a = store('a', 150);
    const b = store('b', 60);
    h.hiccup.add('a');
    expect(await runToTheEnd()).toMatchObject([
      { anonymized: 200, failed: 0, unreadStores: 0, waiting: 10, done: false },
    ]);
    expect(left(b)).toEqual([]);
    expect(left(a)).toHaveLength(10);
  });

  it('a store that answers and then fails once never gets an account queued twice', async () => {
    const a = store('a', 3);
    h.secondReadFails.add('a');
    expect(await runToTheEnd()).toMatchObject([
      { anonymized: 3, failed: 0, unreadStores: 0, done: true },
    ]);
    expect(left(a)).toEqual([]);
    expect(h.alerts).toEqual([]);
  });

  it('a follow-up run that finds the setting switched off erases nobody', async () => {
    const a = store('a', 5);
    const out = await job.handler({
      event: {
        name: 'retention/soft-deleted.continue',
        data: { after: { store: 'a', user: 'a-u0001' }, failed: 0, unreadStores: 0 },
      },
      step: { run: async (_id: string, fn: () => unknown) => fn(), sendEvent: vi.fn() },
    });
    expect(out).toMatchObject({ anonymized: 0, waiting: 5, done: false });
    expect(left(a)).toHaveLength(5);
  });
});

describe('monthly erasure past 200 accounts, ERASE_WHOLE_BACKLOG=true', () => {
  beforeEach(() => void vi.stubEnv('ERASE_WHOLE_BACKLOG', 'true'));

  it('201 accounts in two stores are all erased, and only the last run says done', async () => {
    const a = store('a', 150);
    const b = store('b', 51);
    const runs = await runToTheEnd();
    expect([left(a), left(b)]).toEqual([[], []]);
    expect(runs.reduce((n, r) => n + r.anonymized, 0)).toBe(201);
    expect(runs.map(r => r.done)).toEqual([false, true]);
    expect(h.warned.some(m => /more accounts remain/.test(m))).toBe(true);
    expect(h.alerts).toEqual([]);
  });

  it('200 accounts that fail do not keep the 201st waiting, and the end is reported as not done', async () => {
    const a = store('a', 201);
    for (let i = 0; i < 200; i++) h.failing.add(`a-u${String(i).padStart(4, '0')}`);
    const runs = await runToTheEnd();
    expect(left(a)).toHaveLength(200);
    expect(left(a)).not.toContain('a-u0200');
    expect(runs.at(-1)!.done).toBe(false);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ level: 'p1', context: { failed: 200, unreadStores: 0 } });
    expect(JSON.stringify(h.alerts)).not.toContain('@x.test');
  });

  it('a store that does not answer is reported and never stops the others', async () => {
    store('a', 1);
    const b = store('b', 1);
    h.broken.add('a');
    const runs = await runToTheEnd();
    expect(left(b)).toEqual([]);
    expect(runs.at(-1)!.done).toBe(false);
    expect(h.alerts[0]).toMatchObject({ context: { failed: 0, unreadStores: 1 } });
  });

  it('listens to the event it queues for itself', () => {
    expect(job.options.triggers.map(t => t.event)).toContain('retention/soft-deleted.continue');
  });
});
