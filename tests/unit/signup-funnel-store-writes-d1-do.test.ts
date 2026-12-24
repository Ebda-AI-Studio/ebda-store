/**
 * Signup funnel, store-write half (Ruling EBDA-FUNNEL-1..19), ported from tests/integration/signup-funnel.test.ts: InstaPay (no card),
 * manual payment on a card renewal, the HTTP super_admin gate, the store allowance (suspend / restore, over-limit), parent / child
 * billing and the Amelia comp migration. The billing models (subscription, ledger, claims, receipts, reminders) run on the PLATFORM D1
 * (real migrations on node:sqlite); the Store row is written exactly as production does for a Durable Object store: the D1 `stores`
 * directory row first, then the store's own StoreDO profile/config (one node:sqlite DO schema per store, tests/helpers/multi-store-do.ts).
 * Stores are created directly (a D1 directory row + a DO profile), as the card-half port does: provisioning is a store-create
 * concern covered by workers-test/merchant-signup.
 *
 * POST /stores gap (first store inactive on the Growth trial) is covered by tests/unit/store-service-do-native.test.ts ("a merchant first
 * store: inactive, Professional, on the Growth trial, in D1 + the DO") and the go-live card gate by signup-funnel-card-d1.test.ts.
 * The same-reference-on-another-store refusal of the RLS case is platform-manual-payment-d1.test.ts ("a reference store B already holds").
 *
 * Mutations (each turns the named test red, run by hand): subscription-billing.service lapseManualSubscription skip `downgradeToFree` -> "runs the whole InstaPay path" (#836 free-plan expectation); account.service drop the canceled-parent child downgrade -> "a parent that lapses to canceled takes its children off the paid plan"; account.service drop the child re-sync after payment -> the same test's restore step; account.service restoreFromBilling drop `billingSuspendedReason: reason` ->
 * "a super-admin suspension is never lifted"; suspendForBilling drop `status: 'active'` -> "an inactive (never live) store is not suspended";
 * suspendForBilling skip suspendCoveredChildren -> "the parent going unpaid suspends its children"; admin.routes manual-payment drop
 * `requireRole('super_admin')` -> "only a super_admin may record a manual payment (HTTP)".
 *
 * The "ebda_app strict RLS" case of the original has no production equivalent (the Worker has no Postgres role or RLS) and is
 * deleted: the same flows are exercised end to end without a bypass everywhere in this file.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// these cases run a deletion: the legal hold (LEGAL-STOP-1223) is lifted here; legal-stop.test.ts proves the hold
vi.mock('@api/config/store-deletion-hold', () => ({ storeDeletionHeld: () => false }));
import type { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

process.env.ENCRYPTION_KEY = '0'.repeat(64);
// Card paths are exercised explicitly; the product default is InstaPay-only.
process.env.BILLING_TRIAL_CARD_MODE = 'card_on_file';

const h = vi.hoisted(() => ({
  withStoreRepo: (_id: string, fn: () => unknown): unknown => fn(),
  currentStoreId: (): string | undefined => undefined,
  doStub: (_id: string): unknown => ({}),
  accounts: new Map<string, { role: string; email: string }>(),
}));

vi.mock('@ebda/database', async importOriginal => {
  const real = await importOriginal<typeof import('@ebda/database')>();
  // No tenant transaction exists on D1 or a DO: a scope is the store's repo scope with the routed client, as after the cutover.
  return {
    ...real,
    withStore: (id: string, fn: (tx: unknown) => unknown) =>
      h.withStoreRepo(id, () => fn(real.prisma)),
    withUser: (_u: string, fn: (tx: unknown) => unknown) => fn(real.prisma),
    runInTenantContext: (id: string | undefined, fn: () => unknown) =>
      id ? h.withStoreRepo(id, fn) : fn(),
    runInStoreScope: (id: string, fn: () => unknown) => h.withStoreRepo(id, fn),
    currentStoreId: () => h.currentStoreId(),
  };
});
vi.mock('@api/lib/store-backend', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeDo: (id: string) => h.doStub(id),
}));
vi.mock('@api/lib/identity-client', async importOriginal => ({
  ...(await importOriginal<object>()),
  getAccountState: async (id: string) => {
    const a = h.accounts.get(id);
    const state = { status: 'active', emailVerified: true, firstName: 'T', lastName: 'U' };
    return a ? { id, role: a.role, email: a.email, ...state } : null;
  },
  getAccountsBrief: async (ids: string[]) =>
    ids.flatMap(id => (h.accounts.has(id) ? [{ id, email: h.accounts.get(id)!.email }] : [])),
}));
vi.mock('@api/middleware/auth', async importOriginal => ({
  ...(await importOriginal<object>()),
  // identity comes from a header; authorize / rejectImpersonated stay real
  authenticate: (req: any, res: any, n: () => void) => {
    const id = String(req.headers['x-test-user']);
    const a = h.accounts.get(id);
    if (!a) return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED' } });
    req.user = { userId: id, email: a.email, role: a.role };
    n();
  },
}));
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_q: unknown, _s: unknown, n: () => void) => n(),
  requireRecentLogin: (_q: unknown, _s: unknown, n: () => void) => n(),
  assertRecentLogin: () => undefined,
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<object>()),
  auditLog: async () => undefined,
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => undefined) }));
/** Runs after going live has passed its last check and before it writes. */
const race = vi.hoisted(() => ({ afterChecks: null as (() => Promise<unknown>) | null }));
vi.mock('@api/services/store-opening', async importOriginal => {
  const real = await importOriginal<typeof import('../../apps/api/src/services/store-opening')>();
  return {
    ...real,
    assertDeliveryBeforeOpening: async (storeId: string) => {
      await real.assertDeliveryBeforeOpening(storeId);
      await race.afterChecks?.();
    },
  };
});

