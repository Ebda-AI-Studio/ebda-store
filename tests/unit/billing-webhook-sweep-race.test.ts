/**
 * BILLING-SWEEPS-1221, the pre-live gate (plan docs/plans/2026-12-21-billing-cycle-caller.md, test 13): a late gateway webhook that
 * arrives WHILE a sweep is working on the same charge must give exactly one settlement / exactly one reversal. Test only: this file
 * changes no money code. If one of these goes red it has found a real double settlement or double booking, and the fix needs a review.
 *
 * Real billing code on the platform D1 schema (node:sqlite as D1, the rig of out-of-band-refund-revokes.test.ts). The two sides are started
 * together and the webhook is released after 0..6 awaits, in both orders, so every interleaving point of the D1 calls is exercised.
 *  - settlement: a pending renewal whose answer was lost; `sweepStuckCharges` asks the gateway (succeeded) while the signed
 *    `charge.succeeded` webhook for the same charge is applied. One ledger row, succeeded, the period moved ONE interval, one
 *    `payment_recorded` effect (a renewal's success effect).
 *  - reversal: a refund the gateway made outside Ebda; `reconcileGatewayReversals` finds it on the gateway record while the
 *    `refund.succeeded` webhook for the same gateway id arrives. One refund row, the charge refunded once, the plan revoked once.
 */
import { PLATFORM_MIGRATION_SQL } from '../helpers/platform-migrations';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../apps/api/src/services/alerts.service', () => ({
  sendAlert: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/billing/billing-notify', () => ({
  runBillingEffects: vi.fn(async () => undefined),
}));
const storeUpdateMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('../../apps/api/src/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeUpdate: storeUpdateMock,
}));
vi.mock('@ebda/database', async importOriginal => {
  const real = await importOriginal<typeof import('@ebda/database')>();
  return {
    ...real,
    withStore: (_id: string, fn: (tx: unknown) => unknown) => fn(real.prisma),
    currentStoreId: () => '11111111-1111-4111-8111-111111111111',
  };
});

import { clearCfBindings, setCfBindings } from '../../apps/api/src/cf/bindings';
import { cutoverKey, resetCutoverCache } from '../../apps/api/src/services/platform/cutover';
import { runBillingEffects } from '../../apps/api/src/services/billing/billing-notify';
import { registerPlatformRouter } from '../../apps/api/src/services/platform/router';
import { StubBillingProvider } from '../../apps/api/src/services/billing/stub.provider';
import { addInterval } from '../../apps/api/src/services/billing/period';
import { encryption } from '../../apps/api/src/services/encryption.service';
import {
  applyWebhookEvent,
  reconcileGatewayReversals,
  sweepStuckCharges,
} from '../../apps/api/src/services/billing/subscription-billing.service';

const STORE = '11111111-1111-4111-8111-111111111111';
const CHARGE = '33333333-3333-4333-8333-333333333333';
const DAY = 86_400_000;
const HOUR = 3_600_000;
/** The period the stuck renewal pays for ended three hours before the sweep. */
const NOW = new Date('2026-12-21T04:00:00Z');
const DUE = new Date(NOW.getTime() - 3 * HOUR);

