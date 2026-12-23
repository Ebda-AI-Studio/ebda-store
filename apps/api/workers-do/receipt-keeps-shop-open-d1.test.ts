/**
 * RECEIPT-KEEPS-SHOP-OPEN-1 on workerd + the real platform D1: the billing step the daily job runs (`renewSubscription`), the
 * real rejection and the real recorded payment. Only outbound things are stood in for: the alert and the merchant's mail/bell.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import { DEFAULT_PLAN_SEEDS, trialEndText } from '@ebda/shared';

const out = vi.hoisted(() => ({
  outcome: 'sent',
  alerts: [] as Array<{ title: string; body?: string }>,
  effects: [] as Array<{
    kind: string;
    openUntil?: Date | null;
    last?: boolean;
    planEnds?: unknown;
    cancellation?: string;
  }>,
}));
vi.mock('../src/services/alerts.service', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendAlert: async (a: { title: string; body?: string }) => {
    out.alerts.push(a);
    return out.outcome;
  },
}));
vi.mock('../src/services/billing/billing-notify', async importOriginal => {
  const real = await importOriginal<typeof import('../src/services/billing/billing-notify')>();
  return {
    ...real,
    runBillingEffects: async (e: Parameters<typeof real.runBillingEffects>[0]) => {
      out.effects.push(...e);
      // carries the store's access after a payment: run it; every other effect only tells somebody something
      await real.runBillingEffects(e.filter(x => x.kind === 'payment_recorded'));
    },
    deliverBillingEffect: async (e: { kind: string }) => {
      out.effects.push(e);
      return true;
    },
  };
});

/** RESOLVE-SWR-2: every clear of a shop's remembered lookup, with the shop as it was in D1 at that moment. */
const clears = vi.hoisted(() => [] as Array<{ id: string; status: string; plan: string }>);
vi.mock('../src/services/store.service', async importOriginal => {
  const real = await importOriginal<typeof import('../src/services/store.service')>();
  const seen = async (id: string) => {
    const db = (env as unknown as { PLATFORM_DB: D1Database }).PLATFORM_DB;
    const now = await db
      .prepare('SELECT id, status, plan FROM stores WHERE id = ?1')
      .bind(id)
      .first<(typeof clears)[number]>();
    clears.push(now!);
  };
  return {
    ...real,
    bustStoreCaches: async (...a: Parameters<typeof real.bustStoreCaches>) => {
      await seen(a[0]);
      return real.bustStoreCaches(...a);
    },
    bustStoreCachesById: async (id: string) => {
      await seen(id);
      return real.bustStoreCachesById(id);
    },
  };
});
const clearsOf = (id: string) => clears.filter(c => c.id === id);

/** What happens, once, at one exact moment inside the next call: the other side's button. */
type Moment = 'row read' | 'receipt read' | 'tier write' | 'payment write';
const meanwhile = vi.hoisted(() => ({}) as Partial<Record<string, () => Promise<unknown>>>);
const at = vi.hoisted(() => async (moment: string) => {
  const other = meanwhile[moment];
  delete meanwhile[moment];
  await other?.();
});
vi.mock('../src/services/billing/receipt-hold', async importOriginal => {
  const real = await importOriginal<typeof import('../src/services/billing/receipt-hold')>();
  return {
    ...real,
    receiptReview: async (...a: Parameters<typeof real.receiptReview>) => {
      await at('row read');
      const answer = await real.receiptReview(...a);
      await at('receipt read');
      return answer;
    },
  };
});
vi.mock('../src/lib/repo-factory', async importOriginal => {
  const real = await importOriginal<typeof import('../src/lib/repo-factory')>();
  return {
    ...real,
    storeUpdate: async (...a: Parameters<typeof real.storeUpdate>) => {
      await at('tier write');
      return real.storeUpdate(...a);
    },
  };
});
vi.mock('../src/services/platform/billing-d1', async importOriginal => {
  const real = await importOriginal<typeof import('../src/services/platform/billing-d1')>();
  return {
    ...real,
    commitManualPaymentD1: async (...a: Parameters<typeof real.commitManualPaymentD1>) => {
      await at('payment write');
      return real.commitManualPaymentD1(...a);
    },
  };
});

import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import type { StoreDO } from '../src/cf/store-do/store-do';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { configureIdentityClient } from '../src/lib/identity-client';
import { EmailService } from '../src/services/email.service';
import {
  chooseInstapayPlan,
  listClaimsForAdmin,
  recordManualPayment,
  rejectClaim,
  suggestManualPeriod,
} from '../src/services/billing/account.service';
import { receiptReview, remindTeamOfWaitingReceipts } from '../src/services/billing/receipt-hold';
import { redis } from '../src/services/redis.service';
import {
  reminderDueAt,
  sendDueReminder,
  sendGraceEndingNotice,
} from '../src/services/billing/reminders.service';
import { assertOrderAllowed } from '../src/services/plan-limit.service';
import {
  cancelSubscription,
  findDueSubscriptionIds,
  getSubscriptionBillingState,
  renewSubscription,
  resumeSubscription,
} from '../src/services/billing/subscription-billing.service';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const DAY = 86_400_000;
const NOW = new Date();
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const ahead = (days: number) => ago(-days);
const PLAN = DEFAULT_PLAN_SEEDS.find(p => p.code === 'growth')!;
let seq = 0;
const newRef = () => String(600_000_000_000 + ++seq * 7919);
const run = (sql: string, ...v: unknown[]) =>
  e.PLATFORM_DB.prepare(sql)
    .bind(...v)
    .run();
const one = <T>(sql: string, ...v: unknown[]) =>
  e.PLATFORM_DB.prepare(sql)
    .bind(...v)
    .first<T>();

