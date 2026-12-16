/**
 * INSTAPAY-AUTO-1 S4: decide and activate. The REAL recordManualPayment / platform router / dedupe SQL on a D1-shaped world
 * (tests/helpers/instapay-auto-world.ts); only the edges that need Postgres, storage, email or Telegram are doubles.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { D1DuplicateIndex } from '@ebda/shared';

const h = vi.hoisted(() => ({
  alert: vi.fn(async () => undefined),
  effects: vi.fn(async () => undefined),
  brain: vi.fn(async () => true),
  audit: vi.fn(async () => undefined),
  storeUpdate: vi.fn(async () => ({})),
  deleteImages: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({ sendAlert: h.alert }));
vi.mock('../../apps/api/src/services/billing/billing-notify', () => ({
  runBillingEffects: h.effects,
}));
vi.mock('../../apps/api/src/services/billing/instapay-notify-brain', () => ({
  notifyBrain: h.brain,
}));
vi.mock('../../apps/api/src/middleware/security', async importOriginal => ({
  ...(await importOriginal<object>()),
  auditLog: h.audit,
}));
vi.mock('../../apps/api/src/services/billing/charge-amount', async importOriginal => ({
  ...(await importOriginal<object>()),
  resolvePlatformVat: async () => ({ enabled: false, rateBps: 0, mode: 'inclusive' }),
}));
vi.mock('../../apps/api/src/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeUpdate: h.storeUpdate,
}));
vi.mock(
  '../../apps/api/src/services/payment-providers/instapay-receipt.service',
  async importOriginal => {
    const real = await importOriginal<{ InstapayReceiptService: object }>();
    return {
      ...real,
      InstapayReceiptService: Object.assign(Object.create(real.InstapayReceiptService), {
        deleteImages: h.deleteImages,
      }),
    };
  }
);
vi.mock('@ebda/database', async importOriginal => {
  const real = await importOriginal<typeof import('@ebda/database')>();
  const fake: Record<string, unknown> = {
    store: {
      findUnique: async () => ({ ownerId: null, billingSuspendedReason: null, name: 'Demo' }),
    },
  };
  const prisma = new Proxy(real.prisma, {
    get: (t, p) => (typeof p === 'string' && p in fake ? fake[p] : Reflect.get(t, p)),
  });
  return { ...real, prisma, withStore: (_id: string, fn: (tx: unknown) => unknown) => fn(prisma) };
});

import { registerPlatformRouter } from '../../apps/api/src/services/platform/router';
import {
  decideAndActivate,
  sweepStuckAutoConfirmations,
} from '../../apps/api/src/services/billing/instapay-auto-confirm.service';
import {
  getAutoMode,
  setAutoMode,
  setStoreAuto,
} from '../../apps/api/src/services/billing/instapay-auto-settings';
import {
  A,
  B,
  HANDLE,
  buildWorld,
  d1Over,
  goodRead,
  seedClaim,
  type World,
} from '../helpers/instapay-auto-world';

let w: World;
beforeEach(async () => {
  process.env.EBDA_INSTAPAY_HANDLE = HANDLE;
  process.env.INSTAPAY_BRIDGE_SECRET = 'unit-bridge-secret-0123456789abcdef';
  process.env.BRAIN_BRIDGE_URL = 'https://brain.invalid/api/instapay/notify';
  Object.values(h).forEach(f => f.mockClear());
  h.brain.mockResolvedValue(true);
  registerPlatformRouter();
  w = buildWorld();
  await setAutoMode('live', 'ahmad', 'live for the test');
});

const rows = () =>
  w.db.prepare('SELECT * FROM instapay_auto_confirmations').all() as Array<Record<string, unknown>>;
const events = () =>
  w.db.prepare("SELECT * FROM billing_events WHERE type = 'manual_payment'").all();

describe('S4 decide and activate', () => {
  it('a full match in live mode activates the subscription, confirms the claim and writes one ledger row', async () => {
    const c = seedClaim(w);
    const out = await decideAndActivate({ storeId: A, claimId: c.claimId });
    expect(out).toMatchObject({ state: 'auto_confirmed', reasons: [] });
    expect(events()).toHaveLength(1);
    expect(
      w.db.prepare('SELECT status FROM store_subscriptions WHERE store_id = ?').get(A)
    ).toEqual({ status: 'active' });
    expect(
      w.db.prepare('SELECT status FROM manual_payment_claims WHERE id = ?').get(c.claimId)
    ).toEqual({ status: 'confirmed' });
    expect(rows()[0]).toMatchObject({
      state: 'auto_confirmed',
      billing_event_id: out.billingEventId,
    });
  });

  it('an add-on receipt flows as any other: it claims the global duplicate index (Chat sees a duplicate) and a hold raises the waiting notice', async () => {
    const c = seedClaim(w, {
      read: goodRead({ amountMinor: 1_234, reference: '246813579024' }),
      reference: '246813579024',
    });
    w.db
      .prepare("UPDATE manual_payment_claims SET plan_code = 'addon:ai-pack' WHERE id = ?")
      .run(c.claimId);
    const out = await decideAndActivate({ storeId: A, claimId: c.claimId });
    expect(out.state).toBe('needs_human');
    expect(out.reasons).toContain('AMOUNT_MISMATCH');
    expect(h.brain).toHaveBeenCalledTimes(1); // the waiting notice (and so the digest reminder) exists for the add-on
    const chat = new D1DuplicateIndex(d1Over(w.dd) as never);
    expect(
      await chat.claim({
        referenceKey: '246813579024',
        imageSha256: 'f'.repeat(64),
        product: 'chat',
        ownerId: 'chat-owner',
        paymentId: 'chat-pay',
      })
    ).toBe('duplicate_reference');
  });

  it('a replay returns the same row and writes no second ledger row', async () => {
    const c = seedClaim(w);
    const a = await decideAndActivate({ storeId: A, claimId: c.claimId });
    const b = await decideAndActivate({ storeId: A, claimId: c.claimId });
    expect(b.billingEventId).toBe(a.billingEventId);
    expect(events()).toHaveLength(1);
    expect(rows()).toHaveLength(1);
  });

  it('shadow mode decides but activates nothing: needs_human with SHADOW_MODE and the would-be verdict kept', async () => {
    await setAutoMode('shadow', 'ahmad', 'shadow for the test');
    const c = seedClaim(w);
    const out = await decideAndActivate({ storeId: A, claimId: c.claimId });
    expect(out).toMatchObject({ state: 'needs_human', reasons: ['SHADOW_MODE'] });
    expect(events()).toHaveLength(0);
    expect(rows()[0]).toMatchObject({ state: 'needs_human', verdict: 'auto_confirm' });
    expect(
      w.db.prepare('SELECT status FROM manual_payment_claims WHERE id = ?').get(c.claimId)
    ).toEqual({ status: 'pending' });
    expect(h.brain).not.toHaveBeenCalled(); // a pure switch outcome is the normal manual flow, not "waiting on you"
  });

  it('mode off (the default) and a store switched off both wait for a human', async () => {
    await setAutoMode('off', 'ahmad', 'kill switch drill');
    const c1 = seedClaim(w);
    expect(await decideAndActivate({ storeId: A, claimId: c1.claimId })).toMatchObject({
      state: 'needs_human',
      reasons: ['KILL_GLOBAL'],
    });
    await setAutoMode('live', 'ahmad', 'back on after drill');
    await setStoreAuto(B, false, 'ahmad', 'dispute on this store');
    const c2 = seedClaim(w, { storeId: B, reference: '999888777666' });
    expect(await decideAndActivate({ storeId: B, claimId: c2.claimId })).toMatchObject({
      state: 'needs_human',
      reasons: ['KILL_STORE'],
    });
    expect(events()).toHaveLength(0);
  });

  it('the dedupe binding missing fails closed: needs_human, nothing activated', async () => {
    w = buildWorld({ dedupe: false });
    // going live without the binding is refused (below), so the row is written the way a binding that VANISHED after go-live looks
    w.db
      .prepare(
        `INSERT OR REPLACE INTO system_settings (id, key, value) VALUES ('mode-row', 'instapay.auto_confirm.mode', '{"mode":"live"}')`
      )
      .run();
    const c = seedClaim(w);
    const out = await decideAndActivate({ storeId: A, claimId: c.claimId });
    expect(out.state).toBe('needs_human');
    // live is not honoured without everything auto-confirm needs: the decision runs as `off` (and alerts), never confirms
    expect(out.reasons).toContain('KILL_GLOBAL');
    expect(events()).toHaveLength(0);
  });

  it('FAIL CLOSED: going live is refused 409 AUTO_NOT_READY until the dedupe binding, bridge secret, brain URL and handle exist; the mode stays off', async () => {
    w = buildWorld({ dedupe: false });
    await expect(setAutoMode('live', 'ahmad', 'live for the test')).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTO_NOT_READY',
    });
    expect(await getAutoMode()).toBe('off');
    expect(
      h.alert.mock.calls.map(c => (c as unknown as [{ title: string }])[0].title).join()
    ).toMatch(/going live was refused/);
    // each missing piece blocks it on its own
    w = buildWorld();
    for (const key of ['INSTAPAY_BRIDGE_SECRET', 'BRAIN_BRIDGE_URL', 'EBDA_INSTAPAY_HANDLE']) {
      const saved = process.env[key];
      delete process.env[key];
      await expect(setAutoMode('live', 'ahmad', 'live for the test')).rejects.toMatchObject({
        code: 'AUTO_NOT_READY',
      });
      process.env[key] = saved;
    }
    // shadow and off need none of it, and live with all of it present works
    await setAutoMode('shadow', 'ahmad', 'shadow for the test');
    await setAutoMode('live', 'ahmad', 'live for the test');
    expect(await getAutoMode()).toBe('live');
  });

  it('a yearly first payment is over the cap and waits; after a clean human-confirmed payment a yearly one is automatic', async () => {
    const y1 = seedClaim(w, {
      interval: 'yearly',
      read: goodRead({ amountMinor: 50000, reference: '555444333222' }),
      reference: '555444333222',
    });
    expect(await decideAndActivate({ storeId: A, claimId: y1.claimId })).toMatchObject({
      state: 'needs_human',
      reasons: ['FIRST_PAYMENT_OVER_CAP'],
    });
    // a human-confirmed payment of this store makes it "clean"
    w.db
      .prepare(
        `INSERT INTO billing_events (id, store_id, type, amount_minor, provider, idempotency_key, status) VALUES ('h1', ?, 'manual_payment', 5000, 'manual', 'manual:instapay:111222333444', 'succeeded')`
      )
      .run(A);
    const y2 = seedClaim(w, {
      interval: 'yearly',
      read: goodRead({ amountMinor: 50000, reference: '777666555444' }),
      reference: '777666555444',
    });
    expect(await decideAndActivate({ storeId: A, claimId: y2.claimId })).toMatchObject({
      state: 'auto_confirmed',
      reasons: [],
    });
  });

  it('a ledger row the auto-confirm itself recorded, whose decision row never settled (a crash), does NOT make the store clean: the first-payment cap still holds', async () => {
    // the crash window: the ledger row exists (recordedBy = the auto actor) but no auto row carries its billingEventId yet
    w.db
      .prepare(
        `INSERT INTO billing_events (id, store_id, type, amount_minor, provider, idempotency_key, status, raw) VALUES ('s1', ?, 'manual_payment', 5000, 'manual', 'manual:instapay:111222333444', 'succeeded', '{"recordedBy":"system:auto-confirm"}')`
      )
      .run(A);
    const y = seedClaim(w, {
      interval: 'yearly',
      read: goodRead({ amountMinor: 50000, reference: '777666555444' }),
      reference: '777666555444',
    });
    expect(await decideAndActivate({ storeId: A, claimId: y.claimId })).toMatchObject({
      state: 'needs_human',
      reasons: ['FIRST_PAYMENT_OVER_CAP'],
    });
  });

  it('a one-piastre amount mismatch waits for a human and Ahmad is told at once', async () => {
    const c = seedClaim(w, { read: goodRead({ amountMinor: 5001 }) });
    expect(await decideAndActivate({ storeId: A, claimId: c.claimId })).toMatchObject({
      state: 'needs_human',
      reasons: ['AMOUNT_MISMATCH'],
    });
    expect(h.brain).toHaveBeenCalledWith('waiting', [
      expect.objectContaining({ reasons: ['AMOUNT_MISMATCH'] }),
    ]);
  });

  it('when recordManualPayment fails: the dedupe claim is released, the row is failed, the claim stays pending, a P1 is raised', async () => {
    const c = seedClaim(w);
    // the subscription changes under the payment: the D1 compare-and-set loses every time
    const spy = vi.spyOn(
      await import('../../apps/api/src/services/platform/billing-d1'),
      'commitManualPaymentD1'
    );
    spy.mockResolvedValue('conflict');
    const out = await decideAndActivate({ storeId: A, claimId: c.claimId });
    spy.mockRestore();
    expect(out.state).toBe('failed');
    expect(rows()[0]).toMatchObject({ state: 'failed' });
    expect(
      w.db.prepare('SELECT status FROM manual_payment_claims WHERE id = ?').get(c.claimId)
    ).toEqual({ status: 'pending' });
    expect(w.dd.prepare('SELECT COUNT(*) n FROM instapay_dedupe').get()).toEqual({ n: 0 });
    expect(h.alert).toHaveBeenCalled();
  });

  it('a claim that is not the quoted charge (price changed after it was filed) waits even when the receipt matches the new price', async () => {
    const c = seedClaim(w, { amountMinor: 4000 });
    expect(await decideAndActivate({ storeId: A, claimId: c.claimId })).toMatchObject({
      state: 'needs_human',
      reasons: ['AMOUNT_MISMATCH'],
    });
    expect(events()).toHaveLength(0);
  });

  it('when the ledger row IS recorded but the rest of the activation fails, the row is auto_confirmed (digest + revert) and the dedupe claim stays held', async () => {
    const c = seedClaim(w);
    h.storeUpdate.mockRejectedValue(new Error('store write down'));
    const out = await decideAndActivate({ storeId: A, claimId: c.claimId });
    h.storeUpdate.mockResolvedValue({});
    expect(out.state).toBe('auto_confirmed');
    expect(out.billingEventId).toBeTruthy();
    expect(events()).toHaveLength(1);
    expect(w.dd.prepare('SELECT COUNT(*) n FROM instapay_dedupe').get()).toEqual({ n: 2 });
    expect(h.alert).toHaveBeenCalled();
  });
});

/**
 * Opus review of #765: the take, the crash windows and the fail-closed readiness, on the D1-shaped world. The interleaves hook the D1
 * binding (the real SQL runs; the hook fires right before the claim take statement).
 */
