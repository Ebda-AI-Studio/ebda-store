/**
 * BILLING-SWEEPS-1221 (register row 3504), plan docs/plans/2026-12-21-billing-cycle-caller.md section 7. SERVICE level on the real
 * platform D1 schema (node:sqlite wrapped as D1, the rig of billing-grace-suspension-d1.test.ts): the real `runBillingSweeps`,
 * `claimCycleRun`, `runBillingCycle` and the real stuck-charge / tier / count code. Only the things that talk to the outside are replaced
 * by spies: mail + bell, the alert sender, the cache drop, the gateway, and the three passes whose own behaviour is covered elsewhere
 * (free-month grants, grace-notice resend, add-on renewal).
 *
 * Test numbers are the plan's section 7 numbers. Tests 5 (dunning on a failed charge), 6 (M13 clamp), 7 (dunning end), 9 (comped / child /
 * granted) are the money behaviour of `renewSubscription` and the reversal reconcile, pinned by the existing suites named next to each.
 * Test 13 (a late webhook racing the stuck-charge / reversal sweep) is tests/unit/billing-webhook-sweep-race.test.ts (the pre-live gate PR).
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_MIGRATION_SQL } from '../helpers/platform-migrations';

const h = vi.hoisted(() => ({
  suspend: null as null | ((id: string) => Promise<boolean>),
  order: [] as string[],
  grantsThrows: false,
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({
  sendAlert: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/billing/billing-notify', () => ({
  runBillingEffects: vi.fn(async () => undefined),
  deliverBillingEffect: vi.fn(async () => true),
}));
const bustMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../apps/api/src/services/store.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  bustStoreCachesById: bustMock,
}));
vi.mock('../../apps/api/src/services/billing/grants.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  sweepFreeMonthGrants: vi.fn(async () => {
    h.order.push('freeMonthGrants');
    if (h.grantsThrows) throw new Error('injected: grants pass failed');
    return { applied: 0, created: 0 };
  }),
}));
vi.mock('../../apps/api/src/services/billing/reminders.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  resendUnsentGraceNotices: vi.fn(async () => {
    h.order.push('graceNoticeResend');
    return 0;
  }),
}));
// addon-renewal and the billing service import each other, so the real module is loaded lazily (inside the function), not while the mock is built
vi.mock('../../apps/api/src/services/billing/addon-renewal', () => ({
  countAddonTermsInRenewalWindow: async (now: Date) =>
    (
      await vi.importActual<typeof import('../../apps/api/src/services/billing/addon-renewal')>(
        '../../apps/api/src/services/billing/addon-renewal'
      )
    ).countAddonTermsInRenewalWindow(now),
  renewDueAddons: vi.fn(async () => {
    h.order.push('addonRenewal');
    return 0;
  }),
}));
vi.mock('../../apps/api/src/lib/definer', () => ({
  getEntityStoreId: async () => '11111111-1111-4111-8111-111111111111',
  getBillingRefundStoreId: async () => null,
}));
vi.mock('../../apps/api/src/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  auditLog: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/billing/account.service', () => ({
  isBillableStoreId: async () => true,
  assertPayableStore: vi.fn(),
  suspendForBilling: (id: string) => h.suspend!(id),
  restoreFromBilling: vi.fn(async () => true),
  paymentNotDueYet: vi.fn(async () => false),
  undoUnpaidPause: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeUpdate: vi.fn(async () => undefined),
}));
vi.mock('@ebda/database', async importOriginal => {
  const real = await importOriginal<typeof import('@ebda/database')>();
  return {
    ...real,
    withStore: (_id: string, fn: (tx: unknown) => Promise<unknown>) => fn(real.prisma),
  };
});

import { setModelRouter } from '@ebda/database';
import { clearCfBindings, setCfBindings } from '../../apps/api/src/cf/bindings';
import { cutoverKey, resetCutoverCache } from '../../apps/api/src/services/platform/cutover';
import { registerPlatformRouter } from '../../apps/api/src/services/platform/router';
import { sendAlert } from '../../apps/api/src/services/alerts.service';
import { redis } from '../../apps/api/src/services/redis.service';
import {
  runBillingEffects,
  deliverBillingEffect,
} from '../../apps/api/src/services/billing/billing-notify';
import { sweepFreeMonthGrants } from '../../apps/api/src/services/billing/grants.service';
import { resendUnsentGraceNotices } from '../../apps/api/src/services/billing/reminders.service';
import { renewDueAddons } from '../../apps/api/src/services/billing/addon-renewal';
import {
  SWEEP_PASSES,
  runBillingCycle,
  runBillingSweeps,
} from '../../apps/api/src/services/billing/subscription-billing.service';
import {
  cairoDay,
  claimCycleRun,
  resolveSweepsMode,
} from '../../apps/api/src/services/billing/billing-cycle-runs';
import { ADDON_PLAN_PREFIX } from '../../apps/api/src/services/billing/addon-catalog';
import type { BillingProvider } from '../../apps/api/src/services/billing/types';

const STORE = '11111111-1111-4111-8111-111111111111';
const STORE_B = '22222222-2222-4222-8222-222222222222';
const SUB = 'sub-1';
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** 06:00 Cairo on 2026-12-21. */
const NOW = new Date('2026-12-21T04:00:00Z');