/** An open InstaPay store in its grace: payment was due `dueDaysAgo` days ago, the pause falls 3 days after that. */
async function shop(dueDaysAgo: number, status = 'past_due') {
  const id = crypto.randomUUID();
  const subId = crypto.randomUUID();
  await run(
    "INSERT INTO stores (id, name, slug, owner_id, plan, status, storage_backend) VALUES (?1, ?1, ?1, ?2, 'professional', 'active', 'do')",
    id,
    `owner-${id}`
  );
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      'INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, ?, ?, ?)',
      id,
      id,
      id,
      `owner-${id}`
    );
  });
  await run(
    `INSERT INTO store_subscriptions (id, store_id, plan_code, status, billing_method, billing_interval, current_period_end, next_retry_at)
     VALUES (?1, ?2, 'growth', ?3, 'instapay', 'monthly', ?4, ?5)`,
    subId,
    id,
    status,
    ago(dueDaysAgo).getTime(),
    status === 'past_due' ? ago(dueDaysAgo - 3).getTime() : null
  );
  return { id, subId };
}
async function receipt(
  storeId: string,
  o: { ref?: string; flags?: string[]; planCode?: string; sentAt?: Date } = {}
) {
  const claimId = crypto.randomUUID();
  const ref = o.ref ?? newRef();
  await run(
    `INSERT INTO manual_payment_claims (id, store_id, plan_code, billing_interval, amount_minor, method, payment_reference, payer_reference, created_at)
     VALUES (?1, ?2, ?3, 'monthly', ?4, 'instapay', 'EB-1', ?5, ?6)`,
    claimId,
    storeId,
    o.planCode ?? 'growth',
    PLAN.priceMonthlyMinor,
    ref,
    (o.sentAt ?? NOW).getTime()
  );
  await run(
    `INSERT INTO instapay_receipts (id, store_id, kind, claim_id, storage_key, mime_type, size_bytes, sha256, status, reference_key, flags)
     VALUES (?1, ?2, 'subscription', ?3, ?1, 'image/png', 10, ?1, 'submitted', ?4, ?5)`,
    crypto.randomUUID(),
    storeId,
    claimId,
    ref,
    JSON.stringify(o.flags ?? [])
  );
  return { claimId, ref };
}
const reject = (storeId: string, claimId: string) =>
  rejectClaim({ storeId, claimId, note: 'not received', actorId: 'admin-1' });
const pay = (storeId: string, r: { claimId: string; ref: string }) =>
  recordManualPayment({
    storeId,
    planCode: 'growth',
    interval: 'monthly',
    amountMinor: PLAN.priceMonthlyMinor!,
    method: 'instapay',
    reference: r.ref,
    paidAt: NOW,
    actorId: 'admin-1',
    claimId: r.claimId,
    now: NOW,
  });
const storeStatus = async (id: string) =>
  (await one<{ status: string }>('SELECT status FROM stores WHERE id = ?1', id))!.status;
const subRow = (id: string) =>
  one<{ status: string; next_retry_at: number | null; updated_at: number }>(
    'SELECT status, next_retry_at, updated_at FROM store_subscriptions WHERE id = ?1',
    id
  );

