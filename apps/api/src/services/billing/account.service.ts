/**
 * Account-level billing state (signup funnel + pricing gaps, Rulings
 * EBDA-FUNNEL-8..13):
 *
 *  - Store allowance: the OLDEST live store's plan governs how many stores an
 *    owner may run (it is the billing parent; R-EBDA-PRICING-6). Stores beyond
 *    the allowance are suspended oldest-first-kept (`over_store_limit`) and
 *    restored automatically when the allowance grows again.
 *  - Billing suspension: `stores.status = suspended` + `billing_suspended_reason`.
 *    Only the billing reason is ever lifted automatically; the platform's own
 *    hold is separate and stays (services/store-holds.ts writes both).
 *  - Manual payments (InstaPay / bank / cash): a super-admin records the money
 *    and activates the period in ONE transaction, idempotent on the payer's
 *    reference. A merchant's "I paid" claim never activates anything by itself.
 */
import { restoreRevokedGrants, revokeGrantsForEvent } from './grants.service';
import crypto from 'crypto';
import { prisma, withStore, withUser, acrossStores, type Prisma } from '@ebda/database';
import { CLEAR_PENDING_PLAN_CHANGE } from './pending-change';
import { restoreDataFrom, snapshotSubscription, unchangedSincePayment } from './payment-snapshot';
import { AppError } from '../../middleware/error-handler';
import { auditLog } from '../../middleware/security';
import logger from '../../lib/logger';
import { getEntitlements } from '../plan-entitlements';
import { bustStoreCaches, bustStoreCachesById } from '../store.service';
import { featureService } from '../feature.service';
import {
  FREE_PLAN_CODE,
  INSTAPAY_GRACE_DAYS,
  addDays,
  isGrantedPlan,
  isInterval,
  intervalOfPeriod,
  priceFor,
  type BillingInterval,
  intervalsCovered,
} from './period';
import { MAX_PAID_WAITING_DAYS, manualPeriodFor, paymentDueAt } from './manual-period';
import { normalizeInstapayReference, type InstapayReceiptFields } from '@ebda/shared';
import {
  InstapayReceiptService,
  sniffReceiptMime,
  toReceiptView,
} from '../payment-providers/instapay-receipt.service';
import { StorageService } from '../storage.service';
// Cycle-safe: billing-notify imports this module too; both only call each other at run time.
import { runBillingEffects } from './billing-notify';
import { getEntityStoreId, lookupStore } from '../../lib/definer';
import { withSavepoint } from '../../lib/savepoint';
import {
  cancellationAfterRejection,
  loadPayablePlan,
  paidForCurrentPeriod,
  planCatalogue,
} from './subscription-billing.service';
import { periodStartFor, quoteManualPlanChange, type ManualPlanChangeQuote } from './proration';
import { instapayHandle, instapayMobile, instapayPayees, instapayQrUrl } from './manual-config';
import { sendAlert } from '../alerts.service';
import {
  commitManualPaymentD1,
  idempotencyKeyStoreD1,
  lockSubscription,
  onD1,
} from '../platform/billing-d1';
import { platformFamilyOnD1 } from '../platform/cutover';
import { cfBindings } from '../../cf/bindings';
import { updateOpenClaim } from './claim-cas';
import {
  cancellationStays,
  manualPaymentKey,
  pauseDateAfterRejection,
  receiptHolds,
  receiptReview,
} from './receipt-hold';
import { billingParentOf, childCoverage, isBillableStore, sortOwnerStores } from './billing-parent';
import { goLiveVerdict } from './go-live-verdict';
import {
  chargeFor,
  ledgerVat,
  resolvePlatformVat,
  vatOfPaidAmount,
  type LedgerVat,
} from './charge-amount';
import { storeUpdate } from '../../lib/repo-factory';
import { endBillingPause, pauseForBilling, type BillingSuspendReason } from '../store-holds';
import { notifyStandingChanged } from '../../lib/wa/standing-state';
import { enqueuePlatformPaymentAlert } from '../../lib/platform-payment-alert';
import { releaseInstapayReference, withClaimReleases } from '../../lib/instapay-ref-claim';

type Tx = Prisma.TransactionClient;
export type ManualMethod = 'instapay' | 'bank' | 'cash';

// ───────────────────────────── suspension ─────────────────────────────────

/**
 * Pause a LIVE store for a billing reason, or write the bill down on one the
 * platform holds (`pauseForBilling`). A double run changes nothing. Returns
 * whether this call put the billing reason on the store.
 */
export async function suspendForBilling(
  storeId: string,
  reason: BillingSuspendReason,
  now: Date = new Date()
): Promise<boolean> {
  // The billing cycle runs outside any store scope: open this store's own.
  const paused = await pauseForBilling(storeId, reason, now);
  if (paused) {
    await afterStatusChange(storeId);
    await auditLog({
      action: 'billing.store_suspended',
      resourceType: 'store',
      resourceId: storeId,
      storeId,
      details: { reason },
    });
  }
  // The parent stopped paying: the children it covers go down with it (EBDA-FUNNEL-18). Also on a repeat: a run that stopped
  // after the parent was paused left some of them open.
  if (reason === 'unpaid' && (paused || (await isPausedUnpaid(storeId))))
    await suspendCoveredChildren(storeId, now);
  return paused;
}

async function isPausedUnpaid(storeId: string): Promise<boolean> {
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({ where: { id: storeId }, select: { billingSuspendedReason: true } })
  );
  return store?.billingSuspendedReason === 'unpaid';
}

async function suspendCoveredChildren(parentStoreId: string, now: Date): Promise<void> {
  const parent = await withStore(parentStoreId, tx =>
    tx.store.findUnique({ where: { id: parentStoreId }, select: { ownerId: true } })
  );
  if (!parent?.ownerId) return;
  const stores = await ownerStores(parent.ownerId);
  if (billingParentOf(stores) !== parentStoreId) return; // only the parent cascades
  for (const child of stores.slice(1)) {
    if (!mayBePaused(child)) continue;
    // Asked again before each shop: a payment that lands during the run ends it, also when nothing after the run would reopen.
    if (!(await isPausedUnpaid(parentStoreId))) return;
    await suspendForBilling(child.id, 'unpaid', now);
  }
}

/** Open, or held by the platform with no bill on record yet; `pauseForBilling` decides on the row itself. */
const mayBePaused = (s: { status: string; billingSuspendedReason: string | null }) =>
  s.status === 'active' || (s.status === 'suspended' && !s.billingSuspendedReason);

/**
 * Lift a billing suspension of `reason`, never one for a different reason. A store
 * the platform holds stays closed: only its bill is settled. Returns whether the
 * store is open again.
 */
// pq-allow(unused-export): imported by apps/api/workers-do/store-two-holds-d1.test.ts; the production callers now go through reconcileStoreAccess
export async function restoreFromBilling(
  storeId: string,
  reason: BillingSuspendReason
): Promise<boolean> {
  const ended = await endBillingPause(storeId, reason);
  if (!ended) return false;
  await afterStatusChange(storeId);
  if (ended === 'held') {
    await auditLog({
      action: 'billing.pause_ended_store_held',
      resourceType: 'store',
      resourceId: storeId,
      storeId,
      details: { reason },
    });
    // Somebody has to look: the merchant paid, and only an admin can open this store.
    if (reason === 'unpaid')
      await sendAlert({
        level: 'p1',
        source: 'store-holds',
        throttleBy: storeId,
        title: 'A store paid, but it stays suspended by an admin',
        body: `Store ${storeId} settled its bill. It stays closed until an admin lifts the suspension in the store's settings.`,
      }).catch(() => undefined);
    return false;
  }
  // Tell the merchant the store is back (audit #11).
  await runBillingEffects([{ kind: 'store_restored', storeId, reason }]);
  await auditLog({
    action: 'billing.store_restored',
    resourceType: 'store',
    resourceId: storeId,
    storeId,
    details: { reason },
  });
  return true;
}

/**
 * Take back an `unpaid` pause THIS run just made (a receipt arrived while it ran): the store and the child stores that went
 * down with it. No "your store is back" notice: the merchant was never told it paused.
 */
export async function undoUnpaidPause(storeId: string): Promise<void> {
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({ where: { id: storeId }, select: { ownerId: true } })
  );
  const owned = store?.ownerId ? await ownerStores(store.ownerId) : [];
  const children = billingParentOf(owned) === storeId ? owned.slice(1) : [];
  for (const id of [storeId, ...children.map(c => c.id)]) {
    const ended = await endBillingPause(id, 'unpaid');
    if (!ended) continue;
    await afterStatusChange(id);
    await auditLog({
      action: ended === 'open' ? 'billing.store_restored' : 'billing.pause_ended_store_held',
      resourceType: 'store',
      resourceId: id,
      storeId: id,
      details: { reason: 'receipt_waiting' },
    });
  }
}

async function afterStatusChange(storeId: string): Promise<void> {
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({
      where: { id: storeId },
      select: { id: true, slug: true, domain: true },
    })
  );
  if (!store) return;
  // Account status is NEVER-stale: every public resolve/slug/id cache goes.
  await bustStoreCaches(store.id, store.slug, store.domain);
  await featureService.invalidateCache(storeId).catch(() => undefined);
  // ...and Ebda Chat's spend gate (STORE-STANDING-1, #839). The write observer sends it too; same job, it re-reads the standing.
  await notifyStandingChanged(storeId);
}

/**
 * After a committed write of `stores.plan`: the feature map, then the public store answers that list it (Ruling
 * RESOLVE-SWR-2). Never throws: the payment or plan is already recorded, so a failed clear is tried twice and logged.
 */
async function afterPlanChange(storeId: string): Promise<void> {
  await featureService.invalidateCache(storeId).catch(() => undefined);
  await bustStoreCachesById(storeId)
    .catch(() => bustStoreCachesById(storeId))
    .catch(err =>
      logger.error(
        { err, storeId },
        '[billing] plan changed, but the store caches could not be cleared (2 tries)'
      )
    );
}

// ─────────────────────────── store allowance ──────────────────────────────

/** Owner's stores, oldest first (the order that decides who is kept). */
export async function ownerStores(ownerId: string) {
  // ONE ordering for "who is the parent": sortOwnerStores (billing-parent.ts), shared with
  // assertOwnerMayCreateStore and the pure coverage predicate, never a second DB orderBy.
  const rows = await withUser(ownerId, tx =>
    tx.store.findMany({
      where: { ownerId, deletedAt: null },
      select: { id: true, createdAt: true, status: true, billingSuspendedReason: true },
    })
  );
  return sortOwnerStores(rows);
}

/**
 * How many stores the owner may run: the oldest live store's plan `maxStores`
 * (null = unlimited). A canceled subscription resolves to the hidden free plan
 * through `getEntitlements`, so a lapsed Business owner drops to 1.
 */
export async function ownerStoreAllowance(ownerId: string): Promise<number> {
  const stores = await ownerStores(ownerId);
  if (stores.length === 0) return 1;
  const e = await getEntitlements(stores[0].id);
  const max = e?.limits.maxStores;
  if (max === null) return Number.POSITIVE_INFINITY;
  return typeof max === 'number' && max >= 1 ? max : 1;
}

/** Index (0 = oldest) of the store among its owner's stores, or -1. */
export async function storeRank(storeId: string): Promise<{ rank: number; allowance: number }> {
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({ where: { id: storeId }, select: { ownerId: true } })
  );
  if (!store?.ownerId) return { rank: -1, allowance: 1 };
  const stores = await ownerStores(store.ownerId);
  return {
    rank: stores.findIndex(s => s.id === storeId),
    allowance: await ownerStoreAllowance(store.ownerId),
  };
}

/**
 * Bring the owner's stores in line with the allowance: keep the oldest
 * `allowance` stores, suspend every LIVE store beyond it, restore any store
 * within it that this rule had suspended. Idempotent.
 */
export async function enforceStoreAllowance(
  ownerId: string,
  now: Date = new Date()
): Promise<{ suspended: string[]; restored: string[] }> {
  const stores = await ownerStores(ownerId);
  const allowance = await ownerStoreAllowance(ownerId);
  const suspended: string[] = [];
  const restored: string[] = [];
  for (let i = 0; i < stores.length; i++) {
    const s = stores[i];
    if (i < allowance) {
      if (
        s.billingSuspendedReason === 'over_store_limit' &&
        (await restoreFromBilling(s.id, 'over_store_limit'))
      ) {
        restored.push(s.id);
      }
    } else if (mayBePaused(s) && (await suspendForBilling(s.id, 'over_store_limit', now))) {
      suspended.push(s.id);
    }
  }
  if (suspended.length || restored.length) {
    logger.info({ ownerId, allowance, suspended, restored }, '[billing] store allowance enforced');
  }
  return { suspended, restored };
}

/**
 * Is this CHILD store paid for by its billing parent right now? The loader around the pure
 * `childCoverage`: reads only the owner's store rows, the parent's subscription and the
 * parent's plan allowance (platform data - portable to the D1 path unchanged).
 * `parentVerdictCode` is why the parent is not in good standing (for the go-live message).
 */