import { prisma } from '@ebda/database';
import {
  StubBillingProvider,
  STUB_WEBHOOK_SECRET,
  setBillingProviderForTests,
} from '../../apps/api/src/services/billing';
import {
  changePlan,
  renewSubscription,
  runBillingCycle,
  selectTrialPlan,
  startCardSetup,
  startCheckout,
  handleBillingWebhook,
  getSubscriptionBillingState,
} from '../../apps/api/src/services/billing/subscription-billing.service';
import { startSignupTrial } from '../../apps/api/src/services/billing/trial';
import {
  chooseInstapay,
  chooseInstapayPlan,
  enforceStoreAllowance,
  reconcileStoreAccess,
  recordManualPayment,
  restoreFromBilling,
  suspendForBilling,
} from '../../apps/api/src/services/billing/account.service';
import { runCompMigration } from '../../apps/api/src/services/billing/comp-migration';
import {
  findTrialMailCandidates,
  sendDueReminder,
  sendTrialMail,
} from '../../apps/api/src/services/billing/reminders.service';
import { assertStoreMayGoLive } from '../../apps/api/src/services/billing/go-live-gate';
import { addDays } from '../../apps/api/src/services/billing/period';
import { OnboardingService } from '../../apps/api/src/services/onboarding.service';
import { inngest } from '../../apps/api/src/lib/inngest/client';
import { billingRenewalDaily } from '../../apps/api/src/lib/inngest/functions/billing-renewal';
import { lifecycleEmails } from '../../apps/api/src/lib/inngest/functions/lifecycle-emails';
import { lifecycleTemplate } from '../../apps/api/src/services/email-templates/lifecycle';
import { subscriptionBillingTemplate } from '../../apps/api/src/services/email-templates/subscription-billing';
import { optOut } from '../../apps/api/src/services/lifecycle-emails.service';
import { planService } from '../../apps/api/src/services/plan.service';
import { changeStatusAsAdmin } from '../../apps/api/src/services/admin-store-status';
import { ShippingService } from '../../apps/api/src/services/shipping.service';
import { StoreService } from '../../apps/api/src/services/store.service';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../../apps/api/src/middleware/error-handler';
import adminRoutes from '../../apps/api/src/routes/admin.routes';
import { EmailService } from '../../apps/api/src/services/email.service';
import { socketService } from '../../apps/api/src/services/socket.service';
import {
  freshReference,
  mockPrivateStorage,
  resetModel,
  submitTestSubscriptionReceipt,
} from '../helpers/instapay-receipt-fixtures';
import { DoStores } from '../helpers/multi-store-do';
import {
  installPlatformD1,
  seedBillingCatalog,
  uninstallPlatformD1,
} from '../helpers/platform-d1-rig';
import { insertSqlite } from '../../packages/repo/test/diff-harness';

const worlds = new DoStores();
h.withStoreRepo = (id, fn) => worlds.withStoreRepo(id, fn);
h.currentStoreId = () => worlds.currentStoreId();
h.doStub = id => worlds.doStub(id);
let raw: DatabaseSync;
const stub = new StubBillingProvider();
const run = crypto.randomUUID().slice(0, 8);
let emailSpy: ReturnType<typeof vi.spyOn>;

const sub = (storeId: string) => prisma.storeSubscription.findUniqueOrThrow({ where: { storeId } });
const ledger = (storeId: string) =>
  prisma.billingEvent.findMany({ where: { storeId }, orderBy: { createdAt: 'asc' } });
/** The directory row (D1 `stores`): what billing decides on and what the access gate reads. */
const storeRow = (id: string) => {
  const r = raw
    .prepare('SELECT status, plan, billing_suspended_reason FROM stores WHERE id = ?')
    .get(id) as { status: string; plan: string; billing_suspended_reason: string | null };
  return { status: r.status, plan: r.plan, billingSuspendedReason: r.billing_suspended_reason };
};
const planPrice = async (code: string, interval: 'monthly' | 'yearly') => {
  const p = await prisma.plan.findUniqueOrThrow({ where: { code } });
  return interval === 'yearly' ? p.priceYearlyMinor! : p.priceMonthlyMinor!;
};

