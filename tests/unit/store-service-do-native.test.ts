/**
 * N-18 (Rulings NZ-D11, NZ-D14): `StoreService.create` writes D1 + the DO and `StoreService.delete` skips its Postgres phase for a
 * store that has no Postgres row. Postgres is POISONED except the one existence probe `delete` makes (answers null).
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, expect, vi, beforeEach } from 'vitest';
// these cases run a deletion: the legal hold (LEGAL-STOP-1223) is lifted here; legal-stop.test.ts proves the hold
vi.mock('@api/config/store-deletion-hold', () => ({ storeDeletionHeld: () => false }));
import {
  bootstrapStoreRows,
  encodeRpc,
  decodeRpc,
  readStoreRecord,
  createD1Client,
} from '@ebda-src/repo';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { META, openSqlite } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';

const h = vi.hoisted(() => ({
  d1: null as unknown,
  doDb: null as unknown,
  closed: [] as string[],
  reopened: [] as string[],
  archived: [] as string[],
  archiveFails: false,
  moneyRefused: false,
  clientsDeleted: [] as string[],
  anonymised: [] as string[],
  paymentsScrubbed: [] as string[],
  pgProbes: 0,
  trialUsed: new Set<string>(),
  emailUnreadable: false,
}));

vi.mock('@ebda/database', () => {
  const boom = () => {
    throw new Error('POSTGRES TOUCHED');
  };
  return {
    prisma: new Proxy({}, { get: boom }),
    // `delete`'s only Postgres read for a DO store: "is there a Postgres row?" -> no
    withStore: async (_id: string, fn: (tx: unknown) => unknown) => {
      h.pgProbes++;
      return fn({ store: { findUnique: async () => null } });
    },
    withUser: boom,
    withMoneyTx: boom,
    withSystemJob: boom,
    scopeTransaction: boom,
    asPlatformOperator: boom,
    afterTxCommit: () => false,
    afterTenantTxCommit: () => false,
    runInTenantContext: boom,
    onClosedTenantTxAccess: () => undefined,
    Prisma: {},
  };
});
vi.mock('../../apps/api/src/lib/store-backend', () => ({
  backendFor: async () => 'do',
  storeDo: () => ({
    bootstrapStore: async (id: string, json: string) => ({
      ok: true,
      data: bootstrapStoreRows(
        nodeSqlRunner(h.doDb as DatabaseSync),
        META as never,
        id,
        decodeRpc(json)
      ),
    }),
    storeRecord: async (id: string, fields?: string[]) => {
      const r = readStoreRecord(nodeSqlRunner(h.doDb as DatabaseSync), META as never, id, fields);
      return r
        ? { ok: true, data: { json: encodeRpc(r.record), missing: r.missing } }
        : { ok: false, code: 'STORE_NOT_FOUND', status: 404 };
    },
    // FOLD-ERASURE-2: the post-commit anonymisation of the closed DO
    eraseSubject: async (subj: { storeId: string; kind: string }) => {
      h.anonymised.push(`${subj.kind}:${subj.storeId}`);
      return { erased: {}, remaining: 0 };
    },
    reopenAfterFailedDelete: async (id: string) => {
      h.reopened.push(id);
      return { ok: true };
    },
    closeIfNoMoneyInFlight: async (id: string) => {
      if (h.moneyRefused) return { ok: true, data: { refused: true, counts: { paidOrders: 1 } } };
      h.closed.push(id);
      return { ok: true, data: { closed: true, token: 't1' } };
    },
  }),
}));
vi.mock('../../apps/api/src/services/billing/payments-erasure', () => ({
  paymentsErasurePort: {
    scrub: async (ids: string[]) => {
      h.paymentsScrubbed.push(...ids);
      return { erased: 0 };
    },
    remaining: async () => 0,
  },
}));
// Ruling FISCAL-ARCHIVE-1: the fail-closed fiscal archive step of a DO store delete (its own behaviour is pinned in
// fiscal-archive-do.test.ts); here it succeeds, or fails like the real one (503 FISCAL_ARCHIVE_FAILED) when `archiveFails` is set.
vi.mock('../../apps/api/src/lib/fiscal-archive-do', async () => {
  const { AppError } = await import('../../apps/api/src/middleware/error-handler');
  return {
    archiveDoStoreFiscal: async (id: string) => {
      if (h.archiveFails)
        throw new AppError(
          503,
          'FISCAL_ARCHIVE_FAILED',
          'The fiscal records could not be archived'
        );
      h.archived.push(id);
      return { manifest: {}, written: true };
    },
  };
});
vi.mock('../../apps/api/src/lib/platform-db', () => ({
  requirePlatformDb: async () => h.d1,
  platformDb: async () => h.d1,
}));
vi.mock('../../apps/api/src/services/accounting/account.service', () => ({
  seedCoaForStore: async () => 27,
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({
  sendAlert: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/storage.service', () => ({
  StorageService: {
    deleteByPrefixVerified: async () => ({ deleted: 0, failedKeys: [], remaining: 0 }),
    privateBucket: () => 'private',
  },
}));
vi.mock('../../apps/api/src/lib/identity-client', () => ({
  getAccountState: async () => null,
  deleteStoreClients: async (id: string) => void h.clientsDeleted.push(id),
  isIdentityManagedUser: async () => false,
}));
// R-TRIAL-ONCE-1: the durable used-trial marker (system_settings in prod) as an in-memory set keyed by owner email
vi.mock('../../apps/api/src/services/billing/trial-eligibility', () => ({
  ownerEmailOf: async (id: string) =>
    h.emailUnreadable
      ? { unknown: true }
      : { email: id.startsWith('race-') ? 'shared@x.co' : `${id}@x.co`, unknown: false },
  // a tick between the read and the claim, so two concurrent creates both pass the read (the race this PR closes)
  ownerHasUsedTrial: async (email: string) => {
    const used = h.trialUsed.has(email);
    await new Promise(r => setTimeout(r, 5));
    return used;
  },
  // ONE synchronous insert-or-skip, like the unique `system_settings.key` insert: only the creator is `owned` / `grant`
  claimOwnerTrial: async (email: string) => {
    const first = !h.trialUsed.has(email);
    h.trialUsed.add(email);
    return { grant: first, owned: first };
  },
  releaseOwnerTrial: async (email: string) => void h.trialUsed.delete(email),
}));
vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: { delete: vi.fn(), get: vi.fn(), set: vi.fn(), acquireLock: vi.fn() },
}));

import { setCfBindings } from '../../apps/api/src/cf/bindings';
import { StoreService } from '../../apps/api/src/services/store.service';

let sqlite: DatabaseSync;
const fakeD1 = () => ({
  batch: async (stmts: Array<{ run(): Promise<unknown> }>) => {
    sqlite.exec('BEGIN');
    try {
      const out: unknown[] = [];
      for (const st of stmts) out.push(await st.run());
      sqlite.exec('COMMIT');
      return out;
    } catch (e) {
      sqlite.exec('ROLLBACK');
      throw e;
    }
  },
  prepare: (sql: string) => ({
    bind: (...v: unknown[]) => {
      const run = async () => {
        await Promise.resolve();
        if (/^\s*select/i.test(sql)) return { results: sqlite.prepare(sql).all(...(v as never[])) };
        return { meta: { changes: Number(sqlite.prepare(sql).run(...(v as never[])).changes) } };
      };
      return {
        run,
        first: async () => ((await run()) as { results: unknown[] }).results[0] ?? null,
        all: run,
      };
    },
  }),
});

beforeEach(() => {
  h.trialUsed.clear();
  h.emailUnreadable = false;
  sqlite = new DatabaseSync(':memory:');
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
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const p of DEFAULT_PLAN_SEEDS)
    sqlite
      .prepare(
        'INSERT INTO plans (id, code, name_en, name_ar, feature_tier, limits) VALUES (?,?,?,?,?,?)'
      )
      .run(`plan-${p.code}`, p.code, p.nameEn, p.nameAr, p.featureTier, JSON.stringify(p.limits));
  h.d1 = createD1Client(META as never, fakeD1() as never);
  h.doDb = openSqlite();
  h.closed.length = 0;
  h.anonymised.length = 0;
  h.paymentsScrubbed.length = 0;
  h.clientsDeleted.length = 0;
  h.moneyRefused = false;
  h.archiveFails = false;
  h.reopened.length = 0;
  h.archived.length = 0;
  h.pgProbes = 0;
  setCfBindings({ PLATFORM_DB: fakeD1(), STORE_DO: {} } as never);
  process.env.STORE_CREATE_ON_DO = '1';
});

describe('StoreService.create on D1 + DO', () => {
  it('a merchant first store: inactive, Professional, on the Growth trial, in D1 + the DO, no Postgres', async () => {
    const store = (await StoreService.create('owner-1', { name: 'Nour Shop' } as never)) as Record<
      string,
      any
    >;
    expect(store).toMatchObject({ name: 'Nour Shop', status: 'inactive', plan: 'professional' });
    expect(store.owner).toEqual({ id: 'owner-1' });
    expect(store.settings.emailMeNewOrders).toBe(true);
    const row = sqlite.prepare('SELECT slug, storage_backend FROM stores WHERE id=?').get(store.id);
    expect(row).toEqual({ slug: 'nour-shop', storage_backend: 'do' });
    expect(
      sqlite.prepare('SELECT status FROM store_subscriptions WHERE store_id=?').get(store.id)
    ).toEqual({ status: 'trialing' });
    // the name-derived slug is de-duplicated against D1 for the next store of the same name
    const again = (await StoreService.create('owner-2', { name: 'Nour Shop' } as never)) as Record<
      string,
      any
    >;
    expect(sqlite.prepare('SELECT slug FROM stores WHERE id=?').get(again.id)).toEqual({
      slug: 'nour-shop-1',
    });
  });
});

describe('R-TRIAL-ONCE-1: one signup trial per owner on the DO create path', () => {
  const sub = (id: string) =>
    sqlite
      .prepare('SELECT plan_code, status FROM store_subscriptions WHERE store_id=?')
      .get(id) as { plan_code: string; status: string };

  it('the first store marks the owner trial as used (the DO branch returns early, the marker is still written)', async () => {
    expect(h.trialUsed.size).toBe(0);
    await StoreService.create('owner-1', { name: 'First Shop' } as never);
    expect([...h.trialUsed]).toEqual(['owner-1@x.co']);
  });

  it('delete + recreate: no trial AND no paid tier (not trialing, not Growth/Business, not Professional/Enterprise)', async () => {
    const first = (await StoreService.create('owner-1', { name: 'Again Shop' } as never)) as Record<
      string,
      any
    >;
    await StoreService.delete(first.id);
    const second = (await StoreService.create('owner-1', {
      name: 'Again Shop 2',
    } as never)) as Record<string, any>;
    expect(second.plan).toBe('starter');
    const s = sub(second.id);
    expect(s.status).not.toBe('trialing');
    expect(['growth', 'business']).not.toContain(s.plan_code);
  });
});

describe('R-TRIAL-ONCE-1: the claim is atomic (race) and given back when the create fails', () => {
  const planOf = (id: string) =>
    (
      sqlite
        .prepare('SELECT plan_code, status FROM store_subscriptions WHERE store_id=?')
        .get(id) as {
        plan_code: string;
        status: string;
      }
    ).status;

  it('two concurrent first-store creates by the same person (two accounts, one address): exactly ONE trial', async () => {
    const [a, b] = (await Promise.all([
      StoreService.create('race-1', { name: 'Race A' } as never),
      StoreService.create('race-2', { name: 'Race B' } as never),
    ])) as Array<Record<string, any>>;
    const trials = [a, b].filter(st => planOf(st.id) === 'trialing');
    expect(trials).toHaveLength(1);
    expect([a.plan, b.plan].sort()).toEqual(['professional', 'starter']);
  });

  it('a create that fails after the claim gives the marker back, so a retry still gets the trial', async () => {
    await expect(
      StoreService.create('owner-retry', { name: 'Bad Slug', slug: 'a' } as never)
    ).rejects.toBeTruthy();
    expect(h.trialUsed.size).toBe(0);
    const ok = (await StoreService.create('owner-retry', { name: 'Good Shop' } as never)) as Record<
      string,
      any
    >;
    expect(planOf(ok.id)).toBe('trialing');
  });
});

describe('R-TRIAL-ONCE-1: an unreadable owner email fails CLOSED for the trial', () => {
  it('the store is still created, with no trial and no paid tier', async () => {
    h.emailUnreadable = true;
    const store = (await StoreService.create('owner-1', { name: 'Blind Shop' } as never)) as Record<
      string,
      any
    >;
    expect(store.plan).toBe('starter');
    const s = sqlite
      .prepare('SELECT plan_code, status FROM store_subscriptions WHERE store_id=?')
      .get(store.id) as { plan_code: string; status: string };
    expect(s.status).not.toBe('trialing');
    expect(['growth', 'business']).not.toContain(s.plan_code);
    expect(h.trialUsed.size).toBe(0);
  });
});

describe('StoreService.delete of a store with no Postgres row (NZ-D14)', () => {
  it('closes the DO, skips every Postgres delete, marks the D1 row deleted, removes integrator clients', async () => {
    const store = (await StoreService.create('owner-1', { name: 'Gone Shop' } as never)) as Record<
      string,
      any
    >;
    const out = await StoreService.delete(store.id);
    expect(out).toEqual({ id: store.id, name: 'Gone Shop', slug: 'gone-shop' });
    expect(h.archived).toEqual([store.id]);
    expect(h.closed).toEqual([store.id]);
    expect(h.clientsDeleted).toEqual([store.id]);
    // PDPL: the closed DO is anonymised, the platform payer fields scrubbed (FOLD-ERASURE-2)
    expect(h.anonymised).toEqual([`merchant:${store.id}`]);
    expect(h.paymentsScrubbed).toEqual([store.id]);
    expect(h.pgProbes).toBe(1); // only the existence probe
    expect(
      sqlite.prepare('SELECT status, deleted_at FROM stores WHERE id=?').get(store.id)
    ).toMatchObject({ status: 'inactive' });
    expect(
      (sqlite.prepare('SELECT deleted_at FROM stores WHERE id=?').get(store.id) as any).deleted_at
    ).not.toBeNull();
  });
  it('a failed fiscal archive REFUSES the delete (503): the DO is reopened, nothing is deleted, anonymised or removed', async () => {
    const store = (await StoreService.create('owner-1', { name: 'Kept Shop' } as never)) as Record<
      string,
      any
    >;
    h.archiveFails = true;
    await expect(StoreService.delete(store.id)).rejects.toMatchObject({
      statusCode: 503,
      code: 'FISCAL_ARCHIVE_FAILED',
    });
    expect(h.closed).toEqual([store.id]); // it was closed first (no late sale can be missed) ...
    expect(h.reopened).toEqual([store.id]); // ... and put back
    expect(h.archived).toEqual([]);
    expect(h.clientsDeleted).toEqual([]);
    expect(h.anonymised).toEqual([]);
    expect(h.paymentsScrubbed).toEqual([]);
    expect(
      (sqlite.prepare('SELECT deleted_at FROM stores WHERE id=?').get(store.id) as any).deleted_at
    ).toBeNull();
  });
  it('money in flight still refuses the delete (409) and touches nothing', async () => {
    const store = (await StoreService.create('owner-1', { name: 'Busy Shop' } as never)) as Record<
      string,
      any
    >;
    h.moneyRefused = true;
    await expect(StoreService.delete(store.id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'STORE_HAS_MONEY_IN_FLIGHT',
    });
    expect(
      (sqlite.prepare('SELECT deleted_at FROM stores WHERE id=?').get(store.id) as any).deleted_at
    ).toBeNull();
  });
});