describe('a receipt that waits for our review keeps the store open (platform D1)', () => {
  beforeAll(async () => {
    setCfBindings(e as unknown as CfBindings);
    await redis.connect(); // as the Worker entry does: the record "our team was told today" lives there
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const p of DEFAULT_PLAN_SEEDS)
      await run(
        'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)',
        `plan-${p.code}`,
        p.code,
        p.nameEn,
        p.nameAr,
        p.featureTier,
        JSON.stringify(p.limits),
        p.priceMonthlyMinor,
        p.priceYearlyMinor
      );
  });
  beforeEach(() => {
    out.alerts.length = 0;
    out.effects.length = 0;
    clears.length = 0;
  });

  it('our reviewer is away for a week: open and untouched, also when the job runs twice; a store without a receipt pauses', async () => {
    const paid = await shop(10);
    const unpaid = await shop(10);
    await receipt(paid.id, { sentAt: ago(9) });
    const before = await subRow(paid.subId);
    for (let i = 0; i < 2; i++)
      expect(await renewSubscription(paid.subId, NOW)).toEqual({
        action: 'skipped',
        reason: 'receipt_waiting',
      });
    expect(await storeStatus(paid.id)).toBe('active');
    expect(await subRow(paid.subId)).toEqual(before);
    expect(out.effects).toEqual([]);

    expect(await renewSubscription(unpaid.subId, NOW)).toEqual({ action: 'suspended' });
    expect(await storeStatus(unpaid.id)).toBe('suspended');
    expect(await storeStatus(paid.id)).toBe('active');
  });

  it('on the due day a waiting receipt leaves the row as it is: no overdue state, no overdue mail', async () => {
    const s = await shop(0.5, 'active');
    await receipt(s.id);
    await renewSubscription(s.subId, NOW);
    expect((await subRow(s.subId))!.status).toBe('active');
    expect(out.effects).toEqual([]);
  });

  it('no "pauses tomorrow" notice while the receipt waits', async () => {
    const s = await shop(2.5);
    await receipt(s.id);
    expect((await sendGraceEndingNotice(s.subId, NOW)).sent).toBe(false);
    const other = await shop(2.5);
    expect((await sendGraceEndingNotice(other.subId, NOW)).sent).toBe(true);
  });

  it('no "please pay" while the receipt waits; after we reject it the reminder of that day goes out, once', async () => {
    const mail = vi
      .spyOn(EmailService, 'sendSubscriptionBillingNotice')
      .mockResolvedValue(undefined as never);
    configureIdentityClient({
      getAccountState: async (id: string) => ({ id, email: 'owner@example.test' }),
    } as never);
    try {
      const s = await shop(-3, 'active'); // due in 3 days
      const { claimId } = await receipt(s.id);
      expect((await sendDueReminder(s.subId, NOW)).sent).toBe(false);
      expect(mail).not.toHaveBeenCalled();

      await reject(s.id, claimId);
      expect(await sendDueReminder(s.subId, NOW)).toEqual({ sent: true, kind: 'd3' });
      expect((await sendDueReminder(s.subId, NOW)).sent).toBe(false);
      expect(await sendDueReminder(s.subId, ahead(2))).toEqual({ sent: true, kind: 'd1' });
      expect(
        mail.mock.calls.map(c => [c[1].kind, (c[1] as { daysLeft?: number }).daysLeft])
      ).toEqual([
        ['payment_due', 3],
        ['payment_due', 1],
      ]);
    } finally {
      configureIdentityClient();
      mail.mockRestore();
    }
  });

  it('a trial reminder never says "your store stays open" to a shop whose waiting receipt cannot keep it open', async () => {
    const mail = vi
      .spyOn(EmailService, 'sendSubscriptionBillingNotice')
      .mockResolvedValue(undefined as never);
    configureIdentityClient({
      getAccountState: async (id: string) => ({ id, email: 'owner@example.test' }),
    } as never);
    try {
      const s = await shop(-3, 'trialing');
      await run(
        'UPDATE store_subscriptions SET trial_ends_at = ?2 WHERE id = ?1',
        s.subId,
        ahead(3).getTime()
      );
      await receipt(s.id, { flags: ['DATE_TOO_OLD'] }); // waits, but the transfer is too old to keep the store open
      expect(await sendDueReminder(s.subId, NOW)).toEqual({ sent: true, kind: 'd3' });
      const trial = (mail.mock.calls[0]![1] as { trial?: Parameters<typeof trialEndText>[0] })
        .trial!;
      for (const lang of ['en', 'ar'] as const) {
        const text = trialEndText(trial, lang);
        expect(text).toContain(lang === 'en' ? 'is paused' : 'هيقف مؤقتًا');
        expect(text).not.toContain(lang === 'en' ? 'stays open' : 'بيفضل مفتوح');
      }
    } finally {
      configureIdentityClient();
      mail.mockRestore();
    }
  });

  it('a rejected receipt gives 3 days, says the date, and then the store pauses', async () => {
    const s = await shop(10);
    const { claimId } = await receipt(s.id);
    await reject(s.id, claimId);
    const told = out.effects.find(x => x.kind === 'payment_rejected')!.openUntil!;
    expect(Math.round((told.getTime() - NOW.getTime()) / DAY)).toBe(3);
    expect((await subRow(s.subId))!.next_retry_at).toBe(told.getTime());
    await renewSubscription(s.subId, ahead(2));
    expect(await storeStatus(s.id)).toBe('active');
    expect(await renewSubscription(s.subId, ahead(4))).toEqual({ action: 'suspended' });
    expect(await storeStatus(s.id)).toBe('suspended');
  });

  it('two receipts at once: one rejected, the other still keeps the store open', async () => {
    const s = await shop(10);
    const first = await receipt(s.id);
    await receipt(s.id);
    await reject(s.id, first.claimId);
    expect((await renewSubscription(s.subId, ahead(9))).action).toBe('skipped');
    expect(await storeStatus(s.id)).toBe('active');
  });

  it('only two rejected receipts per due date give time: a third receipt does not hold', async () => {
    const s = await shop(10);
    for (let i = 0; i < 2; i++) await reject(s.id, (await receipt(s.id)).claimId);
    await receipt(s.id);
    const review = await receiptReview(s.id, ago(10));
    expect(review).toMatchObject({ waiting: true, keepsOpen: false });
    expect(await renewSubscription(s.subId, ahead(4))).toEqual({ action: 'suspended' });
  });

  it('receipts rejected before the due date do not use up the two', async () => {
    const s = await shop(1);
    for (let i = 0; i < 2; i++) await reject(s.id, (await receipt(s.id)).claimId);
    await run(
      "UPDATE manual_payment_claims SET reviewed_at = ?1 WHERE store_id = ?2 AND status = 'rejected'",
      ago(3).getTime(),
      s.id
    );
    await receipt(s.id);
    expect((await receiptReview(s.id, ago(1))).keepsOpen).toBe(true);
  });

  it('a clearer photo of the rejected transfer keeps the store open, within the same limit of two', async () => {
    const s = await shop(10);
    const first = await receipt(s.id);
    await reject(s.id, first.claimId);
    // the unique transfer reference of both tables is free again, so the same transfer can be sent
    const second = await receipt(s.id, { ref: first.ref });
    expect((await renewSubscription(s.subId, ahead(9))).action).toBe('skipped');
    expect(await storeStatus(s.id)).toBe('active');
    await reject(s.id, second.claimId);
    await receipt(s.id, { ref: first.ref });
    expect((await receiptReview(s.id, ago(10))).keepsOpen).toBe(false);
    expect(await renewSubscription(s.subId, ahead(4))).toEqual({ action: 'suspended' });
  });

  it('does not hold: another store, an add-on, an old transfer, a used reference', async () => {
    const s = await shop(10);
    const other = await shop(10);
    const holds = async (id: string) => (await receiptReview(id, ago(10))).keepsOpen;
    await receipt(other.id);
    expect([await holds(other.id), await holds(s.id)]).toEqual([true, false]);

    await receipt(s.id, { planCode: 'addon:feature:inventory.barcode' });
    expect(await holds(s.id)).toBe(false);
    await receipt(s.id, { flags: ['DATE_TOO_OLD'] });
    expect(await holds(s.id)).toBe(false);
    expect((await receiptReview(s.id, ago(10))).waiting).toBe(true);

    const used = newRef();
    const payer = await shop(1);
    await recordManualPayment({
      storeId: payer.id,
      planCode: 'growth',
      interval: 'monthly',
      amountMinor: PLAN.priceMonthlyMinor!,
      method: 'instapay',
      reference: used,
      paidAt: NOW,
      actorId: 'admin-1',
    });
    const late = await shop(10);
    await receipt(late.id, { ref: used });
    expect(await holds(late.id)).toBe(false);
  });

  it('approval after a pause opens the store at once', async () => {
    const s = await shop(10);
    await renewSubscription(s.subId, NOW);
    expect(await storeStatus(s.id)).toBe('suspended');
    const { claimId, ref } = await receipt(s.id);
    expect(await storeStatus(s.id)).toBe('suspended');
    await recordManualPayment({
      storeId: s.id,
      planCode: 'growth',
      interval: 'monthly',
      amountMinor: PLAN.priceMonthlyMinor!,
      method: 'instapay',
      reference: ref,
      paidAt: NOW,
      actorId: 'admin-1',
      claimId,
    });
    expect(await storeStatus(s.id)).toBe('active');
    expect((await subRow(s.subId))!.status).toBe('active');
  });

  describe('where the paid period starts (RECEIPT-PERIOD-START-1)', () => {
    const period = (id: string) =>
      one<{ current_period_start: number; current_period_end: number }>(
        'SELECT current_period_start, current_period_end FROM store_subscriptions WHERE id = ?1',
        id
      );
    const plus = (from: Date, months: number) => {
      const d = new Date(from);
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + months);
      const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      d.setUTCDate(Math.min(from.getUTCDate(), last));
      return d.getTime();
    };
    /** Approve a waiting receipt; the queue and the form must have promised exactly what is recorded. */
    async function approve(
      s: { id: string; subId: string },
      r: { claimId: string; ref: string },
      interval: 'monthly' | 'yearly' = 'monthly',
      explicit: { periodStart?: Date; periodEnd?: Date } = {}
    ) {
      const queued = (await listClaimsForAdmin('pending')).find(c => c.id === r.claimId)!;
      const suggested = await suggestManualPeriod(s.id, interval, NOW);
      const done = await recordManualPayment({
        storeId: s.id,
        planCode: 'growth',
        interval,
        amountMinor: interval === 'yearly' ? PLAN.priceYearlyMinor! : PLAN.priceMonthlyMinor!,
        method: 'instapay',
        reference: r.ref,
        paidAt: NOW,
        actorId: 'admin-1',
        claimId: r.claimId,
        now: NOW,
        ...explicit,
      });
      expect(suggested).toEqual({ periodStart: done.periodStart, periodEnd: done.periodEnd });
      const day = (d: Date) => d.toISOString().slice(0, 10);
      expect(day(queued.suggestedPeriodStart)).toBe(day(done.periodStart!));
      // what the merchant is told, and the date the next reminders count from
      expect(out.effects.find(x => x.kind === 'payment_confirmed')).toMatchObject({
        periodEnd: done.periodEnd,
      });
      const row = (await period(s.subId))!;
      expect(row.current_period_end).toBe(done.periodEnd!.getTime());
      return { start: row.current_period_start, end: row.current_period_end, queued };
    }

    it.each([
      [3, 3],
      [7, 7],
      [8, 7],
      [40, 7],
    ])(
      'approved %i days after the due date: %i waiting days are paid days, and the next reminder follows',
      async (waited, paid) => {
        const s = await shop(waited);
        const got = await approve(s, await receipt(s.id, { sentAt: ago(waited) }));
        expect([got.start, got.end]).toEqual([ago(paid).getTime(), plus(ago(paid), 1)]);
        expect(got.end).toBeGreaterThan(NOW.getTime());
        expect(got.queued.receiptHold).toBe('keeps_open');
        const row = { status: 'active', trialEndsAt: null, currentPeriodEnd: new Date(got.end) };
        expect(reminderDueAt(row)!.getTime()).toBe(plus(ago(paid), 1));
      }
    );

    it('rejected twice, then approved while still open: the old due date', async () => {
      const s = await shop(5);
      for (let i = 0; i < 2; i++) await reject(s.id, (await receipt(s.id)).claimId);
      const told = out.effects.filter(x => x.kind === 'payment_rejected');
      expect(told.map(x => x.last)).toEqual([false, true]);
      const got = await approve(s, await receipt(s.id));
      expect(got.start).toBe(ago(5).getTime());
      expect(got.queued.receiptHold).toBe('no_more_time');
    });

    it('rejected twice over a long wait, then approved while still open: 7 days before the approval', async () => {
      const s = await shop(12);
      for (let i = 0; i < 2; i++) await reject(s.id, (await receipt(s.id)).claimId);
      expect((await approve(s, await receipt(s.id))).start).toBe(ago(7).getTime());
    });

    it('paused, then approved: the approval', async () => {
      const s = await shop(10);
      expect(await renewSubscription(s.subId, NOW)).toEqual({ action: 'suspended' });
      const got = await approve(s, await receipt(s.id));
      expect([got.start, got.end]).toEqual([NOW.getTime(), plus(NOW, 1)]);
      expect(got.queued.receiptHold).toBeNull();
    });

    it('paid before the due date: the running period is untouched, the new one follows it', async () => {
      const s = await shop(-5, 'active');
      expect((await approve(s, await receipt(s.id))).start).toBe(ahead(5).getTime());
    });

    it.each([
      [5, 5],
      [40, 7],
    ])(
      'a yearly plan approved after %i days: one year, %i of them waiting days',
      async (waited, paid) => {
        const s = await shop(waited);
        const r = await receipt(s.id);
        await run(
          "UPDATE manual_payment_claims SET billing_interval = 'yearly', amount_minor = ?1 WHERE id = ?2",
          PLAN.priceYearlyMinor,
          r.claimId
        );
        const got = await approve(s, r, 'yearly');
        expect([got.start, got.end]).toEqual([ago(paid).getTime(), plus(ago(paid), 12)]);
      }
    );

    it('no receipt waits: a late payment recorded by hand starts now, as before', async () => {
      const s = await shop(2);
      const { periodStart } = await suggestManualPeriod(s.id, 'monthly', NOW);
      expect(periodStart).toEqual(NOW);
    });

    it('an explicit month from today would give the waiting days away: refused', async () => {
      const s = await shop(10);
      const r = await receipt(s.id);
      await expect(
        approve(s, r, 'monthly', { periodStart: NOW, periodEnd: new Date(plus(NOW, 1)) })
      ).rejects.toMatchObject({ code: 'PERIOD_NOT_IN_CLAIM' });
    });
  });

  const review = async (id: string) => (await getSubscriptionBillingState(id)).receiptReview;
  const orders = (id: string) =>
    assertOrderAllowed(id).then(
      () => 'open',
      (err: { code?: string }) => err.code
    );

  it('a plan that ended, then a receipt: the store is closed and the page is told so; our approval opens it', async () => {
    const s = await shop(0.5, 'trialing');
    await run(
      'UPDATE store_subscriptions SET billing_method = NULL, trial_ends_at = current_period_end WHERE id = ?1',
      s.subId
    );
    expect(await renewSubscription(s.subId, NOW)).toEqual({
      action: 'no_payment_method_downgrade',
    });
    await run("UPDATE store_subscriptions SET billing_method = 'instapay' WHERE id = ?1", s.subId); // "pay by InstaPay"
    const r = await receipt(s.id);
    expect(await orders(s.id)).toBe('SUBSCRIPTION_REQUIRED');
    expect(await review(s.id)).toMatchObject({ waiting: true, keepsOpen: false, opensAgain: true });
    await pay(s.id, r);
    expect(await orders(s.id)).toBe('open');
    expect(await review(s.id)).toMatchObject({ waiting: false, opensAgain: false });
  });

  it.each([
    ['trialing', 'instapay', true],
    ['active', 'instapay', true],
    ['past_due', 'instapay', true],
    ['canceled', 'instapay', false],
    ['active', 'card', false],
    ['past_due', 'card', false],
  ])('a waiting receipt on a %s %s subscription: keeps open = %s', async (status, method, open) => {
    const s = await shop(0.5, status);
    await run('UPDATE store_subscriptions SET billing_method = ?1 WHERE id = ?2', method, s.subId);
    await receipt(s.id);
    expect((await review(s.id)).keepsOpen).toBe(open);
  });

  it('the page is told what we asked for beside what the receipt shows', async () => {
    const s = await shop(1);
    const { claimId } = await receipt(s.id);
    await run('UPDATE instapay_receipts SET amount_minor = 50000 WHERE claim_id = ?1', claimId);
    expect((await review(s.id)).receipt).toMatchObject({
      amountMinor: 50000,
      dueMinor: PLAN.priceMonthlyMinor,
    });
  });

  describe('cancelled while a receipt waits (RECEIPT-THEN-CANCEL-1)', () => {
    const row = (id: string) =>
      one<{ status: string; stops: number; start: number; end: number }>(
        'SELECT status, cancel_at_period_end AS stops, current_period_start AS start, current_period_end AS "end" FROM store_subscriptions WHERE id = ?1',
        id
      );
    const WAITS = { action: 'skipped', reason: 'receipt_waiting' };

    it.each([
      [5, 5, 'past_due'],
      [12, 7, 'past_due'],
      [0.5, 0.5, 'active'],
    ])(
      'approved %s days after the due date: open until then, %s of them paid, then the plan ends at the end of the paid month',
      async (waited, paid, status) => {
        const s = await shop(waited, status);
        const r = await receipt(s.id, { sentAt: ago(waited) });
        expect(await cancelSubscription({ storeId: s.id })).toEqual({
          mode: 'after_receipt',
          effectiveAt: null,
        });
        for (let i = 0; i < 2; i++) expect(await renewSubscription(s.subId, NOW)).toEqual(WAITS);
        expect(await orders(s.id)).toBe('open');
        expect(await review(s.id)).toMatchObject({ keepsOpen: true, cancelAt: ago(waited) });

        const first = await pay(s.id, r);
        const paidRow = (await row(s.subId))!;
        expect(paidRow).toMatchObject({ status: 'active', stops: 1, start: ago(paid).getTime() });
        expect(paidRow.end).toBe(first.periodEnd!.getTime());
        expect((await pay(s.id, r)).duplicate).toBe(true);
        expect(await row(s.subId)).toEqual(paidRow);

        const before = new Date(paidRow.end - DAY);
        expect((await renewSubscription(s.subId, before)).action).toBe('skipped');
        expect(await orders(s.id)).toBe('open');
        const after = new Date(paidRow.end + 1);
        expect(await renewSubscription(s.subId, after)).toEqual({ action: 'canceled' });
        expect((await renewSubscription(s.subId, after)).action).toBe('skipped');
        expect(await orders(s.id)).toBe('SUBSCRIPTION_REQUIRED');
      }
    );

    it('rejected after the due date: the plan ends at once, without the 3 days, and the merchant is told', async () => {
      const s = await shop(5);
      const { claimId } = await receipt(s.id);
      await cancelSubscription({ storeId: s.id });
      await reject(s.id, claimId);
      expect((await row(s.subId))!.status).toBe('canceled');
      expect(await orders(s.id)).toBe('SUBSCRIPTION_REQUIRED');
      const told = out.effects.find(x => x.kind === 'payment_rejected')!;
      expect(told).toMatchObject({ planEnds: 'now' });
      expect(told.openUntil).toBeUndefined();
      expect((await renewSubscription(s.subId, ahead(1))).action).toBe('skipped');
      // another false receipt on the closed store opens nothing
      await receipt(s.id);
      expect(await orders(s.id)).toBe('SUBSCRIPTION_REQUIRED');
      expect((await review(s.id)).keepsOpen).toBe(false);
    });

    it('rejected before the due date: the plan ends on the due date', async () => {
      const s = await shop(-4, 'active');
      const { claimId } = await receipt(s.id);
      await cancelSubscription({ storeId: s.id });
      await reject(s.id, claimId);
      expect(out.effects.find(x => x.kind === 'payment_rejected')).toMatchObject({
        planEnds: ahead(4),
      });
      const state = await getSubscriptionBillingState(s.id);
      expect(state.suspendAt).toBeNull();
      expect(state.receiptReview).toMatchObject({ keepsOpen: false, cancelAt: ahead(4) });
      expect((await renewSubscription(s.subId, ahead(3))).action).toBe('skipped');
      expect(await orders(s.id)).toBe('open');
      expect(await renewSubscription(s.subId, ahead(4.1))).toEqual({ action: 'canceled' });
    });

    it('no answer from us for 12 days: open, and nothing is written, also when the job runs twice', async () => {
      const s = await shop(0.5, 'active');
      await receipt(s.id);
      await cancelSubscription({ storeId: s.id });
      const before = await row(s.subId);
      for (const day of [0, 4, 12, 12])
        expect(await renewSubscription(s.subId, ahead(day))).toEqual(WAITS);
      expect(await row(s.subId)).toEqual(before);
      expect(await orders(s.id)).toBe('open');
      expect(out.effects).toEqual([]);
    });

    it('false receipts sent after the cancellation win no day beyond our answer, and the limit of two holds', async () => {
      const s = await shop(-1, 'active');
      expect((await cancelSubscription({ storeId: s.id })).mode).toBe('at_period_end');
      const claims = [await receipt(s.id), await receipt(s.id), await receipt(s.id)];
      const due = ago(2);
      await run(
        'UPDATE store_subscriptions SET current_period_end = ?1 WHERE id = ?2',
        due.getTime(),
        s.subId
      );
      expect(await renewSubscription(s.subId, NOW)).toEqual(WAITS);
      await reject(s.id, claims[0].claimId);
      expect((await row(s.subId))!.status).toBe('active'); // the second one still waits
      await reject(s.id, claims[1].claimId);
      expect((await row(s.subId))!.status).toBe('canceled'); // the third one does not hold
      expect(await orders(s.id)).toBe('SUBSCRIPTION_REQUIRED');
    });

    it('the rejection could not end the plan: the daily job finds the overdue row and ends it', async () => {
      const s = await shop(1);
      const { claimId } = await receipt(s.id);
      await cancelSubscription({ storeId: s.id });
      await run("UPDATE manual_payment_claims SET status = 'rejected' WHERE id = ?1", claimId);
      expect(await findDueSubscriptionIds(NOW, { subscriptionIds: [s.subId] })).toEqual([s.subId]);
      expect(await renewSubscription(s.subId, NOW)).toEqual({ action: 'canceled' });
    });

    it('"Keep my plan" while the receipt waits: the cancellation is gone and the usual 3 days are back', async () => {
      const s = await shop(5);
      const { claimId } = await receipt(s.id);
      await cancelSubscription({ storeId: s.id });
      await resumeSubscription({ storeId: s.id });
      expect((await review(s.id)).cancelAt).toBeNull();
      await reject(s.id, claimId);
      expect((await row(s.subId))!.status).toBe('past_due');
      expect(out.effects.find(x => x.kind === 'payment_rejected')!.openUntil).toBeTruthy();
    });

    describe('cancelled first, the receipt afterwards: the merchant goes on', () => {
      /** Cancelled `canceled` days ago, receipt sent `sent` days ago; the payment was due `due` days ago (negative = ahead). */
      const canceledThenPaid = async (due: number, canceled: number, sent: number) => {
        const s = await shop(due, 'active');
        expect((await cancelSubscription({ storeId: s.id, now: ago(canceled) })).mode).toBe(
          'at_period_end'
        );
        return { ...s, receipt: await receipt(s.id, { sentAt: ago(sent) }) };
      };
      const told = (kind: string) => out.effects.find(x => x.kind === kind)!;

      it.each([
        [-4, 'before the due date'],
        [2, 'after the due date'],
      ])('approved %s (%s): the cancellation is gone and the plan renews', async due => {
        const s = await canceledThenPaid(due, 5, 3);
        expect(await review(s.id)).toMatchObject({ keepsOpen: true, goesOn: true });
        if (due > 0) expect(await renewSubscription(s.subId, NOW)).toEqual(WAITS);
        await pay(s.id, s.receipt);
        expect(await row(s.subId)).toMatchObject({ status: 'active', stops: 0 });
        expect(told('payment_confirmed').cancellation).toBe('removed');
        expect(await review(s.id)).toMatchObject({ cancelAt: null, goesOn: false });
        expect(await orders(s.id)).toBe('open');
      });

      it('rejected before the due date: the cancellation is as it was', async () => {
        const s = await canceledThenPaid(-4, 5, 3);
        const before = await row(s.subId);
        await reject(s.id, s.receipt.claimId);
        expect(await row(s.subId)).toEqual(before);
        expect(before!.stops).toBe(1);
        expect(told('payment_rejected').planEnds).toEqual(ahead(4));
        expect(await renewSubscription(s.subId, ahead(4.1))).toEqual({ action: 'canceled' });
      });

      it('rejected after the due date: the plan ends at once', async () => {
        const s = await canceledThenPaid(2, 5, 3);
        await reject(s.id, s.receipt.claimId);
        expect((await row(s.subId))!.status).toBe('canceled');
        expect(told('payment_rejected').planEnds).toBe('now');
      });

      it('cancel pressed again after the receipt: the plan ends with the paid month', async () => {
        const s = await canceledThenPaid(-4, 5, 3);
        expect((await cancelSubscription({ storeId: s.id, now: ago(1) })).mode).toBe(
          'after_receipt'
        );
        expect(await review(s.id)).toMatchObject({ keepsOpen: true, goesOn: false });
        await pay(s.id, s.receipt);
        expect(await row(s.subId)).toMatchObject({ status: 'active', stops: 1 });
        expect(told('payment_confirmed').cancellation).toBe('stays');
      });

      it('cancelled before we kept the time: the approval removes the cancellation, as before', async () => {
        const s = await shop(-4, 'active');
        const r = await receipt(s.id);
        await run('UPDATE store_subscriptions SET cancel_at_period_end = 1 WHERE id = ?1', s.subId);
        expect((await review(s.id)).goesOn).toBe(true);
        await pay(s.id, r);
        expect((await row(s.subId))!.stops).toBe(0);
      });

      it('the page still gets the amount to transfer, and nothing is called due', async () => {
        const s = await shop(-4, 'active');
        await cancelSubscription({ storeId: s.id });
        const state = await getSubscriptionBillingState(s.id);
        expect(state.instapay.amountMinor).toBe(PLAN.priceMonthlyMinor);
        expect(state).toMatchObject({ nextCharge: null, dueSoon: null });
      });
    });

    it('overdue with no receipt: cancelling still ends the plan at once', async () => {
      const s = await shop(1);
      expect((await cancelSubscription({ storeId: s.id })).mode).toBe('immediate');
      expect((await row(s.subId))!.status).toBe('canceled');
    });

    const OLD = ['DATE_TOO_OLD']; // a receipt that does not keep the store open
    const tier = async (id: string) =>
      (await one<{ plan: string }>('SELECT plan FROM stores WHERE id = ?1', id))!.plan;
    /** The paid month runs, pressing either button again changes nothing, and the plan ends with that month. */
    const runsThenEnds = async (
      s: { id: string; subId: string },
      r: { claimId: string; ref: string },
      start: Date
    ) => {
      const paid = (await row(s.subId))!;
      expect(paid).toMatchObject({ status: 'active', stops: 1, start: start.getTime() });
      expect(paid.end - paid.start).toBeGreaterThanOrEqual(28 * DAY);
      expect(await tier(s.id)).toBe(PLAN.featureTier);
      expect(await orders(s.id)).toBe('open');
      expect((await pay(s.id, r)).duplicate).toBe(true);
      expect(await cancelSubscription({ storeId: s.id })).toEqual({
        mode: 'at_period_end',
        effectiveAt: new Date(paid.end),
      });
      expect(await row(s.subId)).toEqual(paid);
      expect((await renewSubscription(s.subId, new Date(paid.end - DAY))).action).toBe('skipped');
      expect(await renewSubscription(s.subId, new Date(paid.end + 1))).toEqual({
        action: 'canceled',
      });
      expect(await tier(s.id)).toBe('free');
    };

    describe('the cancellation and our approval in the same moment', () => {
      it.each<[Moment, string[]]>([
        ['row read', []],
        ['receipt read', []],
        ['receipt read', OLD],
        ['tier write', OLD],
      ])('approved inside the cancellation, at "%s" %j', async (moment, flags) => {
        const s = await shop(2);
        const r = await receipt(s.id, { sentAt: ago(2), flags });
        meanwhile[moment] = () => pay(s.id, r);
        expect((await cancelSubscription({ storeId: s.id })).mode).toBe('at_period_end');
        expect(meanwhile[moment]).toBeUndefined();
        // the cancellation wrote the free tier and put the paid one back: the last effect clears the remembered lookup
        if (moment === 'tier write') expect(out.effects.at(-1)!.kind).toBe('plan_changed');
        await runsThenEnds(s, r, ago(2));
      });

      it.each([
        ['keeps the store open', [], 2],
        ['does not', OLD, 0],
      ] as const)(
        'cancelled inside the approval, the receipt %s: we approve again',
        async (_name, flags, paidDays) => {
          const s = await shop(2);
          const r = await receipt(s.id, { sentAt: ago(2), flags: [...flags] });
          meanwhile['payment write'] = () => cancelSubscription({ storeId: s.id });
          await expect(pay(s.id, r)).rejects.toMatchObject({ code: 'SUBSCRIPTION_CHANGED' });
          expect((await pay(s.id, r)).duplicate).toBe(false);
          await runsThenEnds(s, r, ago(paidDays));
        }
      );

      it('approved while the daily job ends the cancelled plan: the paid month runs', async () => {
        const s = await shop(2);
        const r = await receipt(s.id, { sentAt: ago(2), flags: OLD });
        await run(
          'UPDATE store_subscriptions SET cancel_at_period_end = 1, cancel_requested_at = ?2 WHERE id = ?1',
          s.subId,
          ago(1).getTime()
        );
        meanwhile['tier write'] = () => pay(s.id, r);
        expect((await renewSubscription(s.subId, NOW)).action).toBe('skipped');
        expect(out.effects.at(-1)!.kind).toBe('plan_changed'); // as above
        await runsThenEnds(s, r, ago(2));
      });
    });

    describe('the cancellation ended the plan, then we approve a receipt sent before it', () => {
      it('the paid month runs from the approval, then the plan ends', async () => {
        const s = await shop(2);
        const r = await receipt(s.id, { sentAt: ago(1), flags: OLD });
        expect((await cancelSubscription({ storeId: s.id })).mode).toBe('immediate');
        expect(await orders(s.id)).toBe('SUBSCRIPTION_REQUIRED');
        await pay(s.id, r);
        expect(out.effects.find(x => x.kind === 'payment_confirmed')!.cancellation).toBe('stays');
        await runsThenEnds(s, r, NOW);
      });

      it('the same when the plan ended on its due date', async () => {
        const s = await shop(0.5, 'active');
        const r = await receipt(s.id, { sentAt: ago(3), flags: OLD });
        await cancelSubscription({ storeId: s.id, now: ago(2) });
        expect(await renewSubscription(s.subId, NOW)).toEqual({ action: 'canceled' });
        await pay(s.id, r);
        await runsThenEnds(s, r, NOW);
      });

      it('a receipt sent after the cancellation: the plan goes on', async () => {
        const s = await shop(2);
        await cancelSubscription({ storeId: s.id, now: ago(1) });
        await pay(s.id, await receipt(s.id));
        expect(await row(s.subId)).toMatchObject({ status: 'active', stops: 0 });
      });

      it('they chose a plan again after it: the plan goes on', async () => {
        const s = await shop(2);
        const r = await receipt(s.id, { sentAt: ago(1), flags: OLD });
        await cancelSubscription({ storeId: s.id });
        vi.stubEnv('EBDA_INSTAPAY_HANDLE', 'test@instapay');
        await chooseInstapayPlan({ storeId: s.id, planCode: 'growth', interval: 'monthly' });
        vi.unstubAllEnvs();
        await pay(s.id, r);
        expect(await row(s.subId)).toMatchObject({ status: 'active', stops: 0 });
      });

      it('"Keep my plan" was their last word and the plan ended unpaid: the plan goes on', async () => {
        const s = await shop(-1, 'active');
        const r = await receipt(s.id, { sentAt: ago(1), flags: OLD });
        await cancelSubscription({ storeId: s.id });
        await resumeSubscription({ storeId: s.id });
        await renewSubscription(s.subId, ahead(1.1));
        expect(await renewSubscription(s.subId, ahead(4.2))).toEqual({ action: 'suspended' });
        await pay(s.id, r);
        expect(await row(s.subId)).toMatchObject({ status: 'active', stops: 0 });
      });
    });

    describe('a plan closed although its payment is recorded', () => {
      const closedAfterPayment = async () => {
        const s = await shop(2);
        const r = await receipt(s.id, { sentAt: ago(2) });
        const { billingEventId } = await pay(s.id, r);
        const paid = (await row(s.subId))!;
        await run(
          "UPDATE store_subscriptions SET plan_code = 'free', status = 'canceled', billing_anchor_day = NULL, cancel_requested_at = ?2 WHERE id = ?1",
          s.subId,
          NOW.getTime()
        );
        await run("UPDATE stores SET plan = 'free' WHERE id = ?1", s.id);
        out.effects.length = 0;
        clears.length = 0;
        return { s, r, paid, billingEventId };
      };

      it('a second approval opens it for the same paid month, without a second message', async () => {
        const { s, r, paid } = await closedAfterPayment();
        expect((await pay(s.id, r)).duplicate).toBe(true);
        expect(await row(s.subId)).toEqual({ ...paid, stops: 1 });
        expect(out.effects.map(x => x.kind)).toEqual(['payment_recorded', 'plan_changed']);
        expect(clearsOf(s.id)).toEqual([{ id: s.id, status: 'active', plan: PLAN.featureTier }]);
        await runsThenEnds(s, r, ago(2));
      });

      it.each([
        ['refunded', "UPDATE billing_events SET status = 'refunded' WHERE id = ?1"],
        [
          'partly refunded',
          "INSERT INTO billing_events (id, store_id, type, amount_minor, currency, provider, idempotency_key, status, related_event_id) SELECT 'part-' || id, store_id, 'refund', 100, 'EGP', 'manual', 'part-' || id, 'succeeded', id FROM billing_events WHERE id = ?1",
        ],
      ])('%s: it stays closed', async (_name, sql) => {
        const { s, r, billingEventId } = await closedAfterPayment();
        await run(sql, billingEventId);
        const storeRow = () => one('SELECT status, plan FROM stores WHERE id = ?1', s.id);
        const before = await storeRow();
        expect((await pay(s.id, r)).duplicate).toBe(true);
        expect((await row(s.subId))!.status).toBe('canceled');
        expect(await storeRow()).toEqual(before);
        expect(out.effects.map(x => x.kind)).toEqual(['payment_recorded']);
      });

      it('the paid month is over: it stays closed', async () => {
        const { s, r } = await closedAfterPayment();
        await run(
          'UPDATE store_subscriptions SET current_period_end = ?2 WHERE id = ?1',
          s.subId,
          ago(1).getTime()
        );
        await run(
          'UPDATE billing_events SET for_period_end = ?2 WHERE store_id = ?1',
          s.id,
          ago(1).getTime()
        );
        await pay(s.id, r);
        expect((await row(s.subId))!.status).toBe('canceled');
      });
    });
  });

  it('the billing page is told the receipt, then our answer and the date, also before the job marked the row overdue', async () => {
    const s = await shop(0.5, 'active');
    const { claimId } = await receipt(s.id);
    const state = async () => {
      const b = await getSubscriptionBillingState(s.id);
      return { suspendAt: b.suspendAt, ...b.receiptReview };
    };
    expect(await state()).toMatchObject({
      keepsOpen: true,
      suspendAt: null,
      receipt: { amountMinor: PLAN.priceMonthlyMinor, sentAt: NOW },
      rejected: null,
    });
    await reject(s.id, claimId);
    const told = out.effects.find(x => x.kind === 'payment_rejected')!;
    expect(await state()).toMatchObject({
      keepsOpen: false,
      suspendAt: told.openUntil,
      receipt: null,
      rejected: { note: 'not received', last: false },
    });
  });

  it('a receipt that arrives while the store is being paused takes the pause back, for its child store too, silently', async () => {
    const s = await shop(10);
    const child = await shop(10, 'active');
    await run(
      'UPDATE stores SET owner_id = ?1, created_at = ?2 WHERE id = ?3',
      `owner-${s.id}`,
      ahead(1).getTime(),
      child.id
    );
    // the receipt is sent in the moment the child store goes down with its parent
    const { claimId } = await receipt(s.id);
    await run("UPDATE instapay_receipts SET status = 'draft' WHERE claim_id = ?1", claimId);
    await run(
      `CREATE TRIGGER receipt_race AFTER UPDATE ON stores
         WHEN NEW.id = '${child.id}' AND NEW.status = 'suspended'
       BEGIN UPDATE instapay_receipts SET status = 'submitted' WHERE claim_id = '${claimId}'; END`
    );
    try {
      expect(await renewSubscription(s.subId, NOW)).toEqual({
        action: 'skipped',
        reason: 'receipt_waiting',
      });
    } finally {
      await run('DROP TRIGGER receipt_race');
    }
    // only the pause of the child submits the receipt, so this shows that the race really happened
    expect((await receiptReview(s.id, ago(10))).keepsOpen).toBe(true);
    expect([await storeStatus(s.id), await storeStatus(child.id)]).toEqual(['active', 'active']);
    // both shops were remembered as closed for a moment: each is cleared again once it is open
    for (const id of [s.id, child.id])
      expect(clearsOf(id).map(c => c.status)).toEqual(['suspended', 'active']);
    expect(out.effects).toEqual([]);
    expect((await subRow(s.subId))!.status).toBe('past_due');
  });

  it('the daily reminder to our team names stores and waiting days, never the payer or the reference', async () => {
    await run("DELETE FROM instapay_receipts WHERE status = 'submitted'");
    expect(await remindTeamOfWaitingReceipts(NOW)).toBe(0);
    out.alerts.length = 0; // the rig has no cutover marker, which alerts once
    const s = await shop(10);
    const { ref } = await receipt(s.id, { sentAt: ago(5) });
    expect(await remindTeamOfWaitingReceipts(NOW)).toBe(1);
    expect(out.alerts).toHaveLength(1);
    expect(out.alerts[0].title).toContain('2 days or more');
    expect(out.alerts[0].body).toContain(`${s.id}: 5 day(s)`);
    expect(JSON.stringify(out.alerts)).not.toContain(ref);

    // the job runs again: not a second time today, again tomorrow
    expect(await remindTeamOfWaitingReceipts(NOW)).toBe(1);
    expect(out.alerts).toHaveLength(1);
    // an alert that did not go out does not use up its day
    out.outcome = 'failed';
    await remindTeamOfWaitingReceipts(ahead(1));
    out.outcome = 'sent';
    await remindTeamOfWaitingReceipts(ahead(1));
    await remindTeamOfWaitingReceipts(ahead(1));
    expect(out.alerts).toHaveLength(3);
  });
});