function rig() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(PLATFORM_MIGRATION_SQL);
  const stmt = (sql: string, v: unknown[]) => {
    if (/^\s*(select|with)/i.test(sql) || /returning/i.test(sql))
      return { results: db.prepare(sql).all(...(v as never[])) as never[], meta: { changes: 0 } };
    return {
      results: [],
      meta: { changes: Number(db.prepare(sql).run(...(v as never[])).changes) },
    };
  };
  const prep = (sql: string) => ({
    bind: (...v: unknown[]) => ({
      all: async () => (await Promise.resolve(), stmt(sql, v)),
      run: async () => (await Promise.resolve(), stmt(sql, v)),
      first: async () => (await Promise.resolve(), (stmt(sql, v).results[0] ?? null) as never),
      __run: () => stmt(sql, v),
    }),
  });
  const d1 = {
    prepare: prep,
    batch: async (list: Array<{ __run: () => { meta: { changes: number } } }>) => {
      db.exec('BEGIN');
      try {
        const out = list.map(s => s.__run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
  db.prepare(`INSERT INTO stores (id, name, slug, owner_id) VALUES (?, 's', 's', 'o')`).run(STORE);
  for (const [code, tier] of [
    ['free', 'free'],
    ['growth', 'professional'],
  ] as const)
    db.prepare(
      `INSERT INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor) VALUES (?, ?, ?, ?, ?, '{}', 1000)`
    ).run(`p-${code}`, code, code, code, tier);
  db.prepare(`INSERT INTO system_settings (id, key, value) VALUES ('c', ?, '{}')`).run(
    cutoverKey('billing')
  );
  setCfBindings({ PLATFORM_DB: d1 } as never);
  return db;
}

/** A card store whose renewal for the period that ended at DUE was sent, and whose answer was lost: the ledger row is still pending. */
function stuckRenewal(db: DatabaseSync) {
  db.prepare(
    `INSERT INTO store_subscriptions (id, store_id, plan_code, status, billing_interval, provider, provider_payment_method_ref, current_period_start, current_period_end)
     VALUES ('s1', ?, 'growth', 'active', 'monthly', 'stub', ?, ?, ?)`
  ).run(STORE, encryption.encrypt('tok_good'), DUE.getTime() - 30 * DAY, DUE.getTime());
  db.prepare(
    `INSERT INTO billing_events (id, store_id, subscription_id, type, plan_code, billing_interval, for_period_end, amount_minor, provider, idempotency_key, status, created_at)
     VALUES (?, ?, 's1', 'renewal', 'growth', 'monthly', ?, 1000, 'stub', ?, 'pending', ?)`
  ).run(CHARGE, STORE, DUE.getTime(), `sub:s1:${DUE.toISOString()}`, NOW.getTime() - 2 * HOUR);
}

/** A card store whose current period was paid by a succeeded charge. */
function paidCharge(db: DatabaseSync) {
  db.prepare(
    `INSERT INTO store_subscriptions (id, store_id, plan_code, status, billing_interval, provider, provider_payment_method_ref, current_period_end)
     VALUES ('s1', ?, 'growth', 'active', 'monthly', 'stub', 'tok', ?)`
  ).run(STORE, NOW.getTime() + 25 * DAY);
  db.prepare(
    `INSERT INTO billing_events (id, store_id, type, plan_code, billing_interval, amount_minor, provider, provider_ref, idempotency_key, status, created_at)
     VALUES (?, ?, 'renewal', 'growth', 'monthly', 1000, 'stub', 'txn-pay', 'k-paid', 'succeeded', ?)`
  ).run(CHARGE, STORE, NOW.getTime() - 5 * DAY);
}

const effects = (kind: string) =>
  vi
    .mocked(runBillingEffects)
    .mock.calls.flatMap(c => c[0] as Array<{ kind: string }>)
    .filter(e => e.kind === kind);

const ticks = async (n: number) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
/** Start `first`, release `second` after `delay` awaits, wait for both. */
async function race(first: () => Promise<unknown>, second: () => Promise<unknown>, delay: number) {
  let firstDone = false;
  const a = first().then(r => ((firstDone = true), r));
  await ticks(delay);
  // proof that the two really overlap: the first side is still running when the second starts, at EVERY delay (6 included)
  expect(
    firstDone,
    `the first side had already finished before the second started (delay ${delay})`
  ).toBe(false);
  const b = second();
  return Promise.all([a, b]);
}

beforeEach(() => {
  resetCutoverCache();
  clearCfBindings();
  registerPlatformRouter();
  storeUpdateMock.mockReset().mockResolvedValue({});
  vi.mocked(runBillingEffects).mockClear();
});

const DELAYS = [0, 1, 2, 3, 4, 6];

describe('a late charge.succeeded webhook racing the stuck-charge sweep settles once', () => {
  for (const order of ['sweep first', 'webhook first'] as const)
    for (const delay of DELAYS)
      it(`${order}, released after ${delay} awaits: one succeeded row, the period moved one interval, one paid notice`, async () => {
        const db = rig();
        stuckRenewal(db);
        const stub = new StubBillingProvider();
        // the gateway really took the money; the answer to the renewal request was lost
        stub.getChargeStatus = async () => ({
          status: 'succeeded',
          chargeId: 'ch-race',
          amountMinor: 1000,
          currency: 'EGP',
        });
        const { rawBody, headers } = StubBillingProvider.signedWebhook({
          id: 'evt_race_1',
          type: 'charge.succeeded',
          merchantOrderId: CHARGE,
          chargeId: 'ch-race',
          amountMinor: 1000,
          currency: 'EGP',
        });
        const hook = () => applyWebhookEvent('stub', stub.verifyWebhook(rawBody, headers), NOW);
        const sweep = () => sweepStuckCharges(NOW, stub);

        if (order === 'sweep first') await race(sweep, hook, delay);
        else await race(hook, sweep, delay);

        const rows = db.prepare(`SELECT status FROM billing_events WHERE type = 'renewal'`).all();
        expect(rows).toEqual([{ status: 'succeeded' }]);
        const end = (
          db
            .prepare(`SELECT current_period_end AS e FROM store_subscriptions WHERE id = 's1'`)
            .get() as {
            e: number;
          }
        ).e;
        expect(new Date(end).toISOString()).toBe(addInterval(DUE, 'monthly').toISOString()); // one interval, not two
        expect(effects('payment_recorded')).toHaveLength(1);
        // and a third, later delivery of the same webhook changes nothing
        await hook();
        expect(
          (
            db
              .prepare(`SELECT current_period_end AS e FROM store_subscriptions WHERE id = 's1'`)
              .get() as { e: number }
          ).e
        ).toBe(end);
        expect(effects('payment_recorded')).toHaveLength(1);
      });
});

// claimCycleRun can answer 'resume' for a run that died, so two sweeps of the same charge really can overlap (live condition of the reviewer).
describe('two sweepStuckCharges at once on the same pending charge settle once', () => {
  for (const delay of DELAYS)
    it(`the second starts after ${delay} awaits: one succeeded row, the period moved once, payment_recorded once`, async () => {
      const db = rig();
      stuckRenewal(db);
      const stub = new StubBillingProvider();
      stub.getChargeStatus = async () => ({
        status: 'succeeded',
        chargeId: 'ch-race',
        amountMinor: 1000,
        currency: 'EGP',
      });
      await race(
        () => sweepStuckCharges(NOW, stub),
        () => sweepStuckCharges(NOW, stub),
        delay
      );
      expect(db.prepare(`SELECT status FROM billing_events WHERE type = 'renewal'`).all()).toEqual([
        { status: 'succeeded' },
      ]);
      const end = (
        db
          .prepare(`SELECT current_period_end AS e FROM store_subscriptions WHERE id = 's1'`)
          .get() as {
          e: number;
        }
      ).e;
      expect(new Date(end).toISOString()).toBe(addInterval(DUE, 'monthly').toISOString()); // one interval, not two
      expect(effects('payment_recorded')).toHaveLength(1);
    });
});

describe('a late refund.succeeded webhook racing the gateway reversal reconcile books once', () => {
  const refundEvent = () =>
    ({
      kind: 'refund.succeeded',
      eventId: 'txn-rf-1:SUCCESS',
      merchantOrderId: CHARGE,
      providerRef: 'txn-rf-1',
      amountMinor: 1000,
      currency: 'EGP',
      failureReason: undefined,
      raw: {},
      customerRef: undefined,
      card: undefined,
      occurredAt: NOW,
    }) as never;

  for (const order of ['reconcile first', 'webhook first'] as const)
    for (const delay of DELAYS)
      it(`${order}, released after ${delay} awaits: one refund row, the charge refunded once, the plan revoked once`, async () => {
        const db = rig();
        paidCharge(db);
        const stub = new StubBillingProvider();
        stub.outOfBandReversals.set('txn-pay', {
          reversals: [{ ref: 'txn-rf-1', operation: 'refund', amountMinor: 1000 }],
          unknownOperations: [],
        });
        const hook = () => applyWebhookEvent('stub', refundEvent(), NOW);
        const reconcile = () => reconcileGatewayReversals(NOW, stub);

        if (order === 'reconcile first') await race(reconcile, hook, delay);
        else await race(hook, reconcile, delay);

        const refunds = db
          .prepare(
            `SELECT amount_minor AS a, provider_ref AS r, related_event_id AS c FROM billing_events WHERE type = 'refund'`
          )
          .all();
        expect(refunds).toEqual([{ a: 1000, r: 'txn-rf-1', c: CHARGE }]);
        expect(
          (
            db.prepare(`SELECT status FROM billing_events WHERE id = ?`).get(CHARGE) as {
              status: string;
            }
          ).status
        ).toBe('refunded');
        expect(
          db.prepare(`SELECT plan_code AS p, status AS s FROM store_subscriptions`).get()
        ).toEqual({
          p: 'free',
          s: 'canceled',
        });
        expect(effects('downgraded')).toHaveLength(1);
      });
});