export async function childStoreCoverage(storeId: string, now: Date = new Date()) {
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({ where: { id: storeId }, select: { ownerId: true } })
  );
  const none = { covered: false as const, reason: 'no_parent' as const, parentVerdictCode: null };
  if (!store?.ownerId) return none;
  const stores = await ownerStores(store.ownerId);
  const parentId = billingParentOf(stores);
  if (!parentId) return none;
  const parentSub = await withStore(parentId, tx =>
    tx.storeSubscription.findUnique({ where: { storeId: parentId } })
  );
  // `_mode` is ignored by the verdict; the trial card mode does not matter for a parent here.
  const verdict = goLiveVerdict(parentSub, 'pay_at_trial_end', now);
  const cover = childCoverage({
    storeId,
    stores,
    allowance: await ownerStoreAllowance(store.ownerId),
    parentInGoodStanding: verdict.ok,
  });
  return {
    ...cover,
    parentVerdictCode: verdict.ok ? null : verdict.code,
  };
}

/**
 * Keep every COVERED child's own subscription row in step with its parent, so entitlements
 * (read from the child's own row) follow the parent's plan and the row can never come due:
 * same plan code, no period, no provider, no method, no trial. Idempotent; a child that is
 * not covered is left alone (the allowance suspends it instead). Also heals children created
 * before parent/child billing existed (EBDA-FUNNEL-18).
 */
export async function syncChildSubscriptions(ownerId: string, now: Date = new Date()) {
  const stores = await ownerStores(ownerId);
  const parentId = billingParentOf(stores);
  if (!parentId || stores.length < 2) return;
  const parent = await withStore(parentId, tx =>
    tx.storeSubscription.findUnique({ where: { storeId: parentId } })
  );
  if (!parent) return;
  // The parent lapsed (dunning / InstaPay grace over / cancel): its children were INCLUDED in the plan it no longer
  // pays for, so their mirrored rows drop to free too. Without this a child kept the parent's Business row (and its
  // features + AI) forever, because only COVERED children are synced below (#836). Only a mirror is touched: no
  // provider, no method, no period. A later payment by the parent re-covers the children and the loop below copies the
  // plan back.
  if (parent.status === 'canceled') {
    for (const child of stores.slice(1)) {
      const { count } = await withStore(child.id, async tx => {
        const r = await tx.storeSubscription.updateMany({
          where: {
            storeId: child.id,
            provider: null,
            billingMethod: null,
            currentPeriodEnd: null,
            NOT: { planCode: FREE_PLAN_CODE, status: 'canceled' },
          },
          data: { planCode: FREE_PLAN_CODE, status: 'canceled', ...CLEAR_PENDING_PLAN_CHANGE },
        });
        if (r.count > 0) await storeUpdate(tx, { where: { id: child.id }, data: { plan: 'free' } });
        return r;
      });
      if (count > 0) {
        await afterPlanChange(child.id);
        logger.info({ childId: child.id }, '[billing] child plan lapsed with its parent');
      }
    }
    return;
  }
  const featureTier = (await prisma.plan.findUnique({ where: { code: parent.planCode } }))
    ?.featureTier;
  for (const child of stores.slice(1)) {
    if (!(await childStoreCoverage(child.id, now)).covered) continue;
    const status = isGrantedPlan(parent.planCode) ? 'comped' : 'active';
    const { count } = await withStore(child.id, async tx => {
      const r = await tx.storeSubscription.updateMany({
        where: {
          storeId: child.id,
          NOT: {
            planCode: parent.planCode,
            status,
            currentPeriodEnd: null,
            provider: null,
            billingMethod: null,
            ...CLEAR_PENDING_PLAN_CHANGE,
            trialEndsAt: null,
            cancelAtPeriodEnd: false,
          },
        },
        data: {
          planCode: parent.planCode,
          status,
          currentPeriodStart: null,
          currentPeriodEnd: null,
          trialEndsAt: null,
          provider: null,
          providerCustomerId: null,
          providerSubscriptionId: null,
          providerPaymentMethodRef: null,
          billingMethod: null,
          ...CLEAR_PENDING_PLAN_CHANGE,
          nextRetryAt: null,
          dunningAttempts: 0,
          cancelAtPeriodEnd: false,
        },
      });
      if (r.count > 0 && featureTier) {
        await storeUpdate(tx, { where: { id: child.id }, data: { plan: featureTier } });
      }
      return r;
    });
    if (count > 0) {
      await afterPlanChange(child.id);
      logger.info({ childId: child.id, planCode: parent.planCode }, '[billing] child plan synced');
    }
  }
}

/**
 * After any plan/payment change of a store: lift an `unpaid` suspension once the
 * subscription is in good standing, then re-apply the owner's store allowance.
 */
export async function reconcileStoreAccess(storeId: string): Promise<void> {
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({
      where: { id: storeId },
      select: { ownerId: true, billingSuspendedReason: true },
    })
  );
  if (!store) return;
  if (store.billingSuspendedReason === 'unpaid') {
    const sub = await withStore(storeId, tx =>
      tx.storeSubscription.findUnique({ where: { storeId }, select: { status: true } })
    );
    // Good standing is the subscription row OR the ledger. A half-finished activation can leave the row suspended while the money is
    // already recorded (the D1 half commits first), and a store that paid must not stay closed for that. The retry heals the row; this
    // decides the door.
    const paidThrough =
      !!sub &&
      (['active', 'trialing', 'comped'].includes(sub.status) ||
        (await withStore(storeId, async tx => {
          const paid = await tx.billingEvent.findFirst({
            where: {
              storeId,
              status: 'succeeded',
              forPeriodEnd: { gt: new Date() },
              // the plan's own payment only: a running add-on (`addon:`, and its `addon-…` marker rows) pays for no plan
              type: { in: ['checkout', 'renewal', 'upgrade', 'manual_payment'] },
              NOT: { planCode: { startsWith: 'addon' } },
            },
            orderBy: { forPeriodEnd: 'desc' },
            select: { id: true },
          });
          if (!paid) return false;
          // money that went back does not open a store (same rule reopenPaidPlan applies)
          const refunded = await tx.billingEvent.findFirst({
            where: { storeId, relatedEventId: paid.id, type: 'refund', status: 'succeeded' },
            select: { id: true },
          });
          return !refunded;
        })));
    if (paidThrough) await restoreFromBilling(storeId, 'unpaid');
  }
  if (!store.ownerId) return;
  await enforceStoreAllowance(store.ownerId);
  // Children follow the parent: copy its plan onto their rows, and lift an `unpaid`
  // suspension the parent's lapse caused once the parent is in good standing again.
  await syncChildSubscriptions(store.ownerId);
  const stores = await ownerStores(store.ownerId);
  for (const child of stores.slice(1)) {
    if (child.billingSuspendedReason === 'unpaid' && (await childStoreCoverage(child.id)).covered) {
      await restoreFromBilling(child.id, 'unpaid');
    }
  }
}

// ─────────────────────────── payment method ───────────────────────────────

export function newPaymentReference(): string {
  // Crockford-ish alphabet (no 0/O/1/I): easy to read out and type on a phone.
  const alphabet = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return `EBD-${out}`;
}

/**
 * The InstaPay instructions for a subscription (handle, reference, amount). THE amount every screen states: `pick` asks it for
 * a plan the merchant has not chosen yet.
 */
export async function instapayDetails(
  storeId: string,
  pick?: { planCode: string; interval: BillingInterval }
) {
  const handle = instapayHandle();
  const sub = await withStore(storeId, tx =>
    tx.storeSubscription.findUnique({ where: { storeId } })
  );
  if (!sub) return null;
  const planCode = pick?.planCode ?? sub.pendingPlanCode ?? sub.planCode;
  // BILLING-INTERVAL-PENDING-1: the payment buys the interval the merchant picked at checkout (pending on an active
  // store), which is what the claim records; the stored `billingInterval` stays the current one until it is paid.
  const interval: BillingInterval =
    pick?.interval ??
    (isInterval(sub.pendingBillingInterval)
      ? sub.pendingBillingInterval
      : isInterval(sub.billingInterval)
        ? sub.billingInterval
        : 'monthly');
  const plan = await prisma.plan.findUnique({ where: { code: planCode } });
  const listPrice = plan
    ? interval === 'yearly'
      ? plan.priceYearlyMinor
      : plan.priceMonthlyMinor
    : null;
  // Through the ONE charge-amount seam (Ebda platform VAT applied there).
  const now = new Date();
  // PLAN-AI-1: a higher plan inside a paid, running period is the prorated difference (same seam as the card path).
  const manual =
    listPrice === null || listPrice <= 0
      ? null
      : await manualPlanQuote({
          storeId,
          sub,
          planCode,
          interval,
          newPriceMinor: listPrice,
          now,
        });
  const charge =
    listPrice === null
      ? null
      : manual?.basis === 'prorated' && manual.quote
        ? manual.quote.charge
        : await chargeFor(listPrice);
  const vat: LedgerVat | null = charge ? ledgerVat(charge).vat : null;
  const notDue =
    manual?.basis === 'prorated'
      ? false
      : await paymentNotDueYet(
          sub,
          { planCode, amountMinor: charge ? charge.totalMinor : null },
          now
        );
  return {
    /** A pending downgrade that is not due yet: callers that SHOW payment details to the merchant hide them (QA-123). */
    notDue,
    handle,
    mobile: instapayMobile(),
    qrUrl: handle ? instapayQrUrl() : null,
    reference: sub.paymentReference,
    planCode,
    interval,
    amountMinor: charge ? charge.totalMinor : null,
    /** PLAN-AI-1: the amount is the prorated difference of a mid-period upgrade (the period is kept). */
    prorated: manual?.basis === 'prorated',
    /** Ebda VAT inside the amount + TRN/legal name; null = no VAT line. */
    vat,
  };
}

/**
 * Fail-closed money predicate for the charge paths (renewal): true only when this store is
 * billed on its own - the owner's oldest store, or a store with no owner family. A store the
 * owner list does not contain answers false, so a charge is never raised on an unknown child.
 */
export async function isBillableStoreId(storeId: string): Promise<boolean> {
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({ where: { id: storeId }, select: { ownerId: true } })
  );
  if (!store) return false; // unknown/hidden store: never raise a charge on it
  if (!store.ownerId) return true;
  return isBillableStore(storeId, await ownerStores(store.ownerId));
}

/**
 * Only the billing PARENT (the owner's oldest store) is ever charged or asked to pay; every
 * other store is a CHILD, included in the parent's plan (R-EBDA-PRICING-6, Ruling
 * EBDA-FUNNEL-18). Paying on a child either buys nothing (beyond the allowance: it would be
 * suspended again at once, audit M4) or double-charges (within the allowance: the parent's
 * plan already pays for it). Refuse both with the store to pay on (409 PAY_ON_PARENT_STORE;
 * `details.included` tells the UI which message to show). Every money-IN entry point calls
 * this: checkout, card setup, trial plan, plan change, InstaPay choice/receipt/manual payment.
 */
export async function assertPayableStore(storeId: string): Promise<void> {
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({
      where: { id: storeId },
      select: { ownerId: true, billingSuspendedReason: true },
    })
  );
  if (!store) {
    throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found'); // fail closed
  }
  if (!store.ownerId) return; // platform-operated store: billed on its own, no owner family
  const stores = await ownerStores(store.ownerId);
  if (isBillableStore(storeId, stores)) return;
  const parentStoreId = billingParentOf(stores);
  const { rank, allowance } = await storeRank(storeId);
  const included =
    rank >= 0 && rank < allowance && store.billingSuspendedReason !== 'over_store_limit';
  throw new AppError(
    409,
    'PAY_ON_PARENT_STORE',
    included
      ? "This store is included in your main store's plan. Manage billing on the main store."
      : 'This store is paused because your plan allows fewer stores. Upgrade your main store to bring it back.',
    { parentStoreId, allowance: Number.isFinite(allowance) ? allowance : null, included }
  );
}

/**
 * The merchant picks how the subscription is paid. `instapay` needs the handle
 * configured (fail closed) and gets a unique payment reference once. `card` is
 * recorded by the card-setup webhook, not here. A CANCELED store may choose it
 * too: paying is how it comes back (audit #2).
 */
export async function chooseInstapay(storeId: string) {
  if (!instapayHandle()) {
    throw new AppError(409, 'INSTAPAY_NOT_CONFIGURED', 'InstaPay is not available right now');
  }
  await assertPayableStore(storeId);
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const updated = await withStore(storeId, async tx => {
        const sub = await tx.storeSubscription.findUnique({ where: { storeId } });
        if (!sub || !['trialing', 'active', 'past_due', 'canceled'].includes(sub.status)) {
          throw new AppError(
            409,
            'NO_BILLABLE_SUBSCRIPTION',
            'This store has no subscription to pay'
          );
        }
        return tx.storeSubscription.update({
          where: { storeId },
          data: {
            billingMethod: 'instapay',
            ...(sub.paymentReference ? {} : { paymentReference: newPaymentReference() }),
          },
        });
      });
      return { billingMethod: updated.billingMethod, paymentReference: updated.paymentReference };
    } catch (err) {
      // A reference collision (unique index) is retried with a fresh code.
      if ((err as { code?: string }).code === 'P2002') continue;
      throw err;
    }
  }
  throw new AppError(503, 'REFERENCE_UNAVAILABLE', 'Try again');
}