function rig() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(PLATFORM_MIGRATION_SQL);
  for (const family of ['billing', 'payments'] as const)
    db.prepare(`INSERT INTO system_settings (id, key, value) VALUES (?, ?, '{}')`).run(
      `c-${family}`,
      cutoverKey(family)
    );
  for (const [id, code, tier] of [
    ['plan-growth', 'growth', 'professional'],
    ['plan-free', 'free', 'free'],
  ])
    db.prepare(
      `INSERT INTO plans (id, code, name_en, name_ar, feature_tier, limits) VALUES (?, ?, 'p', 'p', ?, '{}')`
    ).run(id, code, tier);
  // store A's tier matches its growth subscription (feature_tier professional), so the plan-tier pass has nothing to repair and alert
  for (const [sid, slug, plan] of [
    [STORE, 'a', 'professional'],
    [STORE_B, 'b', 'starter'],
  ])
    db.prepare(
      `INSERT INTO stores (id, name, slug, owner_id, status, plan) VALUES (?, 's', ?, 'o', 'active', ?)`
    ).run(sid, slug, plan);
  db.prepare(
    `INSERT INTO store_subscriptions (id, store_id, plan_code, status, billing_method, current_period_end) VALUES (?, ?, 'growth', 'active', 'instapay', ?)`
  ).run(SUB, STORE, new Date('2026-12-01T00:00:00Z').getTime());
  const exec = (sql: string, v: unknown[]) =>
    /^\s*(select|with)/i.test(sql) || /returning/i.test(sql)
      ? { results: db.prepare(sql).all(...(v as never[])) as never[], meta: { changes: 0 } }
      : {
          results: [],
          meta: { changes: Number(db.prepare(sql).run(...(v as never[])).changes) },
        };
  const bound = (sql: string, v: unknown[]) => ({
    all: async () => (await Promise.resolve(), exec(sql, v)),
    run: async () => (await Promise.resolve(), exec(sql, v)),
    first: async () => (await Promise.resolve(), (exec(sql, v).results[0] ?? null) as never),
  });
  const d1 = {
    prepare: (sql: string) => ({ ...bound(sql, []), bind: (...v: unknown[]) => bound(sql, v) }),
  };
  h.suspend = async id =>
    Number(
      db.prepare(`UPDATE stores SET status='suspended' WHERE id=? AND status='active'`).run(id)
        .changes
    ) === 1;
  setCfBindings({ PLATFORM_DB: d1 } as never);
  return db;
}