let storeSeq = 0;
/** A store for `ownerId`: a D1 directory row (older = lower `createdAt`) + a StoreDO with a profile and one enabled payment method. */
function mkStore(ownerId: string, tag: string, status = 'inactive'): string {
  storeSeq += 1;
  const id = crypto.randomUUID();
  const slug = `fn-${tag}-${run}-${storeSeq}`;
  raw
    .prepare(
      `INSERT INTO stores (id, name, slug, owner_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, `F ${tag}`, slug, ownerId, status, Date.now() - 1_000_000 + storeSeq * 1000);
  const w = worlds.add(id);
  w.seedProfile({ name: `F ${tag}`, slug, ownerId }, { status });
  insertSqlite(w.sqlite, 'PaymentConfig', [
    { id: crypto.randomUUID(), storeId: id, provider: 'cod', isEnabled: true },
  ]);
  return id;
}
function mkOwner(tag: string): { ownerId: string; email: string } {
  const ownerId = crypto.randomUUID();
  const email = `funnel-${tag}-${run}@test.local`;
  h.accounts.set(ownerId, { role: 'store_admin', email });
  return { ownerId, email };
}

/** A self-serve store on the signup trial, as onboarding creates it (free row, then the Growth trial with the chosen plan). */
async function trialStore(
  tag: string,
  choice: { planCode: string; interval: 'monthly' | 'yearly' } = {
    planCode: 'growth',
    interval: 'monthly',
  },
  owner = mkOwner(tag)
) {
  const storeId = mkStore(owner.ownerId, tag);
  await prisma.storeSubscription.create({ data: { storeId, planCode: 'free', status: 'active' } });
  await startSignupTrial(prisma, storeId, choice);
  return { storeId, ...owner };
}
/** An additional store of the same owner on the owner's (parent's) plan, inactive until it goes live. */
async function childStore(tag: string, owner: { ownerId: string }) {
  const storeId = mkStore(owner.ownerId, tag);
  await prisma.storeSubscription.create({ data: { storeId, planCode: 'free', status: 'active' } });
  return storeId;
}

beforeAll(() => {
  raw = installPlatformD1(['billing', 'access', 'platform', 'payments']);
  seedBillingCatalog(raw);
  setBillingProviderForTests(stub);
  process.env.EBDA_INSTAPAY_HANDLE = 'ebda@instapay';
});
beforeEach(() => {
  stub.reset();
  emailSpy = vi.spyOn(EmailService, 'sendSubscriptionBillingNotice').mockResolvedValue(undefined);
  vi.spyOn(EmailService, 'sendWelcome').mockResolvedValue(undefined as never);
  vi.spyOn(socketService, 'notifyStore').mockImplementation(() => undefined);
  mockPrivateStorage(); // the InstaPay receipt screenshot goes to an in-memory bucket
});
afterAll(() => {
  setBillingProviderForTests(null);
  resetModel();
  delete process.env.EBDA_INSTAPAY_HANDLE;
  uninstallPlatformD1();
});

const inStore = <T>(id: string, fn: () => Promise<T>) => worlds.withStoreRepo(id, fn);
const goLive = (id: string) =>
  inStore(id, async () => {
    // a store opens only with a delivery answer
    await ShippingService.setOneDeliveryPrice(id, 0);
    return OnboardingService.goLive(id);
  });
const DAY = 86_400_000;

async function saveCard(storeId: string, token = `tok_ok_${crypto.randomUUID().slice(0, 6)}`) {
  const { billingEventId } = await startCardSetup({ storeId, provider: stub });
  const { rawBody, headers } = StubBillingProvider.signedWebhook(
    {
      id: `evt_${billingEventId}_saved`,
      type: 'card.saved',
      merchantOrderId: billingEventId,
      chargeId: null,
      amountMinor: 0,
      token,
      last4: '4242',
      brand: 'visa',
    },
    STUB_WEBHOOK_SECRET
  );
  return handleBillingWebhook('stub', rawBody, headers);
}
const paid = (
  storeId: string,
  ownerId: string,
  ref: string,
  planCode = 'business',
  amount = 999000
) =>
  recordManualPayment({
    storeId,
    planCode,
    interval: 'monthly',
    amountMinor: amount,
    method: 'instapay',
    reference: ref,
    paidAt: new Date(),
    periodStart: new Date(),
    periodEnd: addDays(new Date(), 30),
    actorId: ownerId,
  });

describe('signup funnel: store writes (platform D1 + one StoreDO per store)', () => {
  describe('InstaPay: no card, reminders, overdue -> suspension -> manual payment restores', () => {
    it('runs the whole InstaPay path and every step is idempotent', async () => {
      const { storeId, ownerId } = await trialStore('insta', {
        planCode: 'growth',
        interval: 'monthly',
      });
      const chosen = await chooseInstapay(storeId);
      expect(chosen.paymentReference).toMatch(/^EBD-[A-Z0-9]{8}$/);
      expect((await chooseInstapay(storeId)).paymentReference).toBe(chosen.paymentReference);
      await expect(assertStoreMayGoLive(storeId)).resolves.toMatchObject({
        reason: 'trial_instapay',
      });
      await goLive(storeId);

      let s = await sub(storeId);
      const due = s.trialEndsAt!;
      // Reminders: d7 once even if the job runs twice; d3 later; nothing past the due day.
      expect(await sendDueReminder(s.id, addDays(due, -7))).toMatchObject({
        sent: true,
        kind: 'd7',
      });
      expect(await sendDueReminder(s.id, addDays(due, -7))).toMatchObject({
        sent: false,
        reason: 'already_sent',
      });
      expect(await sendDueReminder(s.id, addDays(due, -3))).toMatchObject({
        sent: true,
        kind: 'd3',
      });
      expect(await sendDueReminder(s.id, new Date(due.getTime() + 2 * DAY))).toMatchObject({
        sent: false,
      });
      expect(emailSpy).toHaveBeenCalledWith(
        storeId,
        expect.objectContaining({
          kind: 'payment_due',
          // no receipt was sent: the sentence "stays open while we check" stays in the text
          trial: {
            method: 'instapay',
            trialEndsAt: due,
            receipt: { waiting: false, keepsOpen: false },
          },
          method: 'instapay',
          instapayHandle: 'ebda@instapay',
          paymentReference: chosen.paymentReference,
        }),
        expect.anything()
      );

      // Due day: past_due, suspension scheduled at due + 3 days; no provider call.
      const only = { subscriptionIds: [s.id] };
      await runBillingCycle(new Date(due.getTime() + 60_000), stub, only);
      await runBillingCycle(new Date(due.getTime() + 120_000), stub, only);
      s = await sub(storeId);
      expect(s.status).toBe('past_due');
      expect(s.nextRetryAt!.getTime()).toBe(addDays(due, 3).getTime());
      expect(stub.chargeCalls).toHaveLength(0);
      expect(storeRow(storeId).status).toBe('active');

      // Grace over: suspended once (double run changes nothing more).
      const graceOver = new Date(addDays(due, 3).getTime() + 60_000);
      const c1 = await runBillingCycle(graceOver, stub, only);
      const c2 = await runBillingCycle(graceOver, stub, only);
      expect(c1.suspended).toBe(1);
      expect(c2.suspended).toBe(0);
      expect(storeRow(storeId)).toMatchObject({
        status: 'suspended',
        billingSuspendedReason: 'unpaid',
      });
      // #836: the lapse also ends the paid plan (it used to stay past_due on Growth forever), on both layers.
      expect(await sub(storeId)).toMatchObject({ status: 'canceled', planCode: 'free' });
      expect(storeRow(storeId).plan).toBe('free');
      expect(emailSpy).toHaveBeenCalledWith(
        storeId,
        expect.objectContaining({ kind: 'store_suspended' }),
        expect.anything()
      );

      // The merchant's receipt (screenshot + checked fields) alone activates nothing. It is sent after the pause here: sent
      // before, it keeps the store open (RECEIPT-KEEPS-SHOP-OPEN-1, workers-do/receipt-keeps-shop-open-d1.test.ts).
      const ipRef = freshReference();
      await chooseInstapayPlan({ storeId, planCode: 'growth', interval: 'monthly' });
      const { claim } = await submitTestSubscriptionReceipt(storeId, { reference: ipRef });
      expect(claim.status).toBe('pending');
      await expect(
        submitTestSubscriptionReceipt(storeId, { reference: ipRef })
      ).rejects.toMatchObject({
        code: 'DUPLICATE_REFERENCE',
      });
      expect((await sub(storeId)).status).toBe('canceled');
      expect(storeRow(storeId).status).toBe('suspended');

      // Super-admin confirms the claim: one ledger row, store back at once.
      const periodStart = new Date();
      const periodEnd = addDays(periodStart, 30);
      const input = {
        storeId,
        planCode: 'growth',
        interval: 'monthly' as const,
        amountMinor: await planPrice('growth', 'monthly'),
        method: 'instapay' as const,
        reference: ipRef,
        paidAt: new Date(),
        periodStart,
        periodEnd,
        actorId: ownerId,
        claimId: claim.id,
      };
      const rec = await recordManualPayment(input);
      expect(rec.duplicate).toBe(false);
      const rec2 = await recordManualPayment({
        ...input,
        reference: ` ${ipRef.slice(0, 4)} ${ipRef.slice(4)} `,
      });
      expect(rec2).toEqual({ duplicate: true, billingEventId: rec.billingEventId });
      expect((await ledger(storeId)).filter(r => r.type === 'manual_payment')).toHaveLength(1);
      expect(storeRow(storeId)).toMatchObject({
        status: 'active',
        billingSuspendedReason: null,
      });
      s = await sub(storeId);
      expect(s).toMatchObject({
        status: 'active',
        planCode: 'growth',
        billingMethod: 'instapay',
        dunningAttempts: 0,
      });
      expect(s.currentPeriodEnd!.getTime()).toBe(periodEnd.getTime());
      const claims = await prisma.manualPaymentClaim.findMany({ where: { storeId } });
      expect(claims[0]).toMatchObject({ status: 'confirmed', billingEventId: rec.billingEventId });

      // When that period ends it follows the normal manual path again (no card).
      await runBillingCycle(new Date(periodEnd.getTime() + 60_000), stub, only);
      expect((await sub(storeId)).status).toBe('past_due');
      expect(stub.chargeCalls).toHaveLength(0);
    });

    it('a manual payment on a store with a card on file renews by card when the period ends', async () => {
      const { storeId, ownerId } = await trialStore('manualcard', {
        planCode: 'basic',
        interval: 'monthly',
      });
      await saveCard(storeId);
      const periodStart = new Date();
      const periodEnd = addDays(periodStart, 30);
      await recordManualPayment({
        storeId,
        planCode: 'basic',
        interval: 'monthly',
        amountMinor: 149000,
        method: 'bank',
        reference: `BANK-${run}`,
        paidAt: new Date(),
        periodStart,
        periodEnd,
        actorId: ownerId,
      });
      expect((await sub(storeId)).billingMethod).toBe('card');
      const s = await sub(storeId);
      await renewSubscription(s.id, new Date(periodEnd.getTime() + 60_000), stub);
      expect(stub.chargeCalls).toHaveLength(1);
      expect(stub.chargeCalls[0].amountMinor).toBe(await planPrice('basic', 'monthly'));
    });

    it('only a super_admin may record a manual payment (HTTP)', async () => {
      const { storeId, ownerId } = await trialStore('httpauth');
      const app = express();
      app.use(express.json());
      app.use('/api/v1/admin', adminRoutes);
      app.use(errorHandler);
      const res = await request(app)
        .post(`/api/v1/admin/stores/${storeId}/manual-payment`)
        .set('x-test-user', ownerId)
        .send({
          planCode: 'growth',
          interval: 'monthly',
          amountMinor: 349000,
          method: 'instapay',
          reference: `HACK-${run}`,
          paidAt: new Date().toISOString(),
          periodStart: new Date().toISOString(),
          periodEnd: addDays(new Date(), 30).toISOString(),
        });
      expect(res.status).toBe(403);
      expect((await ledger(storeId)).filter(r => r.type === 'manual_payment')).toHaveLength(0);
    });
  });
});

describe('store allowance: downgrade/lapse suspends extra stores oldest-first-kept', () => {
  it('Business -> Growth suspends stores 2..n (read-only), back to Business restores them', async () => {
    const first = await trialStore('own1');
    await chooseInstapay(first.storeId);
    await recordManualPayment({
      storeId: first.storeId,
      planCode: 'business',
      interval: 'monthly',
      amountMinor: 999000,
      method: 'instapay',
      reference: `BIZ-${run}`,
      paidAt: new Date(),
      periodStart: new Date(),
      periodEnd: addDays(new Date(), 30),
      actorId: first.ownerId,
    });
    await goLive(first.storeId);
    const extra: string[] = [];
    for (const n of [2, 3]) {
      const childId = await childStore('child', first);
      extra.push(childId);
      await goLive(childId); // rides the oldest store's Business plan
    }
    for (const id of extra) expect(storeRow(id).status).toBe('active');

    await inStore(first.storeId, () =>
      planService.assignPlan(first.storeId, { planCode: 'growth' })
    );
    expect(storeRow(first.storeId).status).toBe('active');
    for (const id of extra) {
      expect(storeRow(id)).toMatchObject({
        status: 'suspended',
        billingSuspendedReason: 'over_store_limit',
      });
    }
    // A store beyond the allowance cannot go live again either.
    await expect(assertStoreMayGoLive(extra[0])).rejects.toMatchObject({
      code: 'STORE_LIMIT_REACHED',
    });
    // Idempotent: enforcing again changes nothing.
    expect(await enforceStoreAllowance(first.ownerId)).toEqual({ suspended: [], restored: [] });

    await inStore(first.storeId, () =>
      planService.assignPlan(first.storeId, { planCode: 'business' })
    );
    for (const id of extra) {
      expect(storeRow(id)).toMatchObject({
        status: 'active',
        billingSuspendedReason: null,
      });
    }
  });

  it('a suspension that lands between the checks and the write is not undone by going live', async () => {
    const send = vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] });
    const { storeId } = await trialStore('goliverace');
    const adminId = crypto.randomUUID();
    h.accounts.set(adminId, { role: 'super_admin', email: `admin-${adminId}@test.local` });
    await chooseInstapay(storeId);
    race.afterChecks = async () => {
      race.afterChecks = null;
      await changeStatusAsAdmin({
        storeId,
        status: 'suspended',
        reason: 'a test suspension',
        actor: { userId: adminId },
      });
    };
    await expect(goLive(storeId)).rejects.toMatchObject({
      statusCode: 403,
      code: 'STORE_SUSPENDED',
    });
    expect(race.afterChecks).toBeNull();
    expect(storeRow(storeId).status).toBe('suspended');
    expect(send.mock.calls.flatMap(([e]) => e).filter(e => e.name === 'store/went-live')).toEqual(
      []
    );
    send.mockRestore();
  });

  it('a second press finishes an opening whose store object write failed', async () => {
    const send = vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] });
    const { storeId } = await trialStore('goliveretry');
    await chooseInstapay(storeId);
    const real = h.doStub;
    race.afterChecks = async () => {
      race.afterChecks = null;
      h.doStub = id =>
        new Proxy(real(id) as object, {
          get(target, key) {
            if (key === 'applySettings')
              return async () => {
                h.doStub = real;
                throw new Error('store object write failed');
              };
            const value = Reflect.get(target, key) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
    };
    const announced = () =>
      send.mock.calls.flatMap(([e]) => e).filter(e => e.name === 'store/went-live');
    await expect(goLive(storeId)).rejects.toThrow('store object write failed');
    expect(announced()).toEqual([]);
    await expect(goLive(storeId)).resolves.toMatchObject({ status: 'active' });
    expect(storeRow(storeId).status).toBe('active');
    expect((await inStore(storeId, () => OnboardingService.goLive(storeId))).status).toBe('active');
    expect(announced()).toHaveLength(1);
    send.mockRestore();
  });

  it('opening a store starts the mails to its owner: not when it is made, once when it opens, not again after a pause', async () => {
    const send = vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] });
    const started = () =>
      send.mock.calls.flatMap(([e]) => e).filter(e => e.name === 'store/went-live');
    const { storeId } = await trialStore('wentlive');
    await chooseInstapay(storeId);
    expect(started()).toEqual([]);
    await goLive(storeId);
    await goLive(storeId); // already open
    await suspendForBilling(storeId, 'unpaid');
    await restoreFromBilling(storeId, 'unpaid');
    expect(started()).toEqual([
      {
        id: `went-live-${storeId}`,
        name: 'store/went-live',
        data: { storeId, liveAt: expect.any(String) },
      },
    ]);
    send.mockRestore();
  });

  it.each(['PATCH /stores/:id/status', 'PATCH /admin/stores/:id/status', 'PUT /admin/stores/:id'])(
    'a super admin who opens a store starts them too, once, and lifting a suspension does not: %s',
    async way => {
      const send = vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] });
      const started = () =>
        send.mock.calls.flatMap(([e]) => e).filter(e => e.name === 'store/went-live');
      const owner = mkOwner(`byadmin${way.length}`);
      const storeId = await childStore('byadmin', owner); // no trial, as a store made by a super admin
      const adminId = crypto.randomUUID();
      h.accounts.set(adminId, { role: 'super_admin', email: `admin-${adminId}@test.local` });
      const app = express();
      app.use(express.json());
      app.use('/api/v1/admin', adminRoutes);
      app.use(errorHandler);
      const set = (status: 'active' | 'suspended') =>
        inStore(storeId, async () => {
          if (way.startsWith('PATCH /stores')) return StoreService.setStatus(storeId, status);
          if (way.startsWith('PATCH /admin'))
            return changeStatusAsAdmin({
              storeId,
              status,
              reason: 'a test suspension',
              actor: { userId: adminId },
            });
          const res = await request(app)
            .put(`/api/v1/admin/stores/${storeId}`)
            .set('x-test-user', adminId)
            .send(status === 'suspended' ? { status, reason: 'a test suspension' } : { status });
          expect(res.status, JSON.stringify(res.body)).toBe(200);
        });
      await inStore(storeId, () => ShippingService.setOneDeliveryPrice(storeId, 0));
      expect(started()).toEqual([]);
      await set('active');
      expect(storeRow(storeId).status).toBe('active');
      await set('active'); // already open
      await set('suspended');
      await set('active');
      expect(started()).toEqual([
        {
          id: `went-live-${storeId}`,
          name: 'store/went-live',
          data: { storeId, liveAt: expect.any(String) },
        },
      ]);
      send.mockRestore();
    }
  );

  it('the trial mail: every store in its trial, opened or not, once, in the day that starts 4 days before the end', async () => {
    const mail = vi.spyOn(EmailService, 'sendLifecycleEmail').mockResolvedValue(undefined);
    const closed = await trialStore('recapclosed');
    const s = await sub(closed.storeId);
    const end = s.trialEndsAt!;
    const inWindow = async (daysBefore: number) =>
      (await findTrialMailCandidates(addDays(end, -daysBefore))).includes(s.id);
    expect(await inWindow(4.01)).toBe(false);
    expect(await inWindow(4)).toBe(true);
    expect(await inWindow(3.01)).toBe(true);
    expect(await inWindow(3)).toBe(false); // the 3-day reminder
    const now = addDays(end, -4);
    const send = () => inStore(closed.storeId, () => sendTrialMail(s.id, now));
    expect(storeRow(closed.storeId).status).toBe('inactive');
    expect(await send()).toBe('sent');
    expect(await send()).toBe('duplicate');
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail.mock.calls[0]![0]).toMatchObject({
      kind: 'trial_recap',
      to: closed.email,
      closed: true,
      daysLeft: 4,
    });
    const child = await childStore('recapchild', closed);
    expect(await inStore(child, async () => sendTrialMail((await sub(child)).id, now))).toBe(
      'child_store'
    );
    mail.mockRestore();
  });

  it('a billing suspension is written to the D1 directory row AND to the store DO (the single writer, in order)', async () => {
    const { storeId } = await trialStore('both');
    await chooseInstapay(storeId);
    await goLive(storeId);
    expect(await suspendForBilling(storeId, 'unpaid')).toBe(true);
    expect(await suspendForBilling(storeId, 'unpaid')).toBe(false); // a second run changes nothing
    expect(storeRow(storeId)).toMatchObject({
      status: 'suspended',
      billingSuspendedReason: 'unpaid',
    });
    const doStatus = worlds.get(storeId).rows('SELECT status FROM store_profile')[0];
    expect(doStatus.status).toBe('suspended');
    expect(await restoreFromBilling(storeId, 'unpaid')).toBe(true);
    expect(storeRow(storeId)).toMatchObject({ status: 'active', billingSuspendedReason: null });
    expect(worlds.get(storeId).rows('SELECT status FROM store_profile')[0].status).toBe('active');
  });

  it('a super-admin suspension is never lifted by billing', async () => {
    const { storeId } = await trialStore('opsusp');
    await chooseInstapay(storeId);
    await goLive(storeId);
    await inStore(storeId, () => StoreService.setStatus(storeId, 'suspended')); // operator, reason NULL
    expect(await restoreFromBilling(storeId, 'unpaid')).toBe(false);
    expect(await restoreFromBilling(storeId, 'over_store_limit')).toBe(false);
    await reconcileStoreAccess(storeId);
    expect(storeRow(storeId)).toMatchObject({
      status: 'suspended',
      billingSuspendedReason: null,
    });
  });

  it('an inactive (never live) store is not suspended by billing', async () => {
    const { storeId } = await trialStore('inactive');
    expect(await suspendForBilling(storeId, 'unpaid')).toBe(false);
    expect(storeRow(storeId)).toMatchObject({
      status: 'inactive',
      billingSuspendedReason: null,
    });
  });
});

describe('parent / child store billing (R-EBDA-PRICING-6, EBDA-FUNNEL-18)', () => {
  async function businessFamily(tag: string) {
    const first = await trialStore(tag);
    await chooseInstapay(first.storeId);
    await recordManualPayment({
      storeId: first.storeId,
      planCode: 'business',
      interval: 'monthly',
      amountMinor: 999000,
      method: 'instapay',
      reference: `PC-${tag}-${run}`,
      paidAt: new Date(),
      periodStart: new Date(),
      periodEnd: addDays(new Date(), 30),
      actorId: first.ownerId,
    });
    await goLive(first.storeId);
    const childId = await childStore('child', first);
    await goLive(childId); // rides the parent's Business plan
    return { parent: first, childId };
  }

  it('a child inside the allowance is never asked to pay: every money-in path refuses it', async () => {
    const { parent, childId } = await businessFamily('pcpay');
    const refused = {
      code: 'PAY_ON_PARENT_STORE',
      details: { parentStoreId: parent.storeId, included: true },
    };
    await expect(chooseInstapay(childId)).rejects.toMatchObject(refused);
    await expect(
      changePlan({ storeId: childId, planCode: 'growth', provider: stub })
    ).rejects.toMatchObject(refused);
    await expect(
      selectTrialPlan({ storeId: childId, planCode: 'basic', interval: 'monthly' })
    ).rejects.toMatchObject(refused);
    await expect(
      startCheckout({ storeId: childId, planCode: 'growth', provider: stub })
    ).rejects.toMatchObject(refused);
    await expect(startCardSetup({ storeId: childId, provider: stub })).rejects.toMatchObject(
      refused
    );
    await expect(
      recordManualPayment({
        storeId: childId,
        planCode: 'business',
        interval: 'monthly',
        amountMinor: 999000,
        method: 'instapay',
        reference: `PC-child-${run}`,
        paidAt: new Date(),
        periodStart: new Date(),
        periodEnd: addDays(new Date(), 30),
        actorId: parent.ownerId,
      })
    ).rejects.toMatchObject(refused);
    expect((await ledger(childId)).filter(r => r.type !== 'plan_change')).toHaveLength(0);
    // The parent itself is still payable.
    await expect(chooseInstapay(parent.storeId)).resolves.toBeDefined();
  });

  it('the renewal cycle never charges a child, even a due one (fail closed, idempotent)', async () => {
    const { childId } = await businessFamily('pcrenew');
    await prisma.storeSubscription.update({
      where: { storeId: childId },
      data: {
        status: 'active',
        billingMethod: 'instapay',
        currentPeriodStart: addDays(new Date(), -31),
        currentPeriodEnd: addDays(new Date(), -1),
      },
    });
    const s = await sub(childId);
    for (let i = 0; i < 2; i++) {
      expect(await renewSubscription(s.id, new Date(), stub)).toEqual({
        action: 'skipped',
        reason: 'child_store',
      });
    }
    expect(await sub(childId)).toMatchObject({ status: 'active' });
    expect(stub.chargeCalls.filter(c => c.amountMinor === 999000)).toHaveLength(0);
    expect((await ledger(childId)).filter(r => r.type === 'renewal')).toHaveLength(0);
  });

  it('a child gets no payment reminder, and its stale row is healed to the parent plan', async () => {
    const { parent, childId } = await businessFamily('pcremind');
    await prisma.storeSubscription.update({
      where: { storeId: childId },
      data: {
        planCode: 'basic',
        status: 'trialing',
        trialEndsAt: addDays(new Date(), 2),
        billingMethod: 'instapay',
      },
    });
    const s = await sub(childId);
    expect(await sendDueReminder(s.id, new Date())).toEqual({
      sent: false,
      reason: 'child_store',
    });
    await reconcileStoreAccess(parent.storeId);
    expect(await sub(childId)).toMatchObject({
      planCode: 'business',
      status: 'active',
      billingMethod: null,
      trialEndsAt: null,
      currentPeriodEnd: null,
    });
    // Running it again changes nothing (idempotent).
    await reconcileStoreAccess(parent.storeId);
    expect((await sub(childId)).planCode).toBe('business');
  });

  it('the parent going unpaid suspends its children; its payment restores them', async () => {
    const { parent, childId } = await businessFamily('pcunpaid');
    expect(await suspendForBilling(parent.storeId, 'unpaid')).toBe(true);
    expect(storeRow(childId)).toMatchObject({
      status: 'suspended',
      billingSuspendedReason: 'unpaid',
    });
    await recordManualPayment({
      storeId: parent.storeId,
      planCode: 'business',
      interval: 'monthly',
      amountMinor: 999000,
      method: 'instapay',
      reference: `PC-unpaid2-${run}`,
      paidAt: new Date(),
      periodStart: new Date(),
      periodEnd: addDays(new Date(), 30),
      actorId: parent.ownerId,
    });
    expect(storeRow(parent.storeId)).toMatchObject({ status: 'active' });
    expect(storeRow(childId)).toMatchObject({
      status: 'active',
      billingSuspendedReason: null,
    });
  });

  it('a parent that lapses to canceled takes its children off the paid plan; its payment puts them back (#836)', async () => {
    const { parent, childId } = await businessFamily('pclapsefree');
    // a child inside the parent's allowance mirrors the parent plan once access is reconciled
    await reconcileStoreAccess(parent.storeId);
    expect((await sub(childId)).planCode).toBe('business');
    // the end state of a lapse (InstaPay grace over / card dunning): parent canceled on free
    await prisma.storeSubscription.update({
      where: { storeId: parent.storeId },
      data: { planCode: 'free', status: 'canceled' },
    });
    await reconcileStoreAccess(parent.storeId);
    expect(await sub(childId)).toMatchObject({ planCode: 'free', status: 'canceled' });
    await recordManualPayment({
      storeId: parent.storeId,
      planCode: 'business',
      interval: 'monthly',
      amountMinor: 999000,
      method: 'instapay',
      reference: `PC-lapsefree2-${run}`,
      paidAt: new Date(),
      periodStart: new Date(),
      periodEnd: addDays(new Date(), 30),
      actorId: parent.ownerId,
    });
    expect(await sub(childId)).toMatchObject({ planCode: 'business', status: 'active' });
  });

  it('the billing parent cannot be hard-deleted while the owner has other stores', async () => {
    const { parent } = await businessFamily('pcdelete');
    await expect(
      inStore(parent.storeId, () => StoreService.delete(parent.storeId))
    ).rejects.toMatchObject({
      code: 'STORE_IS_BILLING_PARENT',
    });
  });

  it('when the parent lapses to a one-store plan, the child is suspended and pays nothing', async () => {
    const { parent, childId } = await businessFamily('pclapse');
    await inStore(parent.storeId, () =>
      planService.assignPlan(parent.storeId, { planCode: 'growth' })
    );
    expect(storeRow(childId)).toMatchObject({
      status: 'suspended',
      billingSuspendedReason: 'over_store_limit',
    });
    await expect(chooseInstapay(childId)).rejects.toMatchObject({
      code: 'PAY_ON_PARENT_STORE',
      details: { included: false },
    });
  });
});

describe('Amelia comp migration (EBDA-FUNNEL-19)', () => {
  it('dry run writes nothing; apply moves comped to Growth by InstaPay once; a second run is a no-op', async () => {
    const { storeId } = await trialStore('comp');
    await inStore(storeId, () => planService.assignPlan(storeId, { planCode: 'comped' }));
    const coveredUntil = addDays(new Date(), 30);
    const before = await sub(storeId);
    expect(before).toMatchObject({ planCode: 'comped', status: 'comped' });

    const dry = await runCompMigration({ storeId, coveredUntil }, { apply: false });
    expect(dry).toMatchObject({ applied: false, plan: { action: 'migrate' } });
    expect(dry.listPriceMinor).toBe(await planPrice('growth', 'monthly'));
    expect(await sub(storeId)).toMatchObject({ planCode: 'comped', status: 'comped' });

    const done = await runCompMigration({ storeId, coveredUntil }, { apply: true });
    expect(done.applied).toBe(true);
    const after = await sub(storeId);
    expect(after).toMatchObject({
      planCode: 'growth',
      status: 'active',
      billingMethod: 'instapay',
    });
    expect(after.currentPeriodEnd?.getTime()).toBe(coveredUntil.getTime());
    expect(after.paymentReference).toMatch(/^EBD-/);
    expect(storeRow(storeId).plan).toBe('professional');
    expect((await ledger(storeId)).filter(r => r.type === 'manual_payment')).toHaveLength(0);

    const again = await runCompMigration({ storeId, coveredUntil }, { apply: true });
    expect(again).toMatchObject({ applied: false, plan: { action: 'noop' } });
    expect((await sub(storeId)).paymentReference).toBe(after.paymentReference);
  });

  it('refuses a comped CHILD store (it would sit unbilled and keep getting reminders)', async () => {
    const first = await trialStore('compchild');
    const childId = await childStore('child', first);
    await prisma.storeSubscription.update({
      where: { storeId: childId },
      data: { planCode: 'comped', status: 'comped' },
    });
    const res = await runCompMigration(
      { storeId: childId, coveredUntil: addDays(new Date(), 30) },
      { apply: true }
    );
    expect(res).toMatchObject({
      applied: false,
      plan: { action: 'refuse', reason: 'child_store' },
    });
  });

  it('refuses a store that is not comped (never resets a paying store)', async () => {
    const { storeId } = await trialStore('compno');
    const r = await runCompMigration(
      { storeId, coveredUntil: addDays(new Date(), 30) },
      { apply: true }
    );
    expect(r).toMatchObject({ applied: false, plan: { action: 'refuse', reason: 'not_comped' } });
    expect((await sub(storeId)).status).toBe('trialing');
  });
});

describe('InstaPay-only default (BILLING_TRIAL_CARD_MODE unset)', () => {
  it('refuses card setup and card checkout; the InstaPay path still goes live', async () => {
    const prev = process.env.BILLING_TRIAL_CARD_MODE;
    delete process.env.BILLING_TRIAL_CARD_MODE;
    try {
      const { storeId } = await trialStore('instaonly');
      await expect(startCardSetup({ storeId, provider: stub })).rejects.toMatchObject({
        code: 'CARD_SETUP_UNAVAILABLE',
      });
      await expect(
        startCheckout({ storeId, planCode: 'growth', provider: stub })
      ).rejects.toMatchObject({ code: 'CARD_BILLING_DISABLED' });
      expect((await getSubscriptionBillingState(storeId)).trialCardMode).toBe('pay_at_trial_end');
      await chooseInstapay(storeId);
      await expect(assertStoreMayGoLive(storeId)).resolves.toMatchObject({
        reason: 'trial_instapay',
      });
      expect(stub.cardSetupCalls).toHaveLength(0);
      expect(stub.checkoutCalls).toHaveLength(0);
    } finally {
      process.env.BILLING_TRIAL_CARD_MODE = prev;
    }
  });
});

/**
 * Every timed mail to an owner, day by day, from the two real job bodies (setup series, daily billing run at 04:00 UTC) with a clock
 * that moves by the hour. The series runs as a Workflow does: again from the start on each wake, finished steps remembered.
 */
describe('the mails to the owner, day by day', () => {
  const START = Date.parse('2027-03-01T10:00:00.000Z');
  type Job = { handler: (ctx: unknown) => Promise<unknown> };
  const ASLEEP = new Error('asleep');
  const sent: Array<{ storeId: string; day: number; kind: string; subject: string }> = [];
  const note = (storeId: string, kind: string, subject: string) =>
    sent.push({
      storeId,
      day: Math.round((dayOf(Date.now()) - dayOf(START)) / DAY),
      kind,
      subject,
    });
  const dayOf = (at: number) => Math.floor(at / DAY) * DAY;
  const byDay = (storeId: string) =>
    sent.filter(m => m.storeId === storeId).map(m => `${m.day} ${m.kind}`);

  beforeEach(() => {
    sent.length = 0;
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] });
    vi.spyOn(EmailService, 'sendLifecycleEmail').mockImplementation(async (d, lang) => {
      const storeId = d.links.dashboard.split('/').pop()!;
      note(storeId, d.kind, lifecycleTemplate.subject(d, lang ?? 'ar'));
    });
    emailSpy.mockImplementation((async (
      storeId: string,
      d: Parameters<typeof EmailService.sendSubscriptionBillingNotice>[1]
    ) => {
      const way = d.trial ? ` (trial, ${d.trial.method})` : '';
      note(storeId, `${d.kind}${way}`, subscriptionBillingTemplate.subject.en(d));
    }) as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // the rig finds a store's own database only inside that store's scope
  const plainStep = {
    run: async (id: string, fn: () => Promise<unknown>) => {
      const row = raw
        .prepare('SELECT store_id FROM store_subscriptions WHERE id = ?')
        .get(id.replace('trial-mail-', '')) as { store_id: string } | undefined;
      return row ? inStore(row.store_id, fn) : fn();
    },
  };
  const dailyRun = () =>
    (billingRenewalDaily as unknown as Job).handler({ event: {}, step: plainStep });
  function series(storeId: string) {
    const done = new Map<string, unknown>();
    const event = { data: { storeId, liveAt: new Date().toISOString() } };
    const step = {
      run: async (id: string, fn: () => unknown) => {
        if (!done.has(id)) done.set(id, await fn());
        return done.get(id);
      },
      sleepUntil: async (_id: string, at: Date) => {
        if (at.getTime() > Date.now()) throw ASLEEP;
      },
    };
    return () =>
      (lifecycleEmails as unknown as Job).handler({ event, step }).catch((err: unknown) => {
        if (err !== ASLEEP) throw err;
      });
  }
  async function live(days: number, wakes: Array<() => Promise<unknown>>) {
    for (let at = START; at <= START + days * DAY; at += DAY / 24) {
      vi.setSystemTime(at);
      if (new Date(at).getUTCHours() === 4) await dailyRun();
      for (const wake of wakes) await wake();
    }
  }
  const SETUP = ['1 add_products', '3 payment_shipping', '5 test_order', '7 share_link'];
  const REMINDERS = (way: string) => [8, 12, 14].map(d => `${d} payment_due (trial, ${way})`);

  it('a normal shop, a shop we made, one without a way to pay and one that unsubscribed', async () => {
    const normal = await trialStore('daynormal');
    await chooseInstapay(normal.storeId);
    await goLive(normal.storeId);
    const unsubscribed = await trialStore('dayoptout');
    await chooseInstapay(unsubscribed.storeId);
    await goLive(unsubscribed.storeId);
    await optOut(unsubscribed.storeId);
    const noWay = await trialStore('daynoway'); // never opened, nothing chosen
    const made = await childStore('daymade', mkOwner('daymade'));
    await inStore(made, async () => {
      await ShippingService.setOneDeliveryPrice(made, 0);
      await StoreService.setStatus(made, 'active');
    });
    await live(15, [normal.storeId, unsubscribed.storeId, made].map(series));

    const [d7, d3, d1] = REMINDERS('instapay');
    expect(byDay(normal.storeId)).toEqual([
      ...SETUP,
      d7,
      '11 trial_recap',
      d3,
      d1,
      '15 grace_started',
    ]);
    expect(byDay(made)).toEqual(SETUP);
    expect(byDay(unsubscribed.storeId)).toEqual([d7, d3, d1, '15 grace_started']);
    const [n7, n3, n1] = REMINDERS('none');
    expect(byDay(noWay.storeId)).toEqual([n7, '11 trial_recap', n3, n1, '15 downgraded']);
    // the trial ends on day 14: the words count in days of the calendar
    const subjects = sent.filter(m => m.storeId === normal.storeId).map(m => m.subject);
    expect(subjects.slice(4, 8)).toEqual([
      expect.stringContaining('your trial ends in 6 days'),
      'فاضل 3 أيام على نهاية التجربة',
      expect.stringContaining('your trial ends in 2 days'),
      expect.stringContaining('your trial ends today'),
    ]);
  }, 120_000);

  // Meeting point with RECEIPT-KEEPS-SHOP-OPEN-1 / RECEIPT-THEN-CANCEL-1: real claims and receipts in D1, the two real jobs.
  it('an InstaPay receipt that waits for us: no mail asks for money or says nothing is due; rejected: the next reminder comes', async () => {
    const shop = async (tag: string) => {
      const { storeId } = await trialStore(tag);
      await chooseInstapay(storeId);
      await goLive(storeId);
      return storeId;
    };
    const receipt = async (storeId: string) => {
      const claim = await prisma.manualPaymentClaim.create({
        data: {
          storeId,
          planCode: 'growth',
          billingInterval: 'monthly',
          amountMinor: 100,
          method: 'instapay',
          paymentReference: 'EB-1',
          payerReference: `ref-${storeId}`,
        },
      });
      await prisma.instapayReceipt.create({
        data: {
          storeId,
          kind: 'subscription',
          claimId: claim.id,
          storageKey: claim.id,
          mimeType: 'image/png',
          sizeBytes: 10,
          sha256: claim.id,
          status: 'submitted',
          referenceKey: `ref-${storeId}`,
        },
      });
      return claim.id;
    };
    const waits = await shop('rcwaits');
    const cancelled = await shop('rccancel');
    const rejected = await shop('rcreject');
    const claims: Record<string, string> = {};
    const onDay = (day: number, fn: () => Promise<unknown>) => {
      let done = false;
      return async () => {
        if (done || Date.now() < START + day * DAY) return;
        done = true;
        await fn();
      };
    };
    await live(16, [
      onDay(9, async () => {
        for (const id of [waits, cancelled, rejected]) claims[id] = await receipt(id);
        await prisma.storeSubscription.update({
          where: { storeId: cancelled },
          data: { cancelAtPeriodEnd: true, cancelRequestedAt: new Date() },
        });
      }),
      // after the day of the trial mail, before the 3-day reminder
      onDay(11, () =>
        prisma.manualPaymentClaim.update({
          where: { id: claims[rejected]! },
          data: { status: 'rejected', reviewedAt: new Date() },
        })
      ),
    ]);
    const [d7, d3, d1] = REMINDERS('instapay');
    expect(byDay(waits)).toEqual([d7]);
    expect(byDay(cancelled)).toEqual([d7]);
    expect(byDay(rejected)).toEqual([d7, d3, d1, '15 grace_started']);
  }, 120_000);

  it('the first day after the deploy: shops that exist already get only what is still ahead', async () => {
    const shop = async (tag: string, endsInDays: number, remindersSent: string[] = []) => {
      const { storeId } = await trialStore(tag);
      await chooseInstapay(storeId);
      await goLive(storeId);
      const trialEndsAt = new Date(START + endsInDays * DAY);
      const s = await prisma.storeSubscription.update({
        where: { storeId },
        data: { trialEndsAt, currentPeriodEnd: trialEndsAt },
      });
      for (const kind of remindersSent)
        await prisma.billingReminder.create({
          data: { storeId, subscriptionId: s.id, dueAt: trialEndsAt, kind },
        });
      // what the old job left behind
      await prisma.storeLifecycleEmail.create({
        data: { storeId, kind: 'add_products', status: 'skipped', reason: 'store_not_active' },
      });
      return storeId;
    };
    const early = await shop('depearly', 10);
    const fourLeft = await shop('depfour', 4.25, ['d7']);
    const twoLeft = await shop('deptwo', 2.5, ['d7', 'd3']);
    const made = mkStore(mkOwner('depmade').ownerId, 'depmade', 'active');
    await prisma.storeSubscription.create({
      data: { storeId: made, planCode: 'free', status: 'active' },
    });
    await live(1, []); // they opened before: no opening is announced, so no series starts
    expect(byDay(early)).toEqual([]);
    expect(byDay(fourLeft)).toEqual(['1 trial_recap']);
    expect(byDay(twoLeft)).toEqual([]);
    expect(byDay(made)).toEqual([]);
  }, 60_000);
});