/** QA-123 (b): what the merchant sees for a pending downgrade that is not due yet: no amount, no payee, no QR. */
// pq-allow(unused-export): test seam, imported by tests/unit/qa123-billing-plan-change.test.ts
export function maskIfNotDue<
  T extends {
    notDue: boolean;
    handle: string | null;
    mobile: string | null;
    qrUrl: string | null;
    amountMinor: number | null;
    vat: unknown;
  },
>(d: T | null): T | null {
  if (!d || !d.notDue) return d;
  return { ...d, handle: null, mobile: null, qrUrl: null, amountMinor: null, vat: null };
}

/**
 * InstaPay plan choice (audit M3): the plan + interval the NEXT InstaPay payment
 * buys, for any state — trialing (billed at trial end), active/past_due (upgrade or
 * downgrade: applied when the payment is approved), canceled (paying brings the store
 * back). Nothing is charged and nothing changes tier here; the approved payment does.
 * Card subscriptions keep `changePlan`.
 */
export async function chooseInstapayPlan(args: {
  storeId: string;
  planCode: string;
  interval: BillingInterval;
}) {
  const { plan } = await loadPayablePlan(args.planCode, args.interval);
  if (!plan.isPublic) {
    throw new AppError(400, 'PLAN_NOT_PURCHASABLE', 'This plan cannot be purchased');
  }
  await assertPayableStore(args.storeId);
  await withStore(args.storeId, async tx => {
    const sub = await tx.storeSubscription.findUnique({ where: { storeId: args.storeId } });
    if (!sub) throw new AppError(409, 'NO_SUBSCRIPTION', 'This store has no subscription');
    if (sub.status === 'comped') {
      throw new AppError(409, 'STORE_COMPED', 'Comped stores are not billed');
    }
    if (sub.billingMethod === 'card' && sub.providerPaymentMethodRef && sub.status !== 'canceled') {
      throw new AppError(409, 'USE_CHANGE_PLAN', 'This store pays by card: use change plan');
    }
    const samePlan =
      sub.status !== 'canceled' && sub.status !== 'trialing' && plan.code === sub.planCode;
    // Ruling BILLING-INTERVAL-PENDING-1: on an ACTIVE subscription the interval is a CHOICE until its payment is
    // recorded. Writing it now would pair the old period end (e.g. a yearly grant) with the new interval's price.
    // Everything without a live paid period (trialing, past_due, canceled) keeps writing it directly.
    const deferInterval = sub.status === 'active';
    await tx.storeSubscription.update({
      where: { storeId: args.storeId },
      data: {
        pendingPlanCode: samePlan ? null : plan.code,
        ...(deferInterval
          ? {
              pendingBillingInterval: args.interval === sub.billingInterval ? null : args.interval,
            }
          : { billingInterval: args.interval, pendingBillingInterval: null }),
        cancelAtPeriodEnd: false,
        cancelRequestedAt: null, // also on an ended plan: choosing one is their last word now
      },
    });
  });
  await chooseInstapay(args.storeId);
  return maskIfNotDue(await instapayDetails(args.storeId));
}

// ───────────────────────────── period rule ────────────────────────────────

/** Reminders start this many days before the due date; a downgrade payment is accepted from then on (QA-123). */
// pq-allow(unused-export): test seam, imported by tests/unit/qa123-billing-plan-change.test.ts
export const DOWNGRADE_PAYMENT_WINDOW_DAYS = 7;

/**
 * QA-123 (b): a payment for a pending DOWNGRADE is not due until the current paid period nearly ends. Without this a
 * Business-yearly store that picked "Basic monthly" and paid at once got its tier cut immediately while the paid time
 * began a year ahead (period rule, Ruling EBDA-MONEYA-6 starts an early payer at the current end). Upgrades are
 * unaffected (their tier gain at once is the accepted MONEYA-6 behaviour). Pure.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/qa123-billing-plan-change.test.ts
export function downgradePaymentNotDue(
  sub: {
    status: string;
    planCode: string;
    pendingPlanCode: string | null;
    currentPeriodEnd: Date | null;
  } | null,
  paying: { planCode: string; amountMinor: number },
  currentPeriodAmountMinor: number | null,
  now: Date
): boolean {
  if (!sub || !['active', 'past_due'].includes(sub.status) || !sub.currentPeriodEnd) return false;
  if (paying.planCode === sub.planCode && !sub.pendingPlanCode) return false;
  if (currentPeriodAmountMinor === null || paying.amountMinor >= currentPeriodAmountMinor) {
    return false;
  }
  const dueFrom = sub.currentPeriodEnd.getTime() - DOWNGRADE_PAYMENT_WINDOW_DAYS * 86_400_000;
  return now.getTime() < dueFrom;
}

/** `downgradePaymentNotDue` with the current period's price looked up (the interval from the period's own dates). */
export async function paymentNotDueYet(
  sub: {
    status: string;
    planCode: string;
    pendingPlanCode: string | null;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
  } | null,
  paying: { planCode: string; amountMinor: number | null },
  now: Date
): Promise<boolean> {
  if (!sub || !paying.amountMinor) return false;
  const interval = intervalOfPeriod(sub);
  // loadPayablePlan throws for a free/granted/unpriced plan: no known current price = fail open to the existing rule
  const listPrice = interval
    ? await loadPayablePlan(sub.planCode, interval).then(
        r => priceFor(r.plan, interval),
        () => null
      )
    : null;
  const currentAmount = listPrice === null ? null : (await chargeFor(listPrice)).totalMinor;
  return downgradePaymentNotDue(
    sub,
    { planCode: paying.planCode, amountMinor: paying.amountMinor },
    currentAmount,
    now
  );
}

export { manualPeriodFor }; // moved to ./manual-period (pure); re-exported for the tests and callers that import it from here

export async function suggestManualPeriod(
  storeId: string,
  interval: BillingInterval,
  now: Date = new Date()
) {
  return withStore(storeId, async tx => {
    const sub = await tx.storeSubscription.findUnique({ where: { storeId } });
    const stayedOpen = await receiptWaitedOpen(tx, storeId);
    // The same terms an approval uses: a waiting claim's first, else the chosen plan paid now.
    const claim = await tx.manualPaymentClaim.findFirst({
      where: {
        storeId,
        status: 'pending',
        billingInterval: interval,
        NOT: { planCode: { startsWith: 'addon:' } },
      },
      orderBy: { createdAt: 'asc' },
      select: { planCode: true, amountMinor: true, createdAt: true },
    });
    const planCode = claim?.planCode ?? sub?.pendingPlanCode;
    const plan = planCode ? (await planCatalogue()).find(p => p.code === planCode) : null;
    const price = plan ? priceFor(plan, interval) : null;
    if (sub && planCode && price) {
      const ask = {
        storeId,
        sub,
        planCode,
        interval,
        newPriceMinor: price,
        now,
        stayedOpen,
        inTx: tx,
      };
      if (claim) {
        const { periodStart, periodEnd } = await claimTerms({ ...ask, claim });
        return { periodStart, periodEnd };
      }
      const quote = await manualPlanQuote(ask);
      if (quote.basis === 'prorated')
        return { periodStart: quote.periodStart, periodEnd: quote.periodEnd };
    }
    return manualPeriodFor(sub, interval, now, stayedOpen);
  });
}

const isOpen = (s: { status: string; billingSuspendedReason: string | null } | null) =>
  s?.status === 'active' && !s.billingSuspendedReason;

/** RECEIPT-PERIOD-START-1: a plan payment of this store waits for our review and the store is open, not paused. */
async function receiptWaitedOpen(tx: Tx, storeId: string): Promise<boolean> {
  const store = await tx.store.findUnique({
    where: { id: storeId },
    select: { status: true, billingSuspendedReason: true },
  });
  if (!isOpen(store)) return false;
  const waiting = await tx.manualPaymentClaim.count({
    where: { storeId, status: 'pending', NOT: { planCode: { startsWith: 'addon:' } } },
  });
  return waiting > 0;
}

// ───────────────────────────── claims ─────────────────────────────────────

/**
 * Put a receipt this call just submitted back to draft and free its cross-store transfer reference. The reference is
 * released DIRECTLY, not queued: every caller throws right after, and a queued release is dropped on a throw
 * (`withClaimReleases`), which left the D1 reference bound to a draft receipt (the re-upload then failed with
 * DUPLICATE_REFERENCE). The release is idempotent and only frees a claim bound to THIS receipt.
 */
export async function undoSubmittedReceipt(
  tx: Pick<Tx, 'instapayReceipt'>,
  receipt: { id: string; referenceKey: string | null },
  storeId: string
): Promise<void> {
  await tx.instapayReceipt.updateMany({
    where: { id: receipt.id, storeId },
    data: { status: 'draft', referenceKey: null, submittedAt: null },
  });
  if (receipt.referenceKey) {
    await releaseInstapayReference(receipt.referenceKey, storeId, receipt.id).catch(
      () => undefined
    );
  }
}

/**
 * Merchant: submit the InstaPay receipt for the subscription (the screenshot was
 * uploaded first, the AI pre-filled it, the merchant corrected it). Creates the claim
 * the super-admin reviews. NEVER activates anything (only the super-admin's recorded
 * payment does).
 */