/** A card provider whose every call is recorded. `getChargeStatus` is optional: a provider that cannot be asked. */
function spyProvider(opts: { lookup?: 'none' | 'succeeded' } = {}) {
  const calls: string[] = [];
  const provider = {
    name: 'stub',
    charge: vi.fn(async () => {
      calls.push('charge');
      throw new Error('the sweeps must never charge');
    }),
    refund: vi.fn(async () => {
      calls.push('refund');
      throw new Error('the sweeps must never refund');
    }),
    ...(opts.lookup === 'succeeded'
      ? {
          getChargeStatus: vi.fn(async () => {
            calls.push('getChargeStatus');
            return {
              status: 'succeeded' as const,
              chargeId: 'ch-1',
              amountMinor: 49900,
              currency: 'EGP',
            };
          }),
        }
      : {}),
    listReversals: vi.fn(async () => {
      calls.push('listReversals');
      return { reversals: [] };
    }),
  };
  return { provider: provider as unknown as BillingProvider, calls };
}

const stuckRow = (
  db: DatabaseSync,
  id: string,
  storeId: string,
  provider = 'stub',
  ageMs = 3 * HOUR
) =>
  db
    .prepare(
      `INSERT INTO billing_events (id, store_id, subscription_id, type, plan_code, amount_minor, provider, idempotency_key, status, created_at)
       VALUES (?, ?, ?, 'renewal', 'growth', 49900, ?, ?, 'pending', ?)`
    )
    .run(id, storeId, storeId === STORE ? SUB : null, provider, `key-${id}`, NOW.getTime() - ageMs);

const runs = (db: DatabaseSync) =>
  db
    .prepare(`SELECT day, mode, finished_at AS fin FROM billing_cycle_runs ORDER BY mode`)
    .all() as {
    day: string;
    mode: string;
    fin: number | null;
  }[];