describe('review fixes: the claim take, crashes after it, readiness', () => {
  const claimRow = (id: string) =>
    w.db
      .prepare(
        'SELECT status, reviewed_by, billing_event_id FROM manual_payment_claims WHERE id = ?'
      )
      .get(id) as { status: string; reviewed_by: string | null; billing_event_id: string | null };
  const dedupeRows = () =>
    (w.dd.prepare('SELECT COUNT(*) n FROM instapay_dedupe').get() as { n: number }).n;
  /** Run `hook` once, right before the claim take UPDATE reaches D1. */
  async function beforeTake(hook: () => void) {
    const { setCfBindings } = await import('../../apps/api/src/cf/bindings');
    const real = w.bindings.PLATFORM_DB as { prepare(sql: string): unknown };
    let fired = false;
    setCfBindings({
      ...w.bindings,
      PLATFORM_DB: {
        ...real,
        prepare: (sql: string) => {
          if (!fired && /^\s*UPDATE manual_payment_claims SET/i.test(sql)) {
            fired = true;
            hook();
          }
          return real.prepare(sql);
        },
      },
    } as never);
  }

  it('LOST TAKE, a person CONFIRMED the claim in the gap: nothing activates and the dedupe hold is KEPT', async () => {
    const c = seedClaim(w);
    await beforeTake(() =>
      w.db
        .prepare(
          "UPDATE manual_payment_claims SET status = 'confirmed', reviewed_by = 'a-person' WHERE id = ?"
        )
        .run(c.claimId)
    );
    const out = await decideAndActivate({ storeId: A, claimId: c.claimId });
    expect(out.state).toBe('needs_human');
    expect(events()).toHaveLength(0);
    expect(claimRow(c.claimId)).toMatchObject({ status: 'confirmed', reviewed_by: 'a-person' });
    expect(dedupeRows()).toBe(2); // a confirmed payment keeps its receipt unreusable
  });

  it('LOST TAKE, a person only took it (still pending): nothing activates and the hold is released', async () => {
    const c = seedClaim(w);
    await beforeTake(() =>
      w.db
        .prepare("UPDATE manual_payment_claims SET reviewed_by = 'a-person' WHERE id = ?")
        .run(c.claimId)
    );
    const out = await decideAndActivate({ storeId: A, claimId: c.claimId });
    expect(out.state).toBe('needs_human');
    expect(events()).toHaveLength(0);
    expect(claimRow(c.claimId)).toMatchObject({ status: 'pending', reviewed_by: 'a-person' });
    expect(dedupeRows()).toBe(0);
  });

  /** The state a crash leaves: the decision row stuck, the claim taken by the system, with or without the ledger row. */
  const crashState = (claimId: string) => {
    const old = Date.now() - 20 * 60_000;
    w.db
      .prepare(
        "UPDATE manual_payment_claims SET status = 'pending', reviewed_by = 'system:auto-confirm', billing_event_id = NULL WHERE id = ?"
      )
      .run(claimId);
    w.db
      .prepare(
        "UPDATE instapay_auto_confirmations SET state = 'pending_decision', billing_event_id = NULL, confirmed_at = NULL, created_at = ? WHERE claim_id = ?"
      )
      .run(old, claimId);
  };

  it('CRASH after the ledger commit, before the claim confirm: the sweep reads "paid" from the LEDGER row, confirms the claim and the row reaches the digest', async () => {
    const c = seedClaim(w);
    const done = await decideAndActivate({ storeId: A, claimId: c.claimId });
    expect(done.state).toBe('auto_confirmed');
    crashState(c.claimId); // ledger row + active subscription stay; the claim confirm "never happened"
    await sweepStuckAutoConfirmations(Date.now());
    expect(claimRow(c.claimId)).toMatchObject({ status: 'confirmed' });
    expect(rows()[0]).toMatchObject({
      state: 'auto_confirmed',
      billing_event_id: done.billingEventId,
    });
    expect(rows()[0].confirmed_at).toBeTruthy();
    expect(events()).toHaveLength(1);
  });

  it('CRASH before the ledger commit: the sweep hands the claim BACK (no stuck system:auto-confirm) and the row waits for a person', async () => {
    const c = seedClaim(w);
    // the ledger commit never happens (the same compare-and-set loss the failure test uses), then the process "dies" mid-decision
    const spy = vi.spyOn(
      await import('../../apps/api/src/services/platform/billing-d1'),
      'commitManualPaymentD1'
    );
    spy.mockResolvedValue('conflict');
    await decideAndActivate({ storeId: A, claimId: c.claimId });
    spy.mockRestore();
    expect(events()).toHaveLength(0);
    crashState(c.claimId);
    await sweepStuckAutoConfirmations(Date.now());
    expect(claimRow(c.claimId)).toMatchObject({ status: 'pending', reviewed_by: null });
    expect(rows()[0]).toMatchObject({ state: 'needs_human' });
  });

  it('a replay that finds a payment a PERSON recorded under the same reference hands the claim back before it waits', async () => {
    const c = seedClaim(w);
    const { recordManualPayment } =
      await import('../../apps/api/src/services/billing/account.service');
    await recordManualPayment({
      storeId: A,
      planCode: 'growth',
      interval: 'monthly',
      amountMinor: 5000,
      method: 'instapay',
      reference: c.reference,
      paidAt: new Date(),
      actorId: 'human-1',
      claimId: c.claimId,
      now: new Date(),
    });
    // the person's payment was voided and the claim reopened: the ledger key is still there
    w.db
      .prepare(
        "UPDATE manual_payment_claims SET status = 'pending', reviewed_by = NULL, billing_event_id = NULL WHERE id = ?"
      )
      .run(c.claimId);
    // the subscription has moved on since (the replay then does NOT repeat the claim half, so our take would stay on the claim)
    w.db.prepare("UPDATE store_subscriptions SET status = 'past_due' WHERE store_id = ?").run(A);
    const out = await decideAndActivate({ storeId: A, claimId: c.claimId });
    expect(out.state).toBe('needs_human');
    expect(events()).toHaveLength(1); // only the person's row
    expect(claimRow(c.claimId)).toMatchObject({ status: 'pending', reviewed_by: null });
  });

  it('FAIL CLOSED at decision time: live without the bridge secret, the brain URL or the handle confirms nothing and alerts', async () => {
    for (const key of ['INSTAPAY_BRIDGE_SECRET', 'BRAIN_BRIDGE_URL', 'EBDA_INSTAPAY_HANDLE']) {
      const saved = process.env[key];
      delete process.env[key];
      h.alert.mockClear();
      const ref = String(700000000000 + key.length);
      const c = seedClaim(w, { reference: ref, read: goodRead({ reference: ref }) });
      const out = await decideAndActivate({ storeId: A, claimId: c.claimId });
      process.env[key] = saved;
      expect(out.state, key).toBe('needs_human');
      expect(events(), key).toHaveLength(0);
      expect(
        h.alert.mock.calls.map(x => (x as unknown as [{ title: string }])[0].title).join(),
        key
      ).toMatch(/not configured/);
    }
  });
});