async function submitSubscriptionReceiptInner(args: {
  storeId: string;
  receiptId: string;
  fields: InstapayReceiptFields;
  /**
   * An add-on purchase paid by InstaPay (Ruling ADDON-SS-6): the SAME claim + receipt + super-admin review as a plan,
   * with the add-on's code and quoted total instead of the plan's. Nothing is granted here, ever.
   */
  addon?: { planCode: string; amountMinor: number };
  now?: Date;
}) {
  const now = args.now ?? new Date();
  await assertPayableStore(args.storeId);
  const details = args.addon
    ? {
        handle: instapayHandle(),
        reference:
          (
            await withStore(args.storeId, tx =>
              tx.storeSubscription.findUnique({
                where: { storeId: args.storeId },
                select: { paymentReference: true },
              })
            )
          )?.paymentReference ?? newPaymentReference(),
        planCode: args.addon.planCode,
        interval: 'monthly' as BillingInterval,
        amountMinor: args.addon.amountMinor,
      }
    : await instapayDetails(args.storeId);
  if (!details?.reference || !details.amountMinor) {
    throw new AppError(409, 'INSTAPAY_NOT_CHOSEN', 'Choose a plan and InstaPay first');
  }
  const reference = normalizeInstapayReference(args.fields.reference)!;
  return withStore(args.storeId, async tx => {
    const sub = await tx.storeSubscription.findUnique({ where: { storeId: args.storeId } });
    // QA-123 (b): InstaPay is transfer first, receipt second, so the money may already be sent. NEVER refuse the
    // receipt: it becomes a claim flagged PAYMENT_NOT_DUE and waits for the operator (never-reject-an-external-money-fact).
    // (a prorated upgrade pays LESS than the current plan's price, but it is an upgrade: never "not due", PLAN-AI-1)
    const notDue =
      'prorated' in details && details.prorated ? false : await paymentNotDueYet(sub, details, now);
    if (args.addon) {
      // One open confirmation per add-on: a second submit while one waits is a duplicate, not another purchase.
      // FAST PATH ONLY: count-then-insert is not atomic, so this check alone cannot stop two concurrent submits. The
      // AUTHORITY is the conditional INSERT at the claim write below; if this check is removed it yields the same 409.
      const open = await tx.manualPaymentClaim.count({
        where: { storeId: args.storeId, status: 'pending', planCode: args.addon.planCode },
      });
      if (open > 0)
        throw new AppError(
          409,
          'ADDON_AWAITING_CONFIRMATION',
          'This add-on is already waiting for confirmation'
        );
    }
    // plan claims and add-on claims are capped separately: waiting add-ons must never block a plan renewal receipt (m3)
    const pending = await tx.manualPaymentClaim.count({
      where: {
        storeId: args.storeId,
        status: 'pending',
        planCode: args.addon ? { startsWith: 'addon:' } : { not: { startsWith: 'addon:' } },
      },
    });
    if (pending >= 3) {
      throw new AppError(
        429,
        'TOO_MANY_PENDING_CLAIMS',
        'We are still checking your earlier payments'
      );
    }
    const lastPaid = await tx.billingEvent.findFirst({
      where: { storeId: args.storeId, type: 'manual_payment', status: 'succeeded' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const oldest = new Date(now.getTime() - 30 * 86_400_000);
    const notBefore = lastPaid && lastPaid.createdAt > oldest ? lastPaid.createdAt : oldest;
    const receipt = await InstapayReceiptService.submit({
      storeId: args.storeId,
      receiptId: args.receiptId,
      scope: { kind: 'subscription' },
      fields: args.fields,
      expectedAmountMinor: details.amountMinor,
      expectedReceivers: instapayPayees(),
      notBefore,
      notDue,
      now,
    });
    // The receipt is a draft again: its D1 reference claim (Ruling INSTAPAY-DO-1) is freed once this transaction commits.
    const undoReceiptSubmit = () => undoSubmittedReceipt(tx, receipt, args.storeId);
    let claim;
    const claimData = {
      storeId: args.storeId,
      subscriptionId: sub?.id ?? null,
      planCode: details.planCode,
      billingInterval: details.interval,
      amountMinor: details.amountMinor!,
      method: 'instapay',
      paymentReference: details.reference!,
      payerReference: reference,
    };
    try {
      claim = await withSavepoint(async () => {
        // The count above is only the cheap early refusal: count-then-insert is not atomic, so two concurrent submits both read 0.
        // On D1 the claim row goes in through ONE conditional INSERT that only lands when no open claim for this store and
        // add-on exists (the same statement checks and writes); the loser undoes its receipt and is refused 409.
        const db = args.addon ? addonClaimDb() : undefined;
        if (!db || !(await platformFamilyOnD1('payments')))
          return tx.manualPaymentClaim.create({ data: { ...claimData, storeId: args.storeId } });
        const id = crypto.randomUUID();
        const ins = await db
          .prepare(
            `INSERT INTO manual_payment_claims
               (id, store_id, subscription_id, plan_code, billing_interval, amount_minor, method, payment_reference, payer_reference)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
              WHERE NOT EXISTS (SELECT 1 FROM manual_payment_claims WHERE store_id = ?2 AND plan_code = ?4 AND status = 'pending')`
          )
          .bind(
            id,
            claimData.storeId,
            claimData.subscriptionId,
            claimData.planCode,
            claimData.billingInterval,
            claimData.amountMinor,
            claimData.method,
            claimData.paymentReference,
            claimData.payerReference
          )
          .run()
          .catch((e: unknown) => {
            // the raw statement surfaces the payer-reference unique index the way the ORM shim does (P2002)
            if (/UNIQUE constraint failed/i.test(String((e as Error)?.message)))
              throw Object.assign(new Error('unique'), { code: 'P2002' });
            throw e;
          });
        if ((ins.meta?.changes ?? 0) === 0) throw new AddonClaimRaceLost();
        return tx.manualPaymentClaim.findUniqueOrThrow({ where: { id, storeId: args.storeId } });
      });
    } catch (err) {
      if (err instanceof AddonClaimRaceLost) {
        await undoReceiptSubmit();
        throw new AppError(
          409,
          'ADDON_AWAITING_CONFIRMATION',
          'This add-on is already waiting for confirmation'
        );
      }
      if ((err as { code?: string }).code !== 'P2002') {
        // Postgres rolls the receipt submit back with this transaction; on D1 (Ruling NZ-10D-3) there is no transaction, so the
        // receipt would stay `submitted` without a claim. Undo it by hand, then surface the original error.
        if (await platformFamilyOnD1('payments')) await undoReceiptSubmit().catch(() => undefined);
        throw err;
      }
      // A legacy claim already holds this transfer reference: undo the receipt claim.
      await undoReceiptSubmit();
      throw new AppError(
        409,
        'DUPLICATE_REFERENCE',
        'This transfer reference was already used. Each transfer can pay only once.'
      );
    }
    let linked;
    try {
      linked = await tx.instapayReceipt.update({
        where: { id: receipt.id, storeId: args.storeId },
        data: { claimId: claim.id },
      });
    } catch (err) {
      // D1 has no rollback (see above): remove the claim THIS call made and reopen the receipt.
      if (await platformFamilyOnD1('payments')) {
        await tx.manualPaymentClaim
          .deleteMany({ where: { id: claim.id, storeId: args.storeId, status: 'pending' } })
          .catch(() => undefined);
        await undoReceiptSubmit().catch(() => undefined);
      }
      throw err;
    }
    return { claim, receipt: toReceiptView(linked) };
  });
}

class AddonClaimRaceLost extends Error {}
type ClaimD1 = {
  prepare(sql: string): {
    bind(...v: unknown[]): { run(): Promise<{ meta?: { changes?: number } }> };
  };
};
const addonClaimDb = (): ClaimD1 | undefined =>
  (cfBindings() as { PLATFORM_DB?: ClaimD1 } | undefined)?.PLATFORM_DB;

/** INSTAPAY-HOLD-REASON-1216: the two amounts a merchant is shown when the automatic check holds a receipt for its amount; null for any other hold. */
// pq-allow(unused-export): pure rule, unit-tested directly (tests/unit/instapay-held-amount.test.ts)
export function heldAmountOf(a: {
  state: string;
  reasons: string[];
  amountMinor: number | null;
  expectedAmountMinor: number;
  planCode?: string;
}): { receiptMinor: number; expectedMinor: number } | null {
  // an add-on receipt has no plan price to compare; a zero/negative expected amount is no quote; a receipt that matches the quote
  // (the hold came from a price/VAT change after submit) or could not be read has no two numbers to show
  if (a.planCode?.startsWith('addon:') || a.expectedAmountMinor <= 0) return null;
  return a.state === 'needs_human' &&
    a.reasons.includes('AMOUNT_MISMATCH') &&
    a.amountMinor !== null &&
    a.amountMinor !== a.expectedAmountMinor
    ? { receiptMinor: a.amountMinor, expectedMinor: a.expectedAmountMinor }
    : null;
}

export async function listStoreClaims(storeId: string) {
  return withStore(storeId, async tx => {
    const claims = await tx.manualPaymentClaim.findMany({
      where: { storeId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        planCode: true,
        billingInterval: true,
        amountMinor: true,
        method: true,
        paymentReference: true,
        payerReference: true,
        status: true,
        reviewNote: true,
        createdAt: true,
        reviewedAt: true,
      },
    });
    const receipts = claims.length
      ? await tx.instapayReceipt.findMany({
          where: { storeId, claimId: { in: claims.map(c => c.id) } },
        })
      : [];
    // INSTAPAY-AUTO-1: what the auto-confirm path did with each claim, in the merchant's words (state + the end of the 48 h grace only)
    const autos = claims.length
      ? await tx.instapayAutoConfirmation.findMany({
          where: { storeId, claimId: { in: claims.map(c => c.id) } },
          select: {
            claimId: true,
            state: true,
            graceUntil: true,
            reasons: true,
            amountMinor: true,
            expectedAmountMinor: true,
          },
        })
      : [];
    return claims.map(c => {
      const r = receipts.find(x => x.claimId === c.id);
      const a = autos.find(x => x.claimId === c.id);
      return {
        ...c,
        receipt: r ? toReceiptView(r) : null,
        autoConfirm: a
          ? {
              state: a.state,
              graceUntil: a.graceUntil,
              // INSTAPAY-HOLD-REASON-1216: a receipt held for its amount tells the merchant both numbers (the receipt's and the plan's).
              // Only the amount is shown: other hold reasons stay internal.
              heldAmount: heldAmountOf({ ...a, planCode: c.planCode }),
            }
          : null,
      };
    });
  });
}

/** Super-admin queue: claims across stores (each read in its own store scope). */
export async function listClaimsForAdmin(status: 'pending' | 'confirmed' | 'rejected' = 'pending') {
  const now = new Date();
  type ClaimRow = Prisma.ManualPaymentClaimGetPayload<{
    include: {
      store: { select: { name: true; slug: true; status: true; billingSuspendedReason: true } };
    };
  }>;
  const shape = async (storeId: string | undefined, claims: ClaimRow[]) => {
    if (claims.length === 0) return [];
    const ids = [...new Set(claims.map(c => c.storeId))];
    const [receipts, subs] = await Promise.all([
      prisma.instapayReceipt.findMany({
        where: { ...(storeId ? { storeId } : {}), claimId: { in: claims.map(c => c.id) } },
      }),
      prisma.storeSubscription.findMany({ where: { storeId: { in: ids } } }),
    ]);
    const stayedOpen = (c: ClaimRow) =>
      c.status === 'pending' && !c.planCode.startsWith('addon:') && isOpen(c.store);
    // What our answer does to an overdue open store; read once per store, only for the stores it matters to.
    const holds = new Map<string, 'keeps_open' | 'no_more_time'>();
    for (const sub of subs) {
      const dueAt = paymentDueAt(sub);
      if (!dueAt || dueAt > now || !claims.some(c => c.storeId === sub.storeId && stayedOpen(c)))
        continue;
      const review = await receiptReview(sub.storeId, dueAt);
      if (receiptHolds(sub, review)) holds.set(sub.storeId, 'keeps_open');
      else if (review.rejected?.last) holds.set(sub.storeId, 'no_more_time');
    }
    const catalogue = await planCatalogue();
    return Promise.all(
      claims.map(async c => {
        const r = receipts.find(x => x.claimId === c.id);
        const sub = subs.find(x => x.storeId === c.storeId) ?? null;
        const interval: BillingInterval = isInterval(c.billingInterval)
          ? c.billingInterval
          : 'monthly';
        // The period an approval would set, from the same terms the approval uses. Add-on claims buy no plan period.
        const plan = catalogue.find(p => p.code === c.planCode);
        const price = plan ? priceFor(plan, interval) : null;
        // A row whose terms cannot be read suggests the ordinary period and never fails the whole queue: the approval
        // reads them again and refuses what does not fit.
        const terms =
          c.status === 'pending' && sub && price
            ? await claimTerms({
                storeId: c.storeId,
                sub,
                planCode: c.planCode,
                interval,
                newPriceMinor: price,
                now,
                stayedOpen: stayedOpen(c),
                claim: c,
              }).catch(err => {
                logger.error({ err, claimId: c.id }, '[billing] claim terms could not be read');
                return null;
              })
            : null;
        const period = terms ?? manualPeriodFor(sub, interval, now, stayedOpen(c));
        return {
          claim: c,
          receipt: r ? toReceiptView(r) : null,
          period,
          receiptHold: stayedOpen(c) ? (holds.get(c.storeId) ?? null) : null,
          subStatus: sub?.status ?? null,
        };
      })
    );
  };
  const include = {
    store: { select: { name: true, slug: true, status: true, billingSuspendedReason: true } },
  } as const;
  // D1: ONE query over every store's claims (the oldest 200 of the queue), no Postgres scope per store.
  const parts = (await platformFamilyOnD1('payments'))
    ? [
        {
          value: await shape(
            undefined,
            await prisma.manualPaymentClaim.findMany({
              where: { status },
              include,
              orderBy: { createdAt: 'asc' },
              take: 200,
            })
          ),
        },
      ]
    : await acrossStores(
        async storeId =>
          shape(
            storeId,
            await prisma.manualPaymentClaim.findMany({
              where: { storeId, status },
              include,
              orderBy: { createdAt: 'asc' },
              take: 200,
            })
          ),
        { abortOnError: true }
      );
  return parts
    .flatMap(p => p.value)
    .sort((a, b) => a.claim.createdAt.getTime() - b.claim.createdAt.getTime())
    .map(({ claim: c, receipt, period, subStatus, receiptHold }) => ({
      id: c.id,
      storeId: c.storeId,
      storeName: c.store.name,
      storeSlug: c.store.slug,
      storeStatus: c.store.status,
      storeSuspendedReason: c.store.billingSuspendedReason,
      subscriptionStatus: subStatus,
      planCode: c.planCode,
      isAddon: c.planCode.startsWith('addon:'),
      billingInterval: c.billingInterval,
      amountMinor: c.amountMinor,
      method: c.method,
      paymentReference: c.paymentReference,
      payerReference: c.payerReference,
      proofUrl: c.proofUrl,
      status: c.status,
      reviewNote: c.reviewNote,
      createdAt: c.createdAt,
      receipt,
      /** Overdue and open: this receipt keeps the store open until we answer, or (after two rejections) no longer does. */
      receiptHold,
      /** The period an approval would record (audit M2: never burns paid days). */
      suggestedPeriodStart: period.periodStart,
      suggestedPeriodEnd: period.periodEnd,
    }));
}

/** A rejected/voided claim frees its transfer reference (the claim's unique index) for re-filing. */
export const freedReference = (ref: string, claimId: string, tag: 'rejected' | 'voided') =>
  `${ref}#${tag}-${claimId.slice(0, 8)}`.slice(0, 120);

async function rejectClaimInner(args: {
  storeId: string;
  claimId: string;
  note: string;
  actorId: string;
}) {
  const note = args.note.trim();
  if (note.length < 3)
    throw new AppError(400, 'REASON_REQUIRED', 'Write why the payment is rejected');
  const isPlan = await withStore(args.storeId, async tx => {
    const claim = await tx.manualPaymentClaim.findFirst({
      where: { id: args.claimId, storeId: args.storeId, status: 'pending' },
    });
    if (!claim) throw new AppError(409, 'CLAIM_NOT_PENDING', 'This claim is not pending');
    // An add-on approval takes the claim first (reviewedBy set while it is still pending): never reject under it.
    if (claim.reviewedBy)
      throw new AppError(
        409,
        'APPROVAL_IN_PROGRESS',
        'This claim is being approved: finish the approval instead of rejecting it'
      );
    // A payment already RECORDED for this claim (a ledger row under its key, or an automatic confirmation that reached auto_confirmed)
    // cannot be rejected here: the merchant would be told "rejected" while the ledger row stays succeeded and the plan active. The way
    // back is the "not received" revert, which voids the payment. (A claim the auto path gave back can still look pending.)
    const [recordedPayment, autoConfirmed] = await Promise.all([
      tx.billingEvent.findFirst({
        where: {
          storeId: args.storeId,
          // THIS claim's own ledger key: an add-on claim settles under `addon-instapay:<claimId>`, a plan claim under its payer reference
          idempotencyKey: claim.planCode.startsWith('addon:')
            ? `addon-instapay:${claim.id}`
            : manualPaymentKey(
                claim.method === 'instapay' ? 'instapay' : (claim.method as ManualMethod),
                claim.payerReference
              ),
          // only a payment that STANDS: a voided one (`refunded`) keeps the base key for ever, and a resubmitted claim reusing the
          // freed reference must stay rejectable
          status: 'succeeded',
        },
        select: { id: true, raw: true },
      }),
      tx.instapayAutoConfirmation.findFirst({
        where: { storeId: args.storeId, claimId: claim.id, state: 'auto_confirmed' },
        select: { id: true },
      }),
    ]);
    // A plan payment a PERSON recorded under the same reference (and no claim) is not this claim's payment: only an add-on row (its key names the
    // claim) or a row the automatic path recorded for it counts.
    const ownRecorded =
      !!recordedPayment &&
      (claim.planCode.startsWith('addon:') ||
        (recordedPayment.raw as { recordedBy?: unknown } | null)?.recordedBy ===
          'system:auto-confirm');
    if (ownRecorded || autoConfirmed)
      throw new AppError(
        409,
        'PAYMENT_ALREADY_RECORDED',
        'A payment is already recorded for this claim: use "not received" to void it, do not reject the claim'
      );
    // ONE conditional statement on D1 (see claim-cas.ts): a SELECT-then-UPDATE here let an approval that took the claim in between
    // be overwritten by this reject.
    const guarded = await updateOpenClaim(tx, {
      storeId: args.storeId,
      claimId: claim.id,
      set: {
        status: 'rejected',
        payerReference: freedReference(claim.payerReference, claim.id, 'rejected'),
        reviewNote: note.slice(0, 500),
        reviewedBy: args.actorId,
        reviewedAt: new Date(),
      },
    });
    if (guarded.count === 0)
      throw new AppError(409, 'CLAIM_NOT_PENDING', 'This claim is no longer pending');
    const receipt = await tx.instapayReceipt.findFirst({
      where: { storeId: args.storeId, claimId: claim.id },
      select: { id: true },
    });
    if (receipt) {
      await InstapayReceiptService.markReviewed(
        args.storeId,
        receipt.id,
        { status: 'rejected', note },
        args.actorId
      );
    }
    return !claim.planCode.startsWith('addon:');
  });
  const planEnds = isPlan ? await cancellationAfterRejection(args.storeId) : null;
  const time = isPlan && !planEnds ? await pauseDateAfterRejection(args.storeId) : null;
  await runBillingEffects([
    {
      kind: 'payment_rejected',
      storeId: args.storeId,
      note,
      ...time,
      ...(planEnds ? { planEnds } : {}),
    },
  ]);
}

// ─────────────────────────── manual payment ───────────────────────────────

export interface ManualPaymentInput {
  storeId: string;
  planCode: string;
  interval: BillingInterval;
  amountMinor: number;
  method: ManualMethod;
  /** The payer's transaction reference (InstaPay txn id, bank ref, receipt no.). */
  reference: string;
  paidAt: Date;
  /**
   * Omitted (the default) = the period rule (`manualPeriodFor`): never burns paid
   * days. Given = an explicit operator override (both must be set).
   */
  periodStart?: Date | null;
  periodEnd?: Date | null;
  actorId: string;
  claimId?: string;
  /**
   * Ruling BILLING-AMOUNT-GUARD-1: the amount must equal the charge for plan + interval (list price through the VAT
   * seam). A different amount (partial transfer, discount, typo) is refused unless the operator states why here; the
   * reason lands in the ledger row and the audit trail.
   */
  overrideAmountReason?: string | null;
  /**
   * The ledger is append-only, so a VOIDED payment keeps its key. To record the same
   * transfer reference for the right store, name the voided payment here: it must be a
   * voided manual payment with exactly this reference; it can be replaced once.
   */
  replacesVoidedEventId?: string | null;
  now?: Date;
}

export type ManualPaymentResult = {
  duplicate: boolean;
  billingEventId: string;
  periodStart?: Date;
  periodEnd?: Date;
  /** @internal receipts approved by this payment; consumed (and stripped) by recordManualPayment */
  approvedReceiptIds?: string[];
  /** @internal what became of the merchant's cancellation, for their message; stripped like the one above */
  cancellation?: 'stays' | 'removed';
  /** @internal a repeated approval opened the plan again (`reopenPaidPlan`); stripped too */
  reopened?: boolean;
};

/**
 * A repeated approval of a payment we already recorded: if the plan was closed inside the very period that payment bought, and
 * no money went back, the plan runs again for that same period (no new days). Once it runs there is nothing to repair.
 */
async function reopenPaidPlan(
  tx: Tx,
  paid: {
    id: string;
    storeId: string;
    type: string;
    status: string;
    planCode: string | null;
    billingInterval: string | null;
    forPeriodEnd: Date | null;
    createdAt: Date;
  },
  now: Date
): Promise<boolean> {
  const { storeId, forPeriodEnd, planCode } = paid;
  if (paid.type !== 'manual_payment' || paid.status !== 'succeeded') return false;
  if (!planCode || !forPeriodEnd || forPeriodEnd <= now) return false;
  const closed = { storeId, status: 'canceled' as const, currentPeriodEnd: forPeriodEnd };
  const sub = await tx.storeSubscription.findFirst({ where: closed });
  if (!sub) return false;
  const refund = await tx.billingEvent.findFirst({
    where: { storeId, relatedEventId: paid.id, type: 'refund', status: 'succeeded' },
    select: { id: true },
  });
  if (refund) return false;
  const claim = await tx.manualPaymentClaim.findFirst({
    where: { storeId, billingEventId: paid.id },
    select: { createdAt: true },
  });
  const { count } = await tx.storeSubscription.updateMany({
    where: closed,
    data: {
      planCode,
      status: 'active',
      ...(paid.billingInterval ? { billingInterval: paid.billingInterval } : {}),
      billingAnchorDay: (sub.currentPeriodStart ?? forPeriodEnd).getUTCDate(),
      cancelAtPeriodEnd: cancellationStays(sub, claim?.createdAt ?? paid.createdAt),
    },
  });
  return count > 0;
}

/** An explicit manual period longer than this many intervals is refused outright (a typo or abuse, not a prepay). */
const MAX_MANUAL_PERIOD_INTERVALS = 120;

/**
 * Super-admin "Record manual payment & activate". ONE store-scoped transaction:
 * the ledger row (UNIQUE idempotency key = method + payer reference), the
 * subscription period, the store's plan tier, the claim confirmation and the
 * receipt approval. A repeat with the same reference changes nothing and returns the
 * first row. Effects (restore an `unpaid` suspension, re-apply the store allowance,
 * caches, the merchant's "payment confirmed" notice) run after the commit.
 */
export async function recordManualPayment(input: ManualPaymentInput): Promise<ManualPaymentResult> {
  const now = input.now ?? new Date();
  const reference = input.reference.trim();
  if (reference.length < 3 || reference.length > 100) {
    throw new AppError(400, 'INVALID_REFERENCE', 'Enter the payment reference');
  }
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new AppError(400, 'INVALID_AMOUNT', 'The amount must be a positive number of piastres');
  }
  const explicit = !!input.periodStart || !!input.periodEnd;
  if (explicit && !(input.periodStart && input.periodEnd)) {
    throw new AppError(400, 'INVALID_PERIOD', 'Give both the period start and end, or neither');
  }
  if (explicit && !(input.periodEnd!.getTime() > input.periodStart!.getTime())) {
    throw new AppError(400, 'INVALID_PERIOD', 'The period must end after it starts');
  }
  if (input.claimId) {
    // An add-on claim is approved by `approveAddonClaim` only: through this plan path it would activate a plan.
    const c = await withStore(input.storeId, tx =>
      tx.manualPaymentClaim.findFirst({
        where: { id: input.claimId, storeId: input.storeId },
        select: { planCode: true },
      })
    );
    if (c?.planCode.startsWith('addon:'))
      throw new AppError(
        409,
        'USE_ADDON_APPROVAL',
        'This claim is for an add-on: approve it with Approve add-on'
      );
  }
  const { plan, price } = await loadPayablePlan(input.planCode, input.interval);
  const overrideReason = input.overrideAmountReason?.trim() || null;
  if (overrideReason && (overrideReason.length < 3 || overrideReason.length > 300)) {
    throw new AppError(400, 'INVALID_OVERRIDE_REASON', 'Give a short reason (3-300 characters)');
  }
  let key = manualPaymentKey(input.method, reference);
  if (input.replacesVoidedEventId) {
    const vStore = await getEntityStoreId('billing_event', input.replacesVoidedEventId);
    const voided = vStore
      ? await withStore(vStore, async tx => {
          const ev = await tx.billingEvent.findUnique({
            where: { id: input.replacesVoidedEventId!, storeId: vStore },
          });
          const voidRow = await tx.billingEvent.findUnique({
            where: {
              idempotencyKey: `manual-void:${input.replacesVoidedEventId}`,
              storeId: vStore,
            },
          });
          return ev && voidRow && ev.type === 'manual_payment' && ev.status === 'refunded'
            ? ev
            : null;
        })
      : null;
    if (!voided || voided.idempotencyKey !== key) {
      throw new AppError(
        409,
        'NOT_A_VOIDED_PAYMENT',
        'That payment was not voided, or it has a different reference'
      );
    }
    key = `${key}:after-void:${voided.id}`;
  }
  // The money received is the gross: carve Ebda's VAT (if ON) out of it for the ledger.
  const paidVat = ledgerVat(vatOfPaidAmount(input.amountMinor, await resolvePlatformVat()));
  // Runs from the super-admin route with no store scope: resolve the store through
  // the definer (any status), then do the writes inside withStore below.
  const store = await lookupStore({ id: input.storeId }, ['active', 'inactive', 'suspended']);
  if (!store) throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found');
  await assertPayableStore(input.storeId);

  // The Postgres half of a manual payment: the tier on `stores`, the merchant's claim and the receipt behind it. Every
  // statement is idempotent on the event id, so a retry (and the heal below) repeats it safely.
  const pgHalf = async (tx: Tx, eventId: string): Promise<string[]> => {
    await storeUpdate(tx, { where: { id: input.storeId }, data: { plan: plan.featureTier } });
    // Confirm the merchant's claim: the named one, or the pending one with this reference.
    await tx.manualPaymentClaim.updateMany({
      where: {
        storeId: input.storeId,
        status: 'pending',
        NOT: { planCode: { startsWith: 'addon:' } },
        ...(input.claimId
          ? { id: input.claimId }
          : {
              method: input.method,
              payerReference: {
                in: [reference, normalizeInstapayReference(reference) ?? reference],
              },
            }),
      },
      data: {
        status: 'confirmed',
        reviewedBy: input.actorId,
        reviewedAt: now,
        billingEventId: eventId,
      },
    });
    // ...and the receipt behind it: approved by the super-admin (the human approval).
    const confirmed = await tx.manualPaymentClaim.findMany({
      where: { storeId: input.storeId, billingEventId: eventId },
      select: { id: true },
    });
    let approvedReceiptIds: string[] = [];
    if (confirmed.length) {
      approvedReceiptIds = await InstapayReceiptService.approveSubmitted(
        tx,
        input.storeId,
        { claimIds: confirmed.map(c => c.id) },
        input.actorId,
        now
      );
    }
    return approvedReceiptIds;
  };

  // INSTAPAY-AUTO-1 (review I2): a person's confirmation claims the receipt in the platform-global duplicate index BEFORE money moves. A
  // receipt already claimed elsewhere (another merchant, Ebda Chat) is refused; an index outage lets it through with a P1; no index bound = today's path.
  // A claim this call made is released if the payment then fails.
  // A payment already recorded under this key is a replay: it skips the pre-check (a repeat approval stays idempotent, and "reopen a paid
  // plan" still works when the history backfill burned the receipt).
  const alreadyRecorded = await withStore(input.storeId, (tx: Tx) =>
    tx.billingEvent.findUnique({
      where: { idempotencyKey: key, storeId: input.storeId },
      select: { id: true },
    })
  );
  const preclaim =
    !alreadyRecorded && input.actorId !== 'system:auto-confirm' && input.method === 'instapay'
      ? await (
          await import('./instapay-auto-confirm.service.js')
        ).preclaimForHumanConfirm({
          storeId: input.storeId,
          claimId: input.claimId ?? null,
          reference,
          replacesVoidedEventId: input.replacesVoidedEventId ?? null,
          actorId: input.actorId,
        })
      : null;
  let recordedInD1 = false;
  const result = await withStore(input.storeId, async (tx: Tx) => {
    const existing = await tx.billingEvent.findUnique({
      where: { idempotencyKey: key, storeId: input.storeId },
    });
    if (existing) {
      recordedInD1 = true; // a payment stands under this key: a hold made by this call is never freed
      // The automatic path never repeats the claim/receipt half against a VOIDED payment (an early renewal voided without keepReference):
      // it answers the duplicate and the caller gives the claim back to a person.
      if (input.actorId === 'system:auto-confirm' && existing.status !== 'succeeded')
        return { duplicate: true, billingEventId: existing.id } as ManualPaymentResult;
      // D1: the ledger row is committed BEFORE the Postgres half, so a replay may be the retry of a request whose
      // Postgres half failed. Repeat it (idempotent) while the subscription is still on this payment's plan, never
      // after the store moved on (a stale replay must not drag stores.plan back).
      const reopened = existing.planCode === plan.code && (await reopenPaidPlan(tx, existing, now));
      if (reopened) {
        await pgHalf(tx, existing.id);
      } else if (await onD1()) {
        const current = await tx.storeSubscription.findUnique({
          where: { storeId: input.storeId },
        });
        if (current?.planCode === plan.code && current.status === 'active')
          await pgHalf(tx, existing.id);
      }
      return { duplicate: true, billingEventId: existing.id, reopened } as ManualPaymentResult;
    }
    // Ruling BILLING-AMOUNT-GUARD-1 - AFTER the replay check above, so a retry of an already recorded payment returns
    // `duplicate` even when the price has moved since. The expected amount is what the merchant was told and the receipt
    // was checked against: the stored claim's amount (named, or the pending one with this reference); the current list
    // price only when there is no claim.
    const claim = await tx.manualPaymentClaim.findFirst({
      where: {
        storeId: input.storeId,
        ...(input.claimId
          ? { id: input.claimId }
          : {
              status: 'pending',
              method: input.method,
              payerReference: {
                in: [reference, normalizeInstapayReference(reference) ?? reference],
              },
            }),
      },
      select: { amountMinor: true, billingInterval: true, createdAt: true },
    });
    // (createdAt also decides what the claim was quoted as, below)
    // Ruling BILLING-AMOUNT-GUARD-1 + PERIOD-INTERVALS-1. Row lock first: a free-month grant (grants.service) moves
    // currentPeriodEnd under the same lock, so the period computed below is never from a read a grant is about to change.
    await lockSubscription(tx, input.storeId);
    const sub = await tx.storeSubscription.findUnique({ where: { storeId: input.storeId } });
    const stayedOpen = await receiptWaitedOpen(tx, input.storeId);
    // PLAN-AI-1 (Ruling G35-PRORATE-1): a higher plan paid inside a paid, running period is the prorated difference with the
    // period kept, like the card path. An operator's explicit period keeps today's full-price rule.
    const manualQuote = await manualPlanQuote({
      storeId: input.storeId,
      sub,
      planCode: plan.code,
      interval: input.interval,
      newPriceMinor: price,
      now,
      stayedOpen,
      inTx: tx,
    });
    const claimRead = claim
      ? await claimTerms({
          storeId: input.storeId,
          sub,
          planCode: plan.code,
          interval: input.interval,
          newPriceMinor: price,
          now,
          stayedOpen,
          inTx: tx,
          claim,
        })
      : null;
    // an operator's explicit period sets the period, never what the claim's money is worth
    const terms = explicit ? null : claimRead;
    const fullMinor = (await chargeFor(price)).totalMinor;
    const paidInFull = !!terms?.paidInFull;
    const prorated = terms ? terms.prorated : !explicit && manualQuote.basis === 'prorated';
    const rule =
      terms ??
      (prorated
        ? { periodStart: manualQuote.periodStart, periodEnd: manualQuote.periodEnd }
        : manualPeriodFor(sub, input.interval, now, stayedOpen));
    const { periodStart, periodEnd } = explicit
      ? { periodStart: input.periodStart!, periodEnd: input.periodEnd! }
      : rule;
    // Paid time is counted from where it RESUMES (`rule.periodStart` = max(now, current paid end, trial end), read under the
    // row lock above) to `periodEnd`, never from the operator's own `periodStart` (a future start or a gap would be free).
    let periodIntervals = 1;
    let expectedAmountMinor: number;
    if (claim) {
      // A claim fixes BOTH amount and period: what the merchant was quoted for ONE interval of the claim's own billing
      // interval. An explicit period longer than that is refused, and a reason does NOT lift it (a different period needs
      // its own claim); the amount reason below still covers a deliberate amount difference.
      const claimInterval: BillingInterval = isInterval(claim.billingInterval)
        ? claim.billingInterval
        : input.interval;
      if (explicit && intervalsCovered(rule.periodStart, periodEnd, claimInterval, 2) > 1) {
        throw new AppError(
          409,
          'PERIOD_NOT_IN_CLAIM',
          'This claim pays for one billing period. Record a longer period against a new claim.',
          { claimIntervals: 1 }
        );
      }
      expectedAmountMinor = claimRead?.expectedAmountMinor ?? claim.amountMinor;
    } else {
      // No claim: the list price for EVERY interval of the explicit period, so a 12-month period cannot ride on a 1-month payment.
      if (explicit) {
        periodIntervals = intervalsCovered(
          rule.periodStart,
          periodEnd,
          input.interval,
          MAX_MANUAL_PERIOD_INTERVALS
        );
        if (periodIntervals > MAX_MANUAL_PERIOD_INTERVALS) {
          throw new AppError(400, 'INVALID_PERIOD', 'The period is too long for a manual payment');
        }
      }
      expectedAmountMinor = prorated
        ? manualQuote.expectedAmountMinor
        : fullMinor * periodIntervals;
    }
    if (input.amountMinor !== expectedAmountMinor && !overrideReason) {
      throw new AppError(
        409,
        'AMOUNT_MISMATCH',
        'The amount is not what this payment was quoted at. Check it, or give a reason to record it anyway.',
        {
          expectedAmountMinor,
          amountMinor: input.amountMinor,
          ...(!claim && explicit ? { periodIntervals } : {}),
        }
      );
    }
    // QA-123 (b): a downgrade is not paid for a year ahead; an operator who really means it gives the period explicitly.
    if (
      !explicit &&
      !prorated && // a prorated upgrade pays LESS than the current plan's price, but it is an upgrade, never "not due"
      (await paymentNotDueYet(sub, { planCode: plan.code, amountMinor: input.amountMinor }, now))
    ) {
      throw new AppError(
        409,
        'PAYMENT_NOT_DUE_YET',
        'This plan change starts when the current plan ends, so there is nothing to pay yet'
      );
    }
    // D1: the event id is derived from the idempotency key, so a retry after a partial run reuses it; the D1 write is the
    // FIRST change (fail closed), the idempotent Postgres half follows (Ruling NZ-10-2).
    const d1 = await onD1();
    const eventId = d1
      ? deterministicUuid(`manual-payment:${input.storeId}:${key}`)
      : crypto.randomUUID();
    const ledgerRaw = {
      method: input.method,
      paidAt: input.paidAt.toISOString(),
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
      ...(prorated ? { prorated: true } : {}),
      periodRule: explicit
        ? 'operator_override'
        : prorated
          ? 'prorated_upgrade_keeps_period (G35-PRORATE-1)'
          : paidInFull
            ? 'full_price_upgrade_starts_now'
            : stayedOpen
              ? `max(current_end, now - ${MAX_PAID_WAITING_DAYS} days) (receipt waited, store open)`
              : 'max(now, current_end)',
      previousPeriodEnd: sub?.currentPeriodEnd?.toISOString() ?? null,
      previousStatus: sub?.status ?? null,
      // what this payment is about to overwrite: a full void puts the subscription back to exactly this (recordManualRefund, payment-snapshot.ts)
      previousSub: snapshotSubscription(sub),
      recordedBy: input.actorId,
      ...(explicit ? { periodIntervals } : {}),
      ...(input.amountMinor !== expectedAmountMinor
        ? { expectedAmountMinor, amountOverrideReason: overrideReason }
        : {}),
    };
    const hasCard = !!sub?.provider && !!sub?.providerPaymentMethodRef;
    const billingMethod = sub?.billingMethod === 'instapay' || !hasCard ? 'instapay' : 'card';
    const data = {
      planCode: plan.code,
      status: 'active' as const,
      billingInterval: input.interval,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      // keep the cycle's anchor day; the first paid period anchors on its own start (M-125)
      billingAnchorDay:
        !explicit &&
        sub?.billingAnchorDay &&
        (prorated || sub.currentPeriodEnd?.getTime() === periodStart.getTime())
          ? sub.billingAnchorDay
          : periodStart.getUTCDate(),
      trialEndsAt: null,
      pendingPlanCode: null,
      pendingBillingInterval: null, // the paid interval is now the current one (BILLING-INTERVAL-PENDING-1)
      // RECEIPT-THEN-CANCEL-1: receipt first, cancel second = the paid period runs, then the plan ends. Cancel first, or a
      // payment recorded by hand without a receipt = the plan goes on, as before.
      cancelAtPeriodEnd: cancellationStays(sub, claim?.createdAt),
      dunningAttempts: 0,
      nextRetryAt: null,
      billingMethod,
    };
    // what this payment SETS (the "after" of the snapshot): a void restores only while the subscription still equals it (payment-snapshot.ts)
    const ledgerRawFull = { ...ledgerRaw, afterSub: snapshotSubscription(data) };
    if (d1) {
      // FAIL CLOSED: the D1 write comes FIRST, before any Postgres change. A reference another store already holds, a
      // lost compare-and-set or any D1 error is refused here, with stores.plan, the claim and the receipt untouched.
      const holder = await idempotencyKeyStoreD1(key);
      if (holder && holder !== input.storeId)
        throw new AppError(
          409,
          'REFERENCE_USED_ELSEWHERE',
          'This reference was recorded for another store'
        );
      recordedInD1 = true; // unsure until it answers: a timeout after the write landed must keep the hold
      const outcome = await commitManualPaymentD1({
        eventId,
        idempotencyKey: key,
        storeId: input.storeId,
        subscriptionId: sub?.id ?? null,
        planCode: plan.code,
        interval: input.interval,
        periodStart,
        periodEnd,
        amountMinor: input.amountMinor,
        providerRef: reference,
        vatMinor: paidVat.vatMinor,
        vat: paidVat.vat ?? null,
        raw: ledgerRawFull,
        anchorDay: data.billingAnchorDay,
        billingMethod,
        cancelAtPeriodEnd: data.cancelAtPeriodEnd,
        expectedSubUpdatedAt: sub?.updatedAt ?? null,
        now,
      });
      if (outcome === 'conflict') {
        recordedInD1 = false; // the compare-and-set lost: nothing was written
        const racer = await idempotencyKeyStoreD1(key);
        if (racer && racer !== input.storeId)
          throw new AppError(
            409,
            'REFERENCE_USED_ELSEWHERE',
            'This reference was recorded for another store'
          );
        throw new AppError(
          409,
          'SUBSCRIPTION_CHANGED',
          'The subscription changed while this payment was being recorded; retry',
          { retryable: true }
        );
      }
      if (outcome === 'duplicate') {
        await pgHalf(tx, eventId);
        return { duplicate: true, billingEventId: eventId } as ManualPaymentResult;
      }
    } else {
      const { count } = await tx.billingEvent.createMany({
        data: [
          {
            id: eventId,
            storeId: input.storeId,
            subscriptionId: sub?.id ?? null,
            type: 'manual_payment',
            planCode: plan.code,
            billingInterval: input.interval,
            forPeriodEnd: periodEnd,
            amountMinor: input.amountMinor,
            currency: 'EGP',
            provider: 'manual',
            providerRef: reference,
            idempotencyKey: key,
            status: 'succeeded',
            vatMinor: paidVat.vatMinor,
            vat: paidVat.vat ? (paidVat.vat as unknown as Prisma.InputJsonValue) : undefined,
            raw: ledgerRawFull,
          },
        ],
        skipDuplicates: true,
      });
      if (count === 0) {
        // The key exists but is not visible in this store's scope: the same
        // reference was recorded for ANOTHER store (strict RLS hides it). Refuse.
        const winner = await tx.billingEvent.findUnique({
          where: { idempotencyKey: key, storeId: input.storeId },
        });
        if (!winner) {
          throw new AppError(
            409,
            'REFERENCE_USED_ELSEWHERE',
            'This reference was recorded for another store'
          );
        }
        recordedInD1 = true;
        return { duplicate: true, billingEventId: winner.id } as ManualPaymentResult;
      }
      if (sub) {
        await tx.storeSubscription.update({ where: { storeId: input.storeId }, data });
      } else {
        await tx.storeSubscription.create({ data: { storeId: input.storeId, ...data } });
      }
    }
    let approvedReceiptIds: string[];
    try {
      approvedReceiptIds = await pgHalf(tx, eventId);
    } catch (err) {
      // D1 already holds the ledger row + subscription: the retry (same key) repeats this half.
      if (d1) {
        recordedInD1 = true; // the reference was USED: never free it (M13)
        void sendAlert({
          level: 'p1',
          title: 'Billing: manual payment recorded in D1 but the Postgres half failed',
          body: `store ${input.storeId}, key ${key}, event ${eventId}. Retry the same request (idempotent).`,
        }).catch(() => undefined);
      }
      throw err;
    }
    return {
      duplicate: false,
      billingEventId: eventId,
      periodStart,
      periodEnd,
      approvedReceiptIds,
      cancellation: data.cancelAtPeriodEnd
        ? ('stays' as const)
        : sub?.cancelAtPeriodEnd
          ? ('removed' as const)
          : undefined,
    };
  }).catch(async err => {
    if (!recordedInD1) await preclaim?.release();
    throw err;
  });

  // Also for a replay: it may just have written the plan that the first try could not (the heal above).
  await afterPlanChange(input.storeId);
  if (!result.duplicate) {
    await reconcileStoreAccess(input.storeId);
    await runBillingEffects([
      {
        kind: 'payment_confirmed',
        storeId: input.storeId,
        planCode: plan.code,
        periodEnd: result.periodEnd!,
        billingEventId: result.billingEventId,
        ...(result.cancellation ? { cancellation: result.cancellation } : {}),
      },
      { kind: 'subscription_paid', storeId: input.storeId, billingEventId: result.billingEventId },
    ]);
  } else {
    // A replay of a recorded payment (a retry after a half-finished run, the stuck sweep) ends with the same guarantee: a store that
    // paid is not left suspended. The subscription row is finished first, from the recorded payment (the Postgres half never ran on
    // the attempt that died), then the effect lifts the pause and is retried and reported if it keeps failing (PAY-REOPENS-NOW-1222).
    await healSubscriptionFromRecord(input.storeId, result.billingEventId);
    await runBillingEffects([{ kind: 'payment_recorded', storeId: input.storeId }]);
  }
  // Caches and store access follow the plan; the merchant already got the message that the payment arrived.
  if (result.reopened) await runBillingEffects([{ kind: 'plan_changed', storeId: input.storeId }]);
  const {
    approvedReceiptIds: _internal,
    cancellation: _told,
    reopened: _reopened,
    ...publicResult
  } = result;
  return publicResult;
}

/**
 * A replay can find the payment recorded and the subscription still suspended: the first attempt died between the D1 ledger write and
 * the Postgres half (the claim UPDATE is the usual place), so the row that makes a store "paid" exists and the row a shopper's access
 * reads does not. This finishes it, from the recorded payment itself.
 *
 * Three rules make it safe:
 * - it never lifts a hold that is not billing's: a store the platform holds (abuse, a closure, anything the deletion rules protect)
 *   is left exactly as it is and said so in the log;
 * - the period comes from the recorded row, never from `now`, so a replay of an old payment cannot extend a period and replaying
 *   twice lands on the same one;
 * - a subscription already in good standing is left alone, and a canceled one keeps going through `reopenPaidPlan`, which has its own
 *   refund and period rules.
 */
async function healSubscriptionFromRecord(storeId: string, billingEventId: string): Promise<void> {
  try {
    const store = await withStore(storeId, tx =>
      tx.store.findUnique({
        where: { id: storeId },
        select: { billingSuspendedReason: true, platformSuspendedReason: true },
      })
    );
    if (!store) {
      logger.warn({ storeId, billingEventId }, '[billing] replay heal: no store row readable');
      return;
    }
    // warn, not info: this line is how a failing retry explains itself in CI, where info is not printed
    logger.warn(
      {
        storeId,
        billingEventId,
        billing: store.billingSuspendedReason,
        platform: store.platformSuspendedReason,
      },
      '[billing] replay heal: store facts'
    );
    if (store.platformSuspendedReason) {
      logger.info(
        { storeId, reason: store.platformSuspendedReason },
        '[billing] a replay leaves the platform hold alone'
      );
      return;
    }
    if (store.billingSuspendedReason !== 'unpaid') return;
    const paid = await withStore(storeId, tx =>
      tx.billingEvent.findFirst({
        where: { id: billingEventId, storeId },
        select: {
          status: true,
          planCode: true,
          billingInterval: true,
          forPeriodEnd: true,
        },
      })
    );
    if (!paid) {
      logger.warn(
        { storeId, billingEventId },
        '[billing] replay: the recorded payment is not readable here'
      );
      return;
    }
    if (paid.status !== 'succeeded' || !paid.forPeriodEnd) return;
    if (paid.forPeriodEnd.getTime() <= Date.now()) return;
    const sub = await withStore(storeId, tx =>
      tx.storeSubscription.findUnique({
        where: { storeId },
        select: { status: true, currentPeriodEnd: true },
      })
    );
    if (!sub) return;
    if (['active', 'trialing', 'comped'].includes(sub.status)) {
      // The first attempt wrote the subscription and then died before it lifted the hold (it failed on the claim update
      // after the ledger commit). The payment stands and the row it wrote is the proof, so the store must not stay
      // suspended: this is the same restore the completed path does below.
      logger.info(
        { storeId, billingEventId, status: sub.status },
        '[billing] replay: the subscription already stands, lifting the billing hold'
      );
      await restoreFromBilling(storeId, 'unpaid');
      return;
    }
    if (sub.status === 'canceled') return;
    const { count } = await withStore(storeId, tx =>
      tx.storeSubscription.updateMany({
        where: { storeId, status: sub.status },
        data: {
          status: 'active',
          ...(paid.planCode ? { planCode: paid.planCode } : {}),
          ...(isInterval(paid.billingInterval) ? { billingInterval: paid.billingInterval } : {}),
          currentPeriodEnd: paid.forPeriodEnd as Date,
        },
      })
    );
    if (count === 0) {
      // the row changed between the read and the update: the heal finished nothing, so the pause stays. Opening a store on a
      // subscription this function never completed is the one thing it must not do.
      logger.warn(
        { storeId, billingEventId },
        '[billing] replay: the subscription changed under the heal, the pause stays'
      );
      return;
    }
    logger.info(
      { storeId, billingEventId },
      '[billing] replay finished the subscription the first attempt left suspended'
    );
    await restoreFromBilling(storeId, 'unpaid');
  } catch (err) {
    logger.warn({ err, storeId }, '[billing] a replay could not heal the subscription');
  }
}

/** A stable UUID (v4 shape) derived from `seed`, so a retried operation reuses the id it chose the first time. */
function deterministicUuid(seed: string): string {
  const h = crypto.createHash('sha256').update(seed).digest('hex');
  const variant = ((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

// ───────────────────────── manual refund / void ───────────────────────────

export interface ManualRefundInput {
  /** The `manual_payment` ledger row. */
  eventId: string;
  /**
   * refund = money went back to the payer outside Ebda (a refund transfer exists);
   * void = the payment was recorded in error (wrong store, never arrived): the
   * whole amount is reversed, the merchant's receipt/claim reference is freed, and the
   * same reference can be recorded for the right store with `replacesVoidedEventId`.
   */
  kind: 'refund' | 'void';
  /** refund: the refund transfer's reference (idempotency key). void: optional. */
  reference?: string | null;
  refundedAt: Date;
  /** Who received the refund, exactly as shown on the refund receipt. */
  recipientName?: string | null;
  /** refund: defaults to the remaining amount. void: always the remaining amount. */
  amountMinor?: number | null;
  note: string;
  /** Override where the paid period now ends; default = full reversal -> the period start it bought. */
  newPeriodEnd?: Date | null;
  screenshot?: Buffer | null;
  actorId: string;
  /**
   * INSTAPAY-AUTO-1 ("not received" revert): when this void takes back the period the store is currently on and that leaves it overdue,
   * the store goes `past_due` with `nextRetryAt = graceUntil` (the cycle suspends it then if unpaid) instead of the default grace.
   * Omitted = unchanged behaviour.
   */
  graceUntil?: Date | null;
  /** INSTAPAY-AUTO-1: a void that keeps the claim's payer reference (it stays burned, never reusable). Omitted = the reference is freed. */
  keepReference?: boolean;
  now?: Date;
}

/**
 * Super-admin "Record manual refund / void" for an InstaPay (manual) subscription
 * payment (audit M1). No money moves here: the refund happened outside Ebda; this
 * RECORDS it, idempotent on the refund reference (void: one per payment), and adjusts
 * the paid period. Audit-logged by the route.
 */
async function recordManualRefundInner(input: ManualRefundInput) {
  const now = input.now ?? new Date();
  const note = input.note.trim();
  if (note.length < 3) throw new AppError(400, 'REASON_REQUIRED', 'Write why');
  const storeId = await getEntityStoreId('billing_event', input.eventId);
  if (!storeId) throw new AppError(404, 'CHARGE_NOT_FOUND', 'Payment not found');
  let refundRef: string | null = null;
  if (input.kind === 'refund') {
    refundRef = normalizeInstapayReference(input.reference);
    if (!refundRef) {
      throw new AppError(400, 'INVALID_REFERENCE', 'The refund reference is 8 to 20 digits');
    }
    if (!input.recipientName?.trim()) {
      throw new AppError(400, 'RECIPIENT_REQUIRED', 'Write the name shown on the refund receipt');
    }
  }
  const key =
    input.kind === 'refund' ? `manual-refund:${refundRef}` : `manual-void:${input.eventId}`;

  let screenshotKey: string | null = null;
  if (input.screenshot?.length) {
    const mime = sniffReceiptMime(input.screenshot);
    if (!mime) throw new AppError(400, 'INVALID_FILE_TYPE', 'Upload a JPG, PNG or WebP screenshot');
    screenshotKey = (
      await StorageService.putPrivate(input.screenshot, {
        storeId,
        folder: 'instapay-refunds',
        ext: mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg',
        contentType: mime,
      })
    ).key;
  }

  const out = await withStore(storeId, async tx => {
    const existing = await tx.billingEvent.findUnique({ where: { idempotencyKey: key, storeId } });
    if (existing) {
      if (existing.relatedEventId !== input.eventId) {
        throw new AppError(
          409,
          'REFERENCE_USED_ELSEWHERE',
          'This refund reference was already recorded'
        );
      }
      return {
        duplicate: true,
        refundEventId: existing.id,
        periodEnd: null as Date | null,
        voidedEventId: null as string | null,
      };
    }
    const charge = await tx.billingEvent.findUnique({ where: { id: input.eventId, storeId } });
    if (!charge || charge.type !== 'manual_payment') {
      throw new AppError(404, 'CHARGE_NOT_FOUND', 'Manual payment not found');
    }
    if (!['succeeded', 'refunded'].includes(charge.status)) {
      throw new AppError(409, 'NOT_REFUNDABLE', 'Only a recorded payment can be refunded');
    }
    const prior = await tx.billingEvent.aggregate({
      where: { storeId, relatedEventId: charge.id, type: 'refund', status: 'succeeded' },
      _sum: { amountMinor: true },
    });
    const remaining = charge.amountMinor - (prior._sum.amountMinor ?? 0);
    if (remaining <= 0)
      throw new AppError(409, 'ALREADY_REFUNDED', 'This payment is fully refunded');
    const amount = input.kind === 'void' ? remaining : (input.amountMinor ?? remaining);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > remaining) {
      throw new AppError(
        400,
        'INVALID_REFUND_AMOUNT',
        `Refund must be between 1 and ${remaining} piastres`
      );
    }
    const vatMinor = charge.vatMinor
      ? Math.round((charge.vatMinor * amount) / charge.amountMinor)
      : 0;
    const raw = (charge.raw ?? {}) as Record<string, unknown>;
    const fullReversal =
      amount === remaining && (prior._sum.amountMinor ?? 0) + amount >= charge.amountMinor;

    // FOUNDING-3: a full reversal also takes back the free months this payment earned, BEFORE the period is read
    // below, so `ownsCurrentPeriod` sees the end the payment itself set (a granted month would hide it).
    if (fullReversal) await revokeGrantsForEvent(tx, charge.id, 'payment_refunded', now, storeId);
    // Period: a full reversal gives back exactly the time it bought; a partial
    // refund changes the period only when the operator says so.
    const sub = await tx.storeSubscription.findUnique({ where: { storeId } });
    let periodEnd: Date | null = null;
    const boughtStart = typeof raw.periodStart === 'string' ? new Date(raw.periodStart) : null;
    const target = input.newPeriodEnd ?? (fullReversal ? boughtStart : null);
    const ownsCurrentPeriod =
      !!sub?.currentPeriodEnd &&
      !!charge.forPeriodEnd &&
      sub.currentPeriodEnd.getTime() === charge.forPeriodEnd.getTime();
    if (
      sub &&
      target &&
      ['active', 'past_due'].includes(sub.status) &&
      (ownsCurrentPeriod || input.newPeriodEnd)
    ) {
      periodEnd = target;
      const overdue = target.getTime() <= now.getTime();
      // A full reversal of the payment that owns a still-running period puts the subscription back to the snapshot taken when the payment was
      // recorded (payment-snapshot.ts): plan, interval, the plan the merchant had CHOSEN, period, status, everything the payment overwrote, in
      // this one place. Only while the store is STILL on what THIS payment set (a later plan change or payment is never undone from here; an
      // alert says the plan was left alone). A ledger row written before the snapshot existed carries none and is left as it was.
      // ...and only while EVERY snapshotted field still equals what this payment set (not just plan and interval): a cancellation, a plan change
      // or a dunning step made since is never undone from here. An operator's explicit "Paid until" (newPeriodEnd) wins over the automatic
      // result: nothing is restored, the store stays as it is until that date.
      const stillOnIt = unchangedSincePayment(sub, raw.afterSub);
      const snapshot =
        fullReversal && !overdue && !input.newPeriodEnd ? restoreDataFrom(raw.previousSub) : null;
      if (snapshot && !stillOnIt)
        void sendAlert({
          level: 'p1',
          title: 'Billing: a void left the plan alone, the store has moved on',
          body: `store ${storeId}, payment ${charge.id}: the subscription changed after it (it bought ${charge.planCode}, the store is on ${sub.planCode}); nothing was restored, check the plan by hand.`,
        }).catch(() => undefined);
      const restore = snapshot && ownsCurrentPeriod && stillOnIt ? snapshot : null;
      const restoredPlan = restore
        ? await tx.plan.findUnique({ where: { code: restore.planCode as string } })
        : null;
      if (restoredPlan)
        await storeUpdate(tx, { where: { id: storeId }, data: { plan: restoredPlan.featureTier } });
      await tx.storeSubscription.update({
        where: { storeId },
        data: {
          ...(restoredPlan ? restore : {}),
          ...(overdue
            ? {
                currentPeriodEnd: target,
                status: 'past_due',
                nextRetryAt: input.graceUntil
                  ? input.graceUntil
                  : new Date(
                      Math.max(now.getTime(), addDays(target, INSTAPAY_GRACE_DAYS).getTime())
                    ),
                ...(input.graceUntil ? { dunningAttempts: 0 } : {}),
              }
            : { currentPeriodEnd: target }),
        },
      });
    }

    const refundId = crypto.randomUUID();
    await tx.billingEvent.create({
      data: {
        id: refundId,
        storeId,
        subscriptionId: charge.subscriptionId,
        type: 'refund',
        planCode: charge.planCode,
        billingInterval: charge.billingInterval,
        amountMinor: amount,
        currency: charge.currency,
        provider: 'manual',
        providerRef: refundRef,
        idempotencyKey: key,
        status: 'succeeded',
        relatedEventId: charge.id,
        vatMinor,
        raw: {
          kind: input.kind,
          refundReference: input.reference?.trim() || null,
          refundedAt: input.refundedAt.toISOString(),
          recipientName: input.recipientName?.trim() || null,
          note,
          screenshotKey,
          previousPeriodEnd: sub?.currentPeriodEnd?.toISOString() ?? null,
          newPeriodEnd: periodEnd?.toISOString() ?? null,
          recordedBy: input.actorId,
        },
      },
    });
    if (fullReversal) {
      await tx.billingEvent.update({
        where: { id: charge.id, storeId },
        data: {
          status: 'refunded',
          // A void frees the transfer reference so it can be recorded for the right store.
        },
      });
    }
    if (input.kind === 'void') {
      const claims = await tx.manualPaymentClaim.findMany({
        where: { storeId, billingEventId: charge.id },
      });
      for (const c of claims) {
        await tx.manualPaymentClaim.update({
          where: { id: c.id, storeId },
          data: {
            ...(input.keepReference
              ? {}
              : { payerReference: freedReference(c.payerReference, c.id, 'voided') }),
            reviewNote: `voided: ${note}`.slice(0, 500),
          },
        });
        await InstapayReceiptService.voidByClaim(storeId, c.id, note, input.actorId, {
          keepReference: input.keepReference === true,
        });
      }
    }
    return {
      duplicate: false,
      refundEventId: refundId,
      periodEnd,
      voidedEventId: input.kind === 'void' ? charge.id : null,
    };
  }).catch(async err => {
    if (screenshotKey) {
      await StorageService.deletePrivate(screenshotKey).catch(() => undefined);
    }
    throw err;
  });
  if (!out.duplicate) {
    // the plan may have been given back above (an unpaid upgrade): the remembered store lookup must not keep the old plan
    await afterStatusChange(storeId).catch(() => undefined);
    // the plan write above (an upgrade given back) is followed like every other plan write: the owner's allowance and the child stores that
    // mirror this parent's plan are brought back in line
    await reconcileStoreAccess(storeId).catch(() => undefined);
    await featureService.invalidateCache(storeId).catch(() => undefined);
    await restoreRevokedGrants().catch(() => undefined); // a referrer's side lives in another tenant
  }
  return { ...out, storeId };
}

// The D1 reference claims these free (Ruling INSTAPAY-DO-1) are released only after the transaction commits.
export const rejectClaim = async (args: Parameters<typeof rejectClaimInner>[0]) => {
  const out = await withClaimReleases(() => rejectClaimInner(args));
  // INSTAPAY-AUTO-1: a rejected claim frees the global dedupe entries its waiting decision held (never an auto-confirmed one).
  const { releaseDedupeAfterReject } = await import('./instapay-auto-confirm.service.js');
  await releaseDedupeAfterReject(args.storeId, args.claimId).catch(() => undefined);
  return out;
};
export const recordManualRefund = async (input: Parameters<typeof recordManualRefundInner>[0]) => {
  const out = await withClaimReleases(() => recordManualRefundInner(input));
  // INSTAPAY-AUTO-1: a void that frees the reference frees the global dedupe entries of its receipts too (after the commit).
  if (input.kind === 'void' && !input.keepReference && !out.duplicate) {
    const { releaseDedupeAfterVoid } = await import('./instapay-auto-confirm.service.js');
    await releaseDedupeAfterVoid(out.storeId, input.eventId).catch(() => undefined);
  }
  return out;
};
/** Same wrapper for both: a plan receipt and an add-on receipt release their reference claims alike. */
export const submitSubscriptionReceipt = async (
  args: Parameters<typeof submitSubscriptionReceiptInner>[0]
) => {
  const out = await withClaimReleases(() => submitSubscriptionReceiptInner(args));
  // INSTAPAY-AUTO-1: ask the auto-confirm job to decide, AFTER the claim committed. Never throws (fail-fast inside) and never blocks the merchant.
  const { enqueueAutoConfirm } = await import('./instapay-auto-confirm.service.js');
  const auto = await enqueueAutoConfirm(args.storeId, out.claim.id).catch(() => 'failed' as const);
  // Nobody but a person will decide this one (auto-confirm is off, or could not be asked): alert the operator now. When the decision job
  // was asked, that job alerts if it leaves the payment to a person, so an automatically confirmed payment never asks for a review.
  if (auto !== 'queued') await enqueuePlatformPaymentAlert(args.storeId, out.claim.id);
  return out;
};

/**
 * PLAN-AI-1 / Ruling G35-PRORATE-1, manual + InstaPay path: price paying for `planCode` at `interval` NOW. A higher plan inside a
 * paid, running period of the same interval is the prorated difference with the period kept (same function, rounding and VAT as the
 * card path); everything else is the usual full price from `manualPeriodFor`. Read by the InstaPay details (what the merchant is
 * told) and by `recordManualPayment` (what the receipt is checked against), so the two cannot disagree.
 */
/**
 * Was this claim quoted as the difference for the days left? The claim keeps only its amount, so the same seam is asked
 * again as of the day it was sent, on the period running then. null = it was a full price.
 */
async function claimQuotedAsDifference(
  args: Parameters<typeof manualPlanQuote>[0] & { sentAt?: Date }
): Promise<{ stillRuns: boolean; periodStart: Date; periodEnd: Date; quotedMinor: number } | null> {
  const { sub, interval, sentAt, now } = args;
  const end = sub?.currentPeriodEnd;
  if (!sub || !end || !sentAt) return null;
  const start = sub.currentPeriodStart ?? periodStartFor(end, interval);
  const renewedSince = sentAt < start;
  const then = renewedSince
    ? { currentPeriodStart: periodStartFor(start, interval), currentPeriodEnd: start }
    : { currentPeriodStart: start, currentPeriodEnd: end };
  // `active`: the daily job has marked a period that ran out `past_due` since
  const quote = await manualPlanQuote({
    ...args,
    sub: { ...sub, ...then, status: 'active' },
    now: sentAt,
  });
  if (quote.basis !== 'prorated') return null;
  return {
    stillRuns: !renewedSince && end > now,
    periodStart: start,
    periodEnd: end,
    quotedMinor: quote.expectedAmountMinor,
  };
}

/**
 * THE terms of a waiting plan claim if it is approved now: the period it buys, the amount the approval accepts
 * (`expectedAmountMinor`) and the amount we would have quoted it (`quotedMinor`, what the automatic confirmation requires).
 * Read by `recordManualPayment`, the automatic confirmation and the review queue, so the three cannot disagree.
 */
export async function claimTerms(
  args: Parameters<typeof manualPlanQuote>[0] & {
    claim: { amountMinor: number; createdAt: Date };
  }
) {
  const { claim, ...ask } = args;
  const quote = await manualPlanQuote(ask);
  // A claim buys what it was quoted for, however late we approve it.
  const fullMinor = (await chargeFor(ask.newPriceMinor)).totalMinor;
  const difference =
    claim.amountMinor < fullMinor
      ? await claimQuotedAsDifference({ ...ask, sentAt: claim.createdAt })
      : null;
  // The full price for a higher plan inside a paid period (quoted before there were differences, or while past due) buys a
  // whole period from today, never the few days left.
  const paidInFull = !difference && claim.amountMinor >= fullMinor && quote.basis === 'prorated';
  const prorated = !paidInFull && (difference ? difference.stillRuns : quote.basis === 'prorated');
  const { periodStart, periodEnd } = prorated
    ? (difference ?? quote)
    : manualPeriodFor(
        paidInFull ? null : ask.sub,
        ask.interval,
        ask.now,
        paidInFull ? undefined : ask.stayedOpen
      );
  // A difference whose period is over bought nothing that is left: the next period costs the full price.
  const over = !!difference && !difference.stillRuns;
  // A claim below the full price buys only what it was quoted for. Once money has moved since it was sent (another receipt
  // approved, a card upgrade, a refund of the base payment) or its period is gone, it needs the difference as it stands now,
  // else the full price: the approval then says so and a person decides.
  const holds =
    claim.amountMinor >= fullMinor ||
    ((!difference || (!over && claim.amountMinor >= difference.quotedMinor)) &&
      !(await billingMovedSince(ask.storeId, ask.sub, claim.createdAt, ask.inTx)));
  const owedMinor = difference && !over ? difference.quotedMinor : fullMinor;
  return {
    periodStart,
    periodEnd,
    prorated,
    paidInFull,
    expectedAmountMinor: holds ? claim.amountMinor : owedMinor,
    quotedMinor: owedMinor,
  };
}

/**
 * Did the plan or its money change after `since`? The subscription row (a plan assigned without money), or plan money that
 * SETTLED since (a card event is created when the attempt starts and flipped later). Add-on money never counts.
 */
async function billingMovedSince(
  storeId: string,
  sub: object | null,
  since: Date | undefined,
  inTx?: Tx
) {
  if (!since) return false;
  const touched = (sub as { updatedAt?: Date } | null)?.updatedAt;
  if (touched && touched > since) return true;
  const find = (tx: Tx) =>
    tx.billingEvent.findMany({
      where: { storeId, status: 'succeeded', updatedAt: { gt: since } },
      select: { planCode: true },
    });
  const events = await (inTx ? find(inTx) : withStore(storeId, find));
  return events.some(e => !e.planCode?.startsWith('addon:'));
}

async function manualPlanQuote(args: {
  storeId: string;
  sub: {
    planCode: string;
    status: string;
    billingInterval: string;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
    trialEndsAt: Date | null;
    billingAnchorDay?: number | null;
  } | null;
  planCode: string;
  interval: BillingInterval;
  newPriceMinor: number;
  now: Date;
  stayedOpen?: boolean;
  inTx?: Tx;
}): Promise<ManualPlanChangeQuote> {
  const { sub, interval, now } = args;
  const vat = await resolvePlatformVat();
  let currentPriceMinor = Number.MAX_SAFE_INTEGER; // nothing to compare = never an upgrade = the full price
  let paidTotalMinor: number | null | undefined;
  const ends = sub?.currentPeriodEnd ?? null;
  if (
    sub &&
    sub.status === 'active' &&
    ends &&
    ends.getTime() > now.getTime() &&
    sub.planCode !== args.planCode &&
    sub.billingInterval === interval
  ) {
    const catalogue = await planCatalogue();
    const current = catalogue.find(p => p.code === sub.planCode);
    const currentPrice = current ? priceFor(current, interval) : null;
    if (currentPrice && currentPrice > 0) {
      currentPriceMinor = currentPrice;
      const periodStart = sub.currentPeriodStart ?? periodStartFor(ends, interval);
      const paid = await paidForCurrentPeriod(
        args.storeId,
        periodStart,
        catalogue.map(p => p.code),
        { planCode: sub.planCode, periodEnd: ends },
        args.inTx
      );
      paidTotalMinor = paid.currentPlanPaidInFull ? null : paid.paidMinor;
    }
  }
  return quoteManualPlanChange({
    sub,
    interval,
    currentPriceMinor,
    newPriceMinor: args.newPriceMinor,
    now,
    vat,
    paidTotalMinor,
    stayedOpen: args.stayedOpen,
  });
}