/** Every row of every table except the sweeps' own run table. */
function snapshot(db: DatabaseSync): string {
  const tables = (
    db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'billing_cycle_runs' ORDER BY name`
      )
      .all() as { name: string }[]
  ).map(t => t.name);
  return JSON.stringify(
    tables.map(t => [t, db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()])
  );
}

beforeEach(() => {
  h.order.length = 0;
  h.grantsThrows = false;
  vi.clearAllMocks();
  resetCutoverCache();
  clearCfBindings();
  setModelRouter(null as never);
  registerPlatformRouter();
});

describe('(1) the daily job calls the sweeps (row 3504: runBillingCycle had no caller)', () => {
  const job = fs.readFileSync(
    new URL('../../apps/api/src/lib/inngest/functions/billing-renewal.ts', import.meta.url),
    'utf8'
  );
  it('billing-renewal-daily runs the billing-sweeps step before it reads the due list', () => {
    const sweeps = job.indexOf("step.run('billing-sweeps'");
    const due = job.indexOf("step.run('find-due'");
    expect(sweeps).toBeGreaterThan(job.indexOf("step.run('resolve-now'"));
    expect(sweeps).toBeGreaterThan(-1);
    expect(sweeps).toBeLessThan(due);
    expect(job).toContain('runBillingSweeps(');
  });
  it('the mode comes from BILLING_SWEEPS_MODE and anything but the exact value live is not live', () => {
    expect(job).toContain('process.env.BILLING_SWEEPS_MODE');
    expect(resolveSweepsMode(undefined)).toBe('shadow');
    expect(resolveSweepsMode('')).toBe('shadow');
    expect(resolveSweepsMode('LIVE ')).toBe('live'); // trimmed and case-folded; nothing else maps to live
    expect(resolveSweepsMode('true')).toBe('shadow');
    expect(resolveSweepsMode('1')).toBe('shadow');
    expect(resolveSweepsMode('off')).toBe('off');
  });
});

describe('(2) the pass order, once', () => {
  it('stuck charges first, then grants, tiers, reversals, grace resend, add-ons', async () => {
    expect([...SWEEP_PASSES]).toEqual([
      'stuckCharges',
      'freeMonthGrants',
      'planTiers',
      'gatewayReversals',
      'graceNoticeResend',
      'addonRenewal',
    ]);
    rig();
    await runBillingSweeps(NOW, undefined, 'live', { record: false });
    // the three passes that are spies run in the declared order relative to each other
    expect(h.order).toEqual(['freeMonthGrants', 'graceNoticeResend', 'addonRenewal']);
  });
  it('runBillingCycle uses the same function, not its own copy of the passes', () => {
    const src = fs.readFileSync(
      new URL(
        '../../apps/api/src/services/billing/subscription-billing.service.ts',
        import.meta.url
      ),
      'utf8'
    );
    const cycle = src.slice(src.indexOf('export async function runBillingCycle'));
    expect(cycle.slice(0, 4000)).toContain('runBillingSweeps(now, provider');
    expect(cycle.slice(0, 4000)).not.toContain('sweepFreeMonthGrants(');
  });
});

describe('(3) a second run the same day does nothing; (12) the record is keyed by day and mode', () => {
  it('live, twice: the second is skipped_done and each pass ran once', async () => {
    const db = rig();
    const a = await runBillingSweeps(NOW, undefined, 'live');
    const b = await runBillingSweeps(new Date(NOW.getTime() + HOUR), undefined, 'live');
    expect(a.status).toBe('ran');
    expect(b.status).toBe('skipped_done');
    expect(vi.mocked(sweepFreeMonthGrants)).toHaveBeenCalledTimes(1);
    expect(runs(db)).toEqual([{ day: '2026-12-21', mode: 'live', fin: expect.any(Number) }]);
  });
  it('shadow then live on the same day write two rows; a duplicate claim cannot start a second run', async () => {
    const db = rig();
    await runBillingSweeps(NOW, undefined, 'shadow');
    await runBillingSweeps(NOW, undefined, 'live');
    expect(runs(db).map(r => `${r.day}/${r.mode}`)).toEqual([
      '2026-12-21/live',
      '2026-12-21/shadow',
    ]);
    expect(await claimCycleRun('2026-12-21', 'live', NOW)).toBe('done');
    expect(await claimCycleRun('2026-12-22', 'live', NOW)).toBe('claimed');
    expect(cairoDay(new Date('2026-12-21T22:30:00Z'))).toBe('2026-12-22'); // 00:30 Cairo is already the next day
  });
  it('the run table holds no store id and no amount', () => {
    const db = rig();
    const cols = (
      db.prepare(`PRAGMA table_info(billing_cycle_runs)`).all() as { name: string }[]
    ).map(c => c.name);
    expect(cols).toEqual(['day', 'mode', 'started_at', 'finished_at', 'summary_json']);
  });
});

describe('(4) a run that died is resumed, and a charge nobody can look up is never retried blind', () => {
  it('an unfinished row for today lets the same mode run again and finish; the stuck row stays pending, no charge is sent', async () => {
    const db = rig();
    stuckRow(db, 'ev-1', STORE);
    db.prepare(
      `INSERT INTO billing_cycle_runs (day, mode, started_at) VALUES ('2026-12-21', 'live', ?)`
    ).run(NOW.getTime() - HOUR);
    expect(await claimCycleRun('2026-12-21', 'live', NOW)).toBe('resume');
    const { provider, calls } = spyProvider(); // no getChargeStatus: it cannot be asked
    const out = await runBillingSweeps(NOW, provider, 'live');
    expect(out.status).toBe('ran');
    expect(runs(db)[0].fin).not.toBeNull();
    expect(db.prepare(`SELECT status FROM billing_events WHERE id = 'ev-1'`).get()).toEqual({
      status: 'pending',
    });
    expect(calls).not.toContain('charge');
  });
});

describe('(5) one failing pass is counted and alerted once and never stops the rest (M13)', () => {
  it('grants throw: the later passes still run, errors = 1, exactly one P1 for the run', async () => {
    rig();
    h.grantsThrows = true;
    const out = await runBillingSweeps(NOW, undefined, 'live');
    expect(out.passes.freeMonthGrants.errors).toBe(1);
    expect(h.order).toEqual(['freeMonthGrants', 'graceNoticeResend', 'addonRenewal']);
    const levels = vi.mocked(sendAlert).mock.calls.map(c => (c[0] as { level: string }).level);
    expect(levels.filter(l => l === 'p1')).toHaveLength(1);
  });
  it('the run waits until its alert is sent (the instance may stop when the step returns)', async () => {
    rig();
    let sent = false;
    vi.mocked(sendAlert).mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
      sent = true;
      return 'sent';
    });
    await runBillingSweeps(NOW, undefined, 'shadow');
    expect(sent).toBe(true);
  });
  it('a run record that cannot be written raises one P1, runs no pass and still reports the failure', async () => {
    const db = rig();
    db.exec('DROP TABLE billing_cycle_runs');
    await expect(runBillingSweeps(NOW, undefined, 'live')).rejects.toThrow();
    expect(h.order).toEqual([]);
    expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendAlert).mock.calls[0][0]).toMatchObject({ level: 'p1' });
  });
});

describe('(8) an InstaPay store never reaches the gateway', () => {
  it('an overdue InstaPay subscription goes past_due and the provider is not called, in the cycle and in both sweep modes', async () => {
    const db = rig();
    const { provider, calls } = spyProvider({ lookup: 'succeeded' });
    await runBillingCycle(new Date('2026-12-02T00:00:00Z'), provider, { subscriptionIds: [SUB] });
    expect(db.prepare(`SELECT status FROM store_subscriptions WHERE id = ?`).get(SUB)).toEqual({
      status: 'past_due',
    });
    await runBillingSweeps(NOW, provider, 'shadow');
    expect(calls).toEqual([]);
  });
  it('an InstaPay add-on row that is pending is not a stuck gateway charge', async () => {
    const db = rig();
    stuckRow(db, 'ev-ip', STORE, 'instapay');
    const { provider, calls } = spyProvider({ lookup: 'succeeded' });
    const shadow = await runBillingSweeps(NOW, provider, 'shadow', { record: false });
    expect(shadow.passes.stuckCharges.count).toBe(0);
    await runBillingSweeps(NOW, provider, 'live', { record: false });
    expect(calls).not.toContain('getChargeStatus');
    expect(db.prepare(`SELECT status FROM billing_events WHERE id = 'ev-ip'`).get()).toEqual({
      status: 'pending',
    });
  });
});

describe('(10) two stores: the counts cover both, nothing is written to either, and the run row is store-free', () => {
  it('shadow counts a stuck charge of each store and changes neither', async () => {
    const db = rig();
    stuckRow(db, 'ev-a', STORE);
    stuckRow(db, 'ev-b', STORE_B);
    const before = snapshot(db);
    const out = await runBillingSweeps(NOW, undefined, 'shadow');
    expect(out.passes.stuckCharges.count).toBe(2);
    expect(snapshot(db)).toBe(before);
    const row = db.prepare(`SELECT summary_json AS s FROM billing_cycle_runs`).get() as {
      s: string;
    };
    expect(row.s).not.toContain(STORE);
    expect(row.s).not.toContain(STORE_B);
  });
});

describe('(11) shadow has no side effect at all', () => {
  it('snapshots every table, and watches mail, bell, notice keys, cache, gateway and alerts', async () => {
    const db = rig();
    stuckRow(db, 'ev-1', STORE);
    db.prepare(
      `INSERT INTO billing_reminders (id, store_id, subscription_id, due_at, kind, created_at) VALUES ('r-1', ?, ?, ?, 'grace_start', ?)`
    ).run(STORE, SUB, NOW.getTime(), NOW.getTime() - HOUR);
    db.prepare(
      `INSERT INTO billing_events (id, store_id, subscription_id, type, plan_code, amount_minor, provider, idempotency_key, status, for_period_end)
       VALUES ('ev-addon', ?, ?, 'upgrade', ?, 10000, 'instapay', 'key-addon', 'succeeded', ?)`
    ).run(STORE, SUB, `${ADDON_PLAN_PREFIX}feature:ai`, NOW.getTime() + DAY);
    const before = snapshot(db);
    const redisSpy = vi.spyOn(redis, 'getClient');
    const { provider, calls } = spyProvider({ lookup: 'succeeded' });

    const out = await runBillingSweeps(NOW, provider, 'shadow');

    expect(out.mode).toBe('shadow');
    expect(out.passes.stuckCharges.count).toBe(1);
    expect(out.passes.graceNoticeResend.count).toBe(1);
    expect(out.passes.addonRenewal.count).toBe(1);
    expect(out.passes.addonRenewal.errors).toBe(0); // a failed per-store scan would show here, so a low total is never silent
    expect(snapshot(db)).toBe(before); // not one row of any table changed
    expect(runs(db)).toEqual([{ day: '2026-12-21', mode: 'shadow', fin: expect.any(Number) }]);
    // none of the real passes ran
    expect(vi.mocked(sweepFreeMonthGrants)).not.toHaveBeenCalled();
    expect(vi.mocked(resendUnsentGraceNotices)).not.toHaveBeenCalled();
    expect(vi.mocked(renewDueAddons)).not.toHaveBeenCalled();
    // no mail, no bell, no notice key, no cache drop, no gateway call
    expect(vi.mocked(runBillingEffects)).not.toHaveBeenCalled();
    expect(vi.mocked(deliverBillingEffect)).not.toHaveBeenCalled();
    expect(redisSpy).not.toHaveBeenCalled();
    expect(bustMock).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    // exactly one alert: the info summary line
    expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendAlert).mock.calls[0][0]).toMatchObject({ level: 'info' });
  });
  it('off does nothing at all, not even a run row', async () => {
    const db = rig();
    const out = await runBillingSweeps(NOW, undefined, 'off');
    expect(out.status).toBe('off');
    expect(runs(db)).toEqual([]);
    expect(vi.mocked(sendAlert)).not.toHaveBeenCalled();
  });
});

describe('(14) the deferred-webhook pass is not part of the sweeps', () => {
  it('SWEEP_PASSES and runBillingSweeps never name it; runBillingCycle and the */15 cron still do', () => {
    const svc = fs.readFileSync(
      new URL(
        '../../apps/api/src/services/billing/subscription-billing.service.ts',
        import.meta.url
      ),
      'utf8'
    );
    const sweeps = svc.slice(
      svc.indexOf('export async function runBillingSweeps'),
      svc.indexOf('/** One pass of the daily cycle.')
    );
    expect(sweeps).not.toContain('processDeferredBillingWebhooks');
    expect(SWEEP_PASSES.join(',')).not.toMatch(/deferred/i);
    const cycle = svc.slice(svc.indexOf('export async function runBillingCycle'));
    expect(cycle.slice(0, 4000)).toContain('processDeferredBillingWebhooks()');
    const cron = fs.readFileSync(new URL('../../apps/api/src/cf/cron.ts', import.meta.url), 'utf8');
    expect(cron).toContain('processDeferredBillingWebhooks');
  });
});

describe('(15) the production config pins shadow', () => {
  it('apps/api/wrangler.jsonc sets BILLING_SWEEPS_MODE to shadow unless a ruling file names live', () => {
    const src = fs.readFileSync(new URL('../../apps/api/wrangler.jsonc', import.meta.url), 'utf8');
    const m = src.match(/^\s*"BILLING_SWEEPS_MODE":\s*"([a-z]+)"/m);
    expect(m).not.toBeNull();
    const ruling = fs.existsSync(
      new URL('../../docs/rulings/BILLING-SWEEPS-LIVE-1.md', import.meta.url)
    );
    if (!ruling) expect(m![1]).toBe('shadow');
    else expect(['shadow', 'live']).toContain(m![1]);
  });
  it('the variable is documented', () => {
    const env = fs.readFileSync(new URL('../../docs/ENVIRONMENT.md', import.meta.url), 'utf8');
    expect(env).toContain('BILLING_SWEEPS_MODE');
  });
});
