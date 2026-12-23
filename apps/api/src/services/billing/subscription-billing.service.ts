/**
 * Subscription lifecycle (SP5 task 3) — Ebda's own EGP billing engine.
 *
 * RULES (this header is the lifecycle spec; env in docs/ENVIRONMENT.md):
 *  - Every provider call happens OUTSIDE any DB transaction. The pattern is
 *    always: (1) short tx claims a `billing_events` row (UNIQUE idempotency key)
 *    -> (2) provider call -> (3) fresh short tx settles the row + subscription.
 *    Step 1 is what makes a retry or a second cron run unable to double-charge:
 *    a key that is already claimed is never sent again. A claimed row whose
 *    provider call timed out stays `pending` (outcome unknown) and is NEVER
 *    re-sent automatically — the webhook settles it, or an operator reconciles
 *    it from /billing-events.
 *  - Money is integer piastres; plan prices come from `plans` (null = refuse).
 *  - Proration (Ruling G35-PRORATE-1, math in `proration.ts`): an upgrade takes
 *    effect immediately and charges the prorated difference (new total - old
 *    total) x remaining days / period days, VAT included, rounded up; the paid
 *    period keeps its start and end. Downgrade / cancel = at the period end, no
 *    refund, no credit. `comped` is never charged.
 *  - Dunning: renewal fails on day 0 -> `past_due`; retries at +3 days and +7
 *    days after the missed period end; the third failure downgrades the store
 *    to `free` + status `canceled` (data is kept, free limits apply) and
 *    notifies the merchant. Retry keys append `:retry<n>`.
 *  - Out-of-order safe: `failed` only applies to a `pending` charge, so a late
 *    "failed" delivery after `succeeded` changes nothing. A late `succeeded`
 *    after `failed` DOES settle (the money was taken).
 *  - Signup funnel (Ruling EBDA-FUNNEL-1..9): a `card_setup` row (amount 0)
 *    saves a card with NOTHING charged; only a `card.saved`/`card.failed`
 *    delivery may settle it, and a card event can never settle a money row.
 *    The trial runs on Growth; `pendingPlanCode` + `billingInterval` hold the
 *    plan chosen at signup, which the trial-end charge bills. In
 *    `pay_at_trial_end` mode (no card during the trial) the trial end moves
 *    the store into the dunning window with a pay-now notice instead.
 */
import crypto from 'crypto';
import { prisma, withStore, currentStoreId, type Prisma } from '@ebda/database';
import { getBillingRefundStoreId, getEntityStoreId } from '../../lib/definer';
import { pageAcrossStores } from '../../lib/cross-store';
import { AppError } from '../../middleware/error-handler';
import { config } from '../../config';
import { platformDb } from '../../lib/platform-db';
import logger from '../../lib/logger';
import { isStoreGoneError } from '../../lib/jobs/store-gone';
import { sendAlert } from '../alerts.service';
import {
  acrossBilling,
  claimBillingEventD1,
  deferBillingWebhookD1,
  listDeferredBillingWebhooksD1,
  onD1,
  planTierDriftD1,
  staleDeferredBillingWebhooksD1,
  ledgerTaxFieldsD1,
} from '../platform/billing-d1';
import { isFamilyFrozen } from '../platform/cutover';
import { cfBindings, cfWaitUntil } from '../../cf/bindings';
import { encryption } from '../encryption.service';
import {
  BillingProviderError,
  type BillingProvider,
  type BillingWebhookEvent,
  type ChargeResult,
} from './types';
import {
  getBillingProvider,
  getBillingProviderByName,
  resolveBillingProviderName,
  resolveTrialCardMode,
} from './index';
import {
  DUNNING_RETRY_DAYS,
  FREE_PLAN_CODE,
  GRANTED_PLAN_CODES,
  MAX_DUNNING_ATTEMPTS,
  INSTAPAY_GRACE_DAYS,
  REMINDER_OFFSETS,
  TRIAL_DAYS,
  isGrantedPlan,
  addDays,
  addInterval,
  isInterval,
  priceFor,
  renewalKey,
  upgradeKey,
  type BillingInterval,
  addIntervalAnchored,
  intervalOfPeriod,
} from './period';
import { CLEAR_PENDING_PLAN_CHANGE } from './pending-change';
import { runBillingEffects, type BillingEffect } from './billing-notify';
import {
  grantedCarryMs,
  restoreRevokedGrants,
  revokeGrantsForEvent,
  shiftedByGrants,
  pendingGrantBeneficiaries,
  sweepFreeMonthGrants,
} from './grants.service';
import {
  assertPayableStore,
  isBillableStoreId,
  paymentNotDueYet,
  reconcileStoreAccess,
  suspendForBilling,
  undoUnpaidPause,
} from './account.service';
import { featureService } from '../feature.service';
import { bustStoreCachesById } from '../store.service';
import {
  cancellationStays,
  movePauseDate,
  openUntilOf,
  receiptHolds,
  receiptReview,
} from './receipt-hold';
import { applyAddonGrant, replaceQueuedTerms } from './addon-grant';
import { ADDON_MARKER_PREFIX, ADDON_PLAN_PREFIX, skuOfPlanCode } from './addon-catalog';
import { SETTLE_LEASE, SETTLE_LEASE_MS } from './settle-lease';
import { countAddonTermsInRenewalWindow, renewDueAddons } from './addon-renewal';
import { cairoDay, claimCycleRun, finishCycleRun, type SweepsMode } from './billing-cycle-runs';
import { auditLog } from '../../middleware/security';
import { instapayHandle, instapayMobile, instapayQrUrl, supportContact } from './manual-config';
import {
  claimGraceStage,
  countUnsentGraceNotices,
  deliverGraceStage,
  findReminderCandidates,
  resendUnsentGraceNotices,
  sendDueReminder,
} from './reminders.service';
import {
  chargeFor,
  ledgerVat,
  resolvePlatformVat,
  subscriptionChargeAmount,
  type ChargeAmount,
  type LedgerVat,
  type PlatformVat,
} from './charge-amount';
import { storeUpdate } from '../../lib/repo-factory';
import { periodStartFor, quotePlanChange, type PlanChangeQuote } from './proration';

type Tx = Prisma.TransactionClient;

/** The date a subscription is next due: the trial end while trialing, else the period end. */
function periodEndOf(sub: {
  status: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
}): Date | null {
  return sub.status === 'trialing'
    ? (sub.trialEndsAt ?? sub.currentPeriodEnd)
    : sub.currentPeriodEnd;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STALE_CHECKOUT_MS = 24 * 3_600_000;

export interface Outcome {
  status: 'succeeded' | 'failed';
  providerRef?: string | null;
  failureReason?: string;
  raw?: unknown;
  cardToken?: string;
  cardLast4?: string;
  cardBrand?: string;
  customerRef?: string;
  /**
   * #627, what the success is worth and who said so: `charge_request` = the gateway's direct answer to OUR charge call for
   * the row's amount; `gateway` = a status lookup or signed webhook that STATED `amountMinor` / `currency`. A success
   * with neither is never settled (`maySettle`): it is held for a person.
   */
  amountSource?: 'charge_request' | 'gateway';
  amountMinor?: number | null;
  currency?: string | null;
}

/** The marker a held charge carries on its own ledger row (`billing_events.failure_reason`), so NO settle path takes it. */
const HELD_ROW_PREFIX = 'held:';
/**
 * The marker a person's decision leaves (`resolveHeldBillingWebhook`). FINAL: once a person has decided (refunded / credited
 * / ...), NOTHING settles the row again, whatever arrives later - a late signed webhook would otherwise apply a plan for
 * money already refunded, or apply a credited one twice. A late delivery is recorded + alerted instead (`row_resolved`).
 */
const RESOLVED_ROW_PREFIX = 'held_resolved:';
/**
 * Where-clause fragment (put it in an `AND`) for EVERY bulk write on pending/failed ledger rows: a row carrying a hold
 * (`held:*`) or a person's decision (`held_resolved:*`) is never touched, so a hold written between a read and the write
 * is not overwritten (check + write in one statement). A null marker passes; `NOT startsWith` alone would drop nulls.
 */
const NOT_HELD = {
  OR: [{ failureReason: null }, { NOT: { failureReason: { startsWith: 'held' } } }],
};

/**
 * #627: THE one predicate every settle path goes through (settleInTx). A row with an open hold is never settled, either
 * way (a person decides); a SUCCESS on a charge row must carry an amount we can check: from our own charge call, or one
 * the gateway stated that equals the row in the row's currency. Anything else is a hold, never a settle on trust.
 */
export function maySettle(
  row: { type: string; amountMinor: number; currency: string; failureReason: string | null },
  o: Outcome
): { ok: true } | { ok: false; reason: 'held' | 'resolved' | HeldBillingWebhook['reason'] } {
  if (row.failureReason?.startsWith(RESOLVED_ROW_PREFIX)) return { ok: false, reason: 'resolved' };
  if (row.failureReason?.startsWith(HELD_ROW_PREFIX)) return { ok: false, reason: 'held' };
  if (o.status !== 'succeeded' || row.type === 'card_setup') return { ok: true };
  if (o.amountSource === 'charge_request') {
    // The gateway's direct answer to OUR charge of this row's amount: trusted when it states nothing more. If it DOES state an
    // amount or currency (a lookup-style body), a disagreement is still a hold, never a settle on the strength of the call.
    if (typeof o.amountMinor === 'number' && o.amountMinor !== row.amountMinor)
      return { ok: false, reason: 'amount_mismatch' };
    if (o.currency && o.currency.toUpperCase() !== String(row.currency).toUpperCase())
      return { ok: false, reason: 'currency_mismatch' };
    return { ok: true };
  }
  if (o.amountSource !== 'gateway' || typeof o.amountMinor !== 'number')
    return { ok: false, reason: 'amount_missing' };
  if (!o.currency) return { ok: false, reason: 'currency_missing' };
  if (o.amountMinor !== row.amountMinor) return { ok: false, reason: 'amount_mismatch' };
  if (o.currency.toUpperCase() !== String(row.currency).toUpperCase())
    return { ok: false, reason: 'currency_mismatch' };
  return { ok: true };
}

interface LedgerRow {
  id: string;
  storeId: string;
  subscriptionId: string | null;
  type: string;
  planCode: string | null;
  billingInterval: string | null;
  forPeriodEnd: Date | null;
  attempt: number;
  amountMinor: number;
  provider: string;
  status: string;
}

// ───────────────────────────── ledger helpers ─────────────────────────────

interface ClaimInput {
  storeId: string;
  subscriptionId?: string | null;
  type: 'checkout' | 'renewal' | 'upgrade' | 'refund' | 'card_setup';
  planCode?: string | null;
  billingInterval?: BillingInterval | null;
  forPeriodEnd?: Date | null;
  attempt?: number;
  amountMinor: number;
  /** The charge this row records (platform VAT split); absent = no VAT (refunds, card setup). */
  charge?: ChargeAmount;
  provider: string;
  idempotencyKey: string;
  relatedEventId?: string | null;
  /** Operator choices that must survive until the row settles (e.g. a refund's keepAccess). */
  raw?: Record<string, unknown>;
}

/**
 * `billing_events` and `store_subscriptions` are under strict RLS: every access
 * runs in the owning store's scope. A ledger row / subscription named only by its
 * id (a cron step, a webhook) is resolved to its store through the
 * `ebda_entity_store_id` definer first.
 */
async function inEventStore<T>(
  eventId: string,
  fn: (tx: Tx, storeId: string) => Promise<T>,
  whenMissing: T
): Promise<T> {
  const storeId = await getEntityStoreId('billing_event', eventId);
  return storeId ? withStore(storeId, tx => fn(tx, storeId)) : whenMissing;
}

/** `billing_events.vat_minor` + `vat` for a charge (no VAT -> 0 / DB NULL). */
function vatColumns(charge: ChargeAmount | undefined) {
  const { vatMinor, vat } = charge ? ledgerVat(charge) : { vatMinor: 0, vat: null };
  return { vatMinor, vat: vat ? (vat as unknown as Prisma.InputJsonValue) : undefined };
}

/**
 * Claim an idempotency key. Returns the new row's id, or null when the key was
 * already claimed (another run / a retry): the caller must NOT call the provider.
 * `ON CONFLICT DO NOTHING` — a duplicate never aborts the surrounding tx.
 */
export async function claimEvent(input: ClaimInput): Promise<string | null> {
  const id = crypto.randomUUID();
  if (await onD1()) {
    // D1: one native statement, never a prisma-lite write count (see claimBillingEventD1).
    const { vatMinor, vat } = input.charge ? ledgerVat(input.charge) : { vatMinor: 0, vat: null };
    const won = await claimBillingEventD1({
      id,
      storeId: input.storeId,
      subscriptionId: input.subscriptionId ?? null,
      type: input.type,
      planCode: input.planCode ?? null,
      billingInterval: input.billingInterval ?? null,
      forPeriodEnd: input.forPeriodEnd ?? null,
      attempt: input.attempt ?? 0,
      amountMinor: input.amountMinor,
      provider: input.provider,
      idempotencyKey: input.idempotencyKey,
      relatedEventId: input.relatedEventId ?? null,
      vatMinor,
      vat,
      raw: input.raw ?? null,
    });
    return won ? id : null;
  }
  const { count } = await withStore(input.storeId, tx =>
    tx.billingEvent.createMany({
      data: [
        {
          id,
          storeId: input.storeId,
          subscriptionId: input.subscriptionId ?? null,
          type: input.type,
          planCode: input.planCode ?? null,
          billingInterval: input.billingInterval ?? null,
          forPeriodEnd: input.forPeriodEnd ?? null,
          attempt: input.attempt ?? 0,
          amountMinor: input.amountMinor,
          currency: 'EGP',
          provider: input.provider,
          idempotencyKey: input.idempotencyKey,
          status: 'pending',
          relatedEventId: input.relatedEventId ?? null,
          ...(input.raw ? { raw: input.raw as Prisma.InputJsonValue } : {}),
          ...vatColumns(input.charge),
        },
      ],
      skipDuplicates: true,
    })
  );
  return count === 1 ? id : null;
}

export async function markFailedUnlessSettled(
  id: string,
  reason: string,
  raw?: unknown
): Promise<void> {
  await inEventStore(
    id,
    (tx, storeId) =>
      tx.billingEvent.updateMany({
        where: { id, storeId, status: 'pending', AND: [NOT_HELD] },
        data: {
          status: 'failed',
          failureReason: reason,
          raw: (raw ?? undefined) as Prisma.InputJsonValue,
        },
      }),
    { count: 0 }
  );
}

// ───────────────────────────── settlement ─────────────────────────────────

/** Matches the row only while it is still the plan, period and cancellation that were read. */
const samePlanState = (row: SubRow) => ({
  storeId: row.storeId,
  planCode: row.planCode,
  status: row.status,
  currentPeriodEnd: row.currentPeriodEnd,
  cancelAtPeriodEnd: row.cancelAtPeriodEnd,
});

/**
 * `byMerchant` = the merchant's cancellation, pressed at `at`, ends the plan `row`. Then the write applies only while the plan is
 * still that one (false = an approval came in between: nothing ended, the tier is put back), and the time is kept, because a
 * receipt sent before it may still be approved (RECEIPT-THEN-CANCEL-1). Every other reason clears the time.
 */
async function downgradeToFree(
  tx: Tx,
  storeId: string,
  reason: 'dunning' | 'canceled' | 'no_payment_method' | 'trial_ended' | 'payment_reversed',
  effects: BillingEffect[],
  byMerchant?: { row: SubRow; at: Date | null }
): Promise<boolean> {
  const free = await tx.plan.findUnique({ where: { code: FREE_PLAN_CODE } });
  // The Postgres half (stores.plan) goes FIRST: the subscription update is the D1 commit point, so a failure before it
  // leaves a state a retry repeats idempotently (Ruling NZ-10-2).
  if (free) await storeUpdate(tx, { where: { id: storeId }, data: { plan: free.featureTier } });
  const data = {
    planCode: FREE_PLAN_CODE,
    status: 'canceled' as const,
    cancelAtPeriodEnd: false,
    cancelRequestedAt: byMerchant?.at ?? null,
    trialEndsAt: null,
    pendingPlanCode: null,
    pendingBillingInterval: null, // a pick for a paid plan dies with the paid plan
    dunningAttempts: 0,
    nextRetryAt: null,
    billingAnchorDay: null,
    provider: null,
    providerCustomerId: null,
    providerSubscriptionId: null,
    providerPaymentMethodRef: null,
  };
  if (byMerchant) {
    const where = samePlanState(byMerchant.row);
    const { count } = await tx.storeSubscription.updateMany({ where, data });
    if (count === 0) {
      const current = await tx.storeSubscription.findUnique({ where: { storeId } });
      if (current) await applyPlan(tx, storeId, current.planCode);
      effects.push({ kind: 'plan_changed', storeId });
      return false;
    }
  } else {
    await tx.storeSubscription.update({ where: { storeId }, data });
  }
  effects.push({ kind: 'downgraded', storeId, reason });
  return true;
}

async function applyPlan(tx: Tx, storeId: string, planCode: string): Promise<void> {
  const plan = await tx.plan.findUnique({ where: { code: planCode } });
  if (plan) await storeUpdate(tx, { where: { id: storeId }, data: { plan: plan.featureTier } });
}

/** A ledger row that bought an add-on or an AI pack (`upgrade` + `addon:<sku>`), not a plan. */
function isAddonRow(row: { type: string; planCode: string | null }): boolean {
  return row.type === 'upgrade' && !!row.planCode?.startsWith(ADDON_PLAN_PREFIX);
}

/**
 * Zero-amount bookkeeping rows (`addon-cancel:` / `addon-resume:` here; `addon-grant:` / `addon-overlap:` up the stack)
 * share `type: 'upgrade'` + `status: 'succeeded'` but are NOT payments: they must never read as a newer plan charge (B2).
 */
function isAddonMarkerRow(row: { planCode: string | null }): boolean {
  return !!row.planCode?.startsWith(ADDON_MARKER_PREFIX);
}

/**
 * A prorated upgrade was paid (Ruling G35-PRORATE-1): the plan changes NOW and the paid period keeps its start, end and
 * anchor day (the charge was the difference for the days left in THAT period). A scheduled downgrade is dropped (the
 * merchant chose the higher plan after it). If the period moved between the quote and the payment (a renewal settled
 * in between), the money still bought the higher plan: apply it, keep the period, and tell an operator to check the
 * difference against the new period.
 */
async function applyUpgradeSuccess(
  tx: Tx,
  row: LedgerRow,
  now: Date,
  effects: BillingEffect[]
): Promise<void> {
  if (!row.planCode) return;
  const sub = await tx.storeSubscription.findUnique({ where: { storeId: row.storeId } });
  if (!sub) {
    logger.error(
      { storeId: row.storeId, eventId: row.id },
      '[billing] upgrade paid for a store with no subscription'
    );
    return;
  }
  await applyPlan(tx, row.storeId, row.planCode); // Postgres half first; the subscription write is the commit point
  if (row.forPeriodEnd === null) {
    // FULL-price upgrade (a trial or an unpaid term, money review C1): a fresh paid period from now, exactly like a
    // checkout, plus the free months still unconsumed.
    const interval = isInterval(row.billingInterval) ? row.billingInterval : 'monthly';
    await tx.storeSubscription.update({
      where: { storeId: row.storeId },
      data: {
        planCode: row.planCode,
        status: 'active',
        billingInterval: interval,
        currentPeriodStart: now,
        currentPeriodEnd: new Date(
          addInterval(now, interval).getTime() + (await grantedCarryMs(tx, row.storeId, now))
        ),
        billingAnchorDay: now.getUTCDate(),
        trialEndsAt: null,
        ...CLEAR_PENDING_PLAN_CHANGE,
        cancelAtPeriodEnd: false,
        dunningAttempts: 0,
        nextRetryAt: null,
      },
    });
    effects.push({ kind: 'plan_changed', storeId: row.storeId });
    effects.push({ kind: 'payment_recorded', storeId: row.storeId });
    effects.push({ kind: 'subscription_paid', storeId: row.storeId, billingEventId: row.id });
    return;
  }
  await tx.storeSubscription.update({
    where: { storeId: row.storeId },
    data: {
      planCode: row.planCode,
      status: 'active',
      ...CLEAR_PENDING_PLAN_CHANGE,
      cancelAtPeriodEnd: false,
      dunningAttempts: 0,
      nextRetryAt: null,
    },
  });
  const quotedEnd = row.forPeriodEnd.getTime();
  if (quotedEnd !== (sub.currentPeriodEnd?.getTime() ?? null)) {
    void sendAlert({
      level: 'p1',
      title: 'Billing: an upgrade was paid after the period it was priced for moved',
      body: `store ${row.storeId}, event ${row.id}: priced for the period ending ${row.forPeriodEnd?.toISOString() ?? 'none'}, the subscription now ends ${sub.currentPeriodEnd?.toISOString() ?? 'none'} (at ${now.toISOString()}). The plan was changed; check the charged difference against the new period.`,
    }).catch(() => undefined);
  }
  effects.push({ kind: 'plan_changed', storeId: row.storeId });
  effects.push({ kind: 'payment_recorded', storeId: row.storeId });
  effects.push({ kind: 'subscription_paid', storeId: row.storeId, billingEventId: row.id });
}

async function applySuccess(
  tx: Tx,
  row: LedgerRow,
  o: Outcome,
  now: Date,
  effects: BillingEffect[]
): Promise<void> {
  if (row.type === 'card_setup') {
    await applyCardSaved(tx, row, o, now);
    return;
  }
  if (isAddonRow(row)) {
    // An add-on payment never touches the subscription (SELF-SERVICE A8/A9): it grants its own term.
    await applyAddonGrant(tx, row, now, effects);
    return;
  }
  if (row.type === 'upgrade') {
    await applyUpgradeSuccess(tx, row, now, effects);
    return;
  }
  if (row.type === 'checkout') {
    if (!row.planCode) return;
    const interval = isInterval(row.billingInterval) ? row.billingInterval : 'monthly';
    const existing = await tx.storeSubscription.findUnique({ where: { storeId: row.storeId } });
    const token = o.cardToken ? encryption.encrypt(o.cardToken) : undefined;
    if (!token) {
      logger.warn(
        { storeId: row.storeId, eventId: row.id },
        '[billing] checkout succeeded without a card token — the plan cannot auto-renew'
      );
    }
    const data = {
      planCode: row.planCode,
      status: 'active' as const,
      billingInterval: interval,
      currentPeriodStart: now,
      // a fresh paid period PLUS the free months still unconsumed (additive: a max() would swallow the free month)
      currentPeriodEnd: new Date(
        addInterval(now, interval).getTime() + (await grantedCarryMs(tx, row.storeId, now))
      ),
      billingAnchorDay: now.getUTCDate(), // the cycle restarts today (M-125)
      cancelAtPeriodEnd: false,
      pendingPlanCode: null,
      pendingBillingInterval: null,
      dunningAttempts: 0,
      nextRetryAt: null,
      provider: row.provider,
      ...(token ? { providerPaymentMethodRef: token, billingMethod: 'card' } : {}),
      ...(o.customerRef ? { providerCustomerId: o.customerRef } : {}),
    };
    await applyPlan(tx, row.storeId, row.planCode); // Postgres half first; the subscription write is the commit point
    if (existing) {
      await tx.storeSubscription.update({ where: { storeId: row.storeId }, data });
    } else {
      await tx.storeSubscription.create({ data: { storeId: row.storeId, ...data } });
    }
    effects.push({ kind: 'plan_changed', storeId: row.storeId });
    effects.push({ kind: 'payment_recorded', storeId: row.storeId });
    effects.push({ kind: 'subscription_paid', storeId: row.storeId, billingEventId: row.id });
    return;
  }

  if (row.type === 'renewal') {
    const sub = await tx.storeSubscription.findUnique({ where: { storeId: row.storeId } });
    const renewable =
      sub &&
      row.forPeriodEnd &&
      periodEndOf(sub) &&
      (periodEndOf(sub)!.getTime() === row.forPeriodEnd.getTime() ||
        // a free-month grant moved the end after this charge was claimed: same period, shifted (FOUNDING-1)
        (await shiftedByGrants(tx, row.storeId, row.forPeriodEnd, periodEndOf(sub)!))) &&
      ['active', 'trialing', 'past_due'].includes(sub.status);
    if (!sub || !renewable) {
      // Money was taken but the subscription is not in a renewable state for
      // this period (already renewed by another attempt, or already downgraded).
      logger.error(
        { storeId: row.storeId, eventId: row.id, status: sub?.status },
        '[billing] renewal charge succeeded but could not be applied — reconcile/refund manually'
      );
      void sendAlert({
        level: 'p1',
        title: 'Billing: charge succeeded but not applied',
        body: `billing_events ${row.id} (store ${row.storeId}) succeeded but the subscription was not renewable.`,
      }).catch(() => undefined);
      return;
    }
    const interval = isInterval(row.billingInterval) ? row.billingInterval : 'monthly';
    const planCode = row.planCode ?? sub.planCode;
    let start = periodEndOf(sub)!; // = forPeriodEnd, or that end shifted by free-month grants
    // The day the cycle started on (M-125): clamped from the ANCHOR each cycle, so a short month never moves it.
    // (a trialing subscription's first paid period anchors on its own start: an old anchor from an earlier life of
    // this row must not be inherited)
    let anchor =
      sub.status === 'trialing' ? start.getUTCDate() : (sub.billingAnchorDay ?? start.getUTCDate());
    // A long-lapsed period must not leave the new one already expired
    // (that would charge again on the very next cron run).
    if (addIntervalAnchored(start, interval, anchor).getTime() <= now.getTime()) {
      start = now;
      anchor = now.getUTCDate();
    }
    if (planCode !== sub.planCode) await applyPlan(tx, row.storeId, planCode);
    await tx.storeSubscription.update({
      where: { storeId: row.storeId },
      data: {
        planCode,
        billingInterval: interval,
        status: 'active',
        currentPeriodStart: start,
        currentPeriodEnd: addIntervalAnchored(start, interval, anchor),
        billingAnchorDay: anchor,
        trialEndsAt: null,
        pendingPlanCode: null,
        // a renewal at the stored interval settles any pick: the old pick must not outlive it
        pendingBillingInterval: null,
        dunningAttempts: 0,
        nextRetryAt: null,
      },
    });
    if (planCode !== sub.planCode) effects.push({ kind: 'plan_changed', storeId: row.storeId });
    effects.push({ kind: 'payment_recorded', storeId: row.storeId });
    // Only a charge that ENDS a trial can be the first paid payment (the trial-end charge is a
    // `renewal`); later renewals are not conversions, so they are not queued.
    if (sub.status === 'trialing') {
      effects.push({ kind: 'subscription_paid', storeId: row.storeId, billingEventId: row.id });
    }
  }
}

/**
 * A card saved with nothing charged (card_setup). The FIRST card saved while
 * trialing starts the 14-day trial clock from now (Ruling EBDA-FUNNEL-4): the
 * store could not go live before it, so the merchant never loses trial days to
 * setup. A replacement card changes only the payment method.
 */
async function applyCardSaved(tx: Tx, row: LedgerRow, o: Outcome, now: Date): Promise<void> {
  if (!o.cardToken) return; // settleInTx refuses a token-less card_setup success
  const sub = await tx.storeSubscription.findUnique({ where: { storeId: row.storeId } });
  if (!sub) {
    logger.error(
      { storeId: row.storeId, eventId: row.id },
      '[billing] card saved for no subscription'
    );
    return;
  }
  const restartTrial = sub.status === 'trialing' && !sub.providerPaymentMethodRef;
  const trialEndsAt = addDays(now, TRIAL_DAYS);
  const last4 = o.cardLast4 && /^[0-9]{4}$/.test(o.cardLast4) ? o.cardLast4 : null;
  await tx.storeSubscription.update({
    where: { storeId: row.storeId },
    data: {
      provider: row.provider,
      billingMethod: 'card',
      // a card store renews at its stored interval: an InstaPay checkout pick no longer applies
      pendingBillingInterval: null,
      providerPaymentMethodRef: encryption.encrypt(o.cardToken),
      paymentMethodLast4: last4,
      paymentMethodBrand: o.cardBrand ? o.cardBrand.slice(0, 32) : null,
      paymentMethodSavedAt: now,
      ...(o.customerRef ? { providerCustomerId: o.customerRef } : {}),
      ...(restartTrial
        ? { trialEndsAt, currentPeriodStart: now, currentPeriodEnd: trialEndsAt }
        : {}),
    },
  });
}

async function applyFailure(tx: Tx, row: LedgerRow, effects: BillingEffect[]): Promise<void> {
  if (row.type !== 'renewal') return; // a declined checkout/upgrade changes nothing
  const sub = await tx.storeSubscription.findUnique({ where: { storeId: row.storeId } });
  // A previous attempt downgraded the subscription in D1 and its Postgres tier write (or the status flip) did not
  // survive: the retry finds the subscription already `canceled` on the free plan and would stop here, leaving paid
  // features on `stores`. Repeat the (idempotent) tier write.
  if (sub?.status === 'canceled' && sub.planCode === FREE_PLAN_CODE && (await onD1())) {
    await applyPlan(tx, row.storeId, FREE_PLAN_CODE);
    effects.push({ kind: 'plan_changed', storeId: row.storeId }); // clears the cached features and store answers
    return;
  }
  if (
    !sub ||
    !row.forPeriodEnd ||
    !periodEndOf(sub) ||
    periodEndOf(sub)!.getTime() !== row.forPeriodEnd.getTime() ||
    !['active', 'trialing', 'past_due'].includes(sub.status)
  ) {
    return;
  }
  const failedCount = row.attempt + 1;
  if (failedCount >= MAX_DUNNING_ATTEMPTS) {
    await downgradeToFree(tx, row.storeId, 'dunning', effects);
    return;
  }
  const nextRetryAt = addDays(row.forPeriodEnd, DUNNING_RETRY_DAYS[row.attempt]);
  await tx.storeSubscription.update({
    where: { storeId: row.storeId },
    data: {
      status: 'past_due',
      dunningAttempts: failedCount,
      nextRetryAt,
      // A failed trial-end charge moves the due date into the period fields
      // so the day-3 / day-7 retries run on the normal dunning path.
      currentPeriodEnd: row.forPeriodEnd,
    },
  });
  effects.push({
    kind: 'payment_failed',
    storeId: row.storeId,
    amountMinor: row.amountMinor,
    attempt: failedCount,
    nextRetryAt,
    planCode: row.planCode ?? sub.planCode,
  });
}

/** Webhook dedupe claim (see applyWebhookEvent): `outcome` while in flight, and how old it must be to be taken over. */
const WEBHOOK_PROCESSING = 'processing';
const WEBHOOK_DEFERRED = 'deferred';
const WEBHOOK_CLAIM_STALE_MS = 120_000;

/** The D1 settle lease marker and how long it holds: see settle-lease.ts. */

/**
 * Repeat the idempotent parts of a success whose subscription write already committed: the tier on `stores` and the
 * notifications the interrupted attempt never sent.
 */
async function healAppliedSuccess(tx: Tx, row: LedgerRow, effects: BillingEffect[]): Promise<void> {
  if (isAddonRow(row)) {
    effects.push({ kind: 'addon_granted', storeId: row.storeId });
    return;
  }
  const sub = await tx.storeSubscription.findUnique({ where: { storeId: row.storeId } });
  const planCode = row.type === 'card_setup' ? null : (row.planCode ?? sub?.planCode ?? null);
  if (planCode) {
    await applyPlan(tx, row.storeId, planCode);
    effects.push({ kind: 'plan_changed', storeId: row.storeId }); // a renewal too: it can carry a plan change
  }
  if (row.type === 'checkout' || row.type === 'upgrade') {
    effects.push({ kind: 'payment_recorded', storeId: row.storeId });
    effects.push({ kind: 'subscription_paid', storeId: row.storeId, billingEventId: row.id });
  } else if (row.type === 'renewal') {
    effects.push({ kind: 'payment_recorded', storeId: row.storeId });
  }
}

/** Did an earlier, interrupted settlement of this success already move the subscription? (D1 lease path only.) */
async function alreadyApplied(tx: Tx, row: LedgerRow & { createdAt: Date }): Promise<boolean> {
  if (isAddonRow(row)) return row.forPeriodEnd !== null; // the grant writes the term end; unset until granted
  const sub = await tx.storeSubscription.findUnique({ where: { storeId: row.storeId } });
  if (!sub) return false;
  const started = sub.currentPeriodStart?.getTime();
  if (row.type === 'card_setup')
    return (
      !!sub.providerPaymentMethodRef &&
      !!sub.paymentMethodSavedAt &&
      sub.paymentMethodSavedAt >= row.createdAt
    );
  if (row.type === 'renewal')
    return (
      sub.status === 'active' &&
      started !== undefined &&
      !!row.forPeriodEnd &&
      started >= row.forPeriodEnd.getTime()
    );
  // a prorated upgrade keeps the period, so only the plan tells whether it landed
  if (row.type === 'upgrade') return sub.status === 'active' && sub.planCode === row.planCode;
  if (row.type === 'checkout')
    return (
      sub.status === 'active' &&
      sub.planCode === row.planCode &&
      started !== undefined &&
      started >= row.createdAt.getTime()
    );
  return false;
}

/**
 * Settle one charge row inside the caller's transaction. Guarded transitions:
 *  - succeeded: only from pending|failed (a late success after a failure still
 *    settles — the money moved);
 *  - failed: ONLY from pending — a late "failed" after "succeeded" is a no-op.
 * Returns whether this call performed the transition (replays return false).
 */
export async function settleInTx(
  tx: Tx,
  eventId: string,
  o: Outcome,
  now: Date,
  effects: BillingEffect[]
): Promise<{ transitioned: boolean; refused?: 'held' | 'resolved'; held?: HeldBillingWebhook }> {
  // Runs inside the event's store scope (inEventStore / the webhook's withStore).
  const row = await tx.billingEvent.findUnique({
    where: { id: eventId, storeId: currentStoreId() },
  });
  if (!row) return { transitioned: false };
  const verdict = maySettle(row, o);
  if (!verdict.ok) {
    if (verdict.reason === 'held' || verdict.reason === 'resolved')
      return { transitioned: false, refused: verdict.reason };
    // a success we cannot check: hold the row (no settle path will take it) and queue it for a person, same section
    const info = await holdLedgerRow(tx, row, verdict.reason, o);
    return info ? { transitioned: false, held: info } : { transitioned: false };
  }
  const raw = (o.raw ?? undefined) as Prisma.InputJsonValue | undefined;
  if (o.status === 'succeeded' && row.type === 'card_setup' && !o.cardToken) {
    // "Saved" with no token saves nothing: the store must not pass the go-live gate.
    o = { ...o, status: 'failed', failureReason: 'card_setup_without_token' };
  }
  if (o.status === 'succeeded') {
    const settled = {
      status: 'succeeded' as const,
      failureReason: null,
      ...(o.providerRef ? { providerRef: o.providerRef } : {}),
      ...(raw !== undefined ? { raw } : {}),
    };
    if (await onD1()) {
      // D1 has no transaction and `succeeded` is final (billing_events_succeeded_final), so the order is: take a lease
      // on the row, apply the subscription, THEN flip the status. A failure releases the lease and nothing is settled;
      // a crash leaves the lease, which expires after SETTLE_LEASE_MS. (Ruling NZ-10-2.)
      const leased = await tx.billingEvent.updateMany({
        where: {
          id: eventId,
          storeId: row.storeId,
          status: { in: ['pending', 'failed'] },
          AND: [NOT_HELD],
          OR: [
            { failureReason: null },
            { failureReason: { not: SETTLE_LEASE } },
            { updatedAt: { lt: new Date(now.getTime() - SETTLE_LEASE_MS) } },
          ],
        },
        data: { failureReason: SETTLE_LEASE },
      });
      if (leased.count === 0) return { transitioned: false };
      let flippedOk = false;
      try {
        if (await alreadyApplied(tx, row)) {
          // A previous attempt moved the subscription (D1 committed) but its Postgres half or its status flip did not
          // survive. The Postgres half (stores.plan) and the effects are idempotent: repeat them, apply nothing twice.
          await healAppliedSuccess(tx, row, effects);
        } else {
          await applySuccess(tx, row, o, now, effects);
        }
        const flipped = await tx.billingEvent.updateMany({
          where: {
            id: eventId,
            storeId: row.storeId,
            status: { in: ['pending', 'failed'] },
            failureReason: SETTLE_LEASE,
          },
          data: settled,
        });
        flippedOk = flipped.count === 1;
        return { transitioned: flippedOk };
      } finally {
        // Whatever went wrong (the apply, the flip, a rolled-back transaction), the lease is released so the next try
        // is not held up for SETTLE_LEASE_MS.
        if (!flippedOk)
          await tx.billingEvent
            .updateMany({
              where: { id: eventId, storeId: row.storeId, failureReason: SETTLE_LEASE },
              data: { failureReason: row.failureReason },
            })
            .catch(undo =>
              logger.error({ err: undo, eventId }, '[billing] could not release a settle lease')
            );
      }
    }
    const upd = await tx.billingEvent.updateMany({
      where: {
        id: eventId,
        storeId: row.storeId,
        status: { in: ['pending', 'failed'] },
        AND: [NOT_HELD],
      },
      data: settled,
    });
    if (upd.count === 0) return { transitioned: false };
    await applySuccess(tx, row, o, now, effects);
    return { transitioned: true };
  }
  const upd = await tx.billingEvent.updateMany({
    where: { id: eventId, storeId: row.storeId, status: 'pending', AND: [NOT_HELD] },
    data: {
      status: 'failed',
      failureReason: o.failureReason ?? 'failed',
      ...(o.providerRef ? { providerRef: o.providerRef } : {}),
      ...(raw !== undefined ? { raw } : {}),
    },
  });
  if (upd.count === 0) return { transitioned: false };
  try {
    await applyFailure(tx, row, effects);
  } catch (err) {
    if (await onD1()) {
      await tx.billingEvent
        .updateMany({
          where: { id: eventId, storeId: row.storeId, status: 'failed' },
          data: { status: 'pending' },
        })
        .catch(undo =>
          logger.error({ err: undo, eventId }, '[billing] could not reopen a half-settled failure')
        );
    }
    throw err;
  }
  return { transitioned: true };
}

/**
 * Mark a ledger row held (`failure_reason = held:<reason>`, status untouched) and add it to the ONE held queue (a
 * `billing_webhook_events` row, outcome `held`, keyed `settle:<rowId>` so a repeat adds nothing), in the caller's section.
 */
async function holdLedgerRow(
  tx: Tx,
  row: {
    id: string;
    storeId: string;
    provider: string;
    amountMinor: number;
    currency: string;
    failureReason?: string | null;
  },
  reason: HeldBillingWebhook['reason'],
  o: Outcome
): Promise<HeldBillingWebhook | null> {
  const info: HeldBillingWebhook = {
    reason,
    kind: `settle.${o.status}`,
    provider: row.provider,
    storeId: row.storeId,
    merchantOrderId: row.id,
    providerRef: o.providerRef ?? null,
    expectedMinor: row.amountMinor,
    gotMinor: typeof o.amountMinor === 'number' ? o.amountMinor : null,
    expectedCurrency: row.currency,
    gotCurrency: o.currency ?? null,
    occurredAt: new Date().toISOString(),
    // the decline reason the `held:` marker replaces stays visible to the person resolving it
    ...(row.failureReason ? { priorFailureReason: row.failureReason } : {}),
  };
  const marked = await tx.billingEvent.updateMany({
    where: {
      id: row.id,
      storeId: row.storeId,
      status: { in: ['pending', 'failed'] },
      AND: [NOT_HELD],
    },
    data: { failureReason: `${HELD_ROW_PREFIX}${reason}` },
  });
  // a row that is no longer open (already succeeded) was not held: no queue entry, no alert for a hold that is not there
  if (marked.count === 0) return null;
  await tx.billingWebhookEvent.createMany({
    data: [
      {
        provider: row.provider,
        eventId: `settle:${row.id}`,
        eventType: info.kind,
        outcome: WEBHOOK_HELD,
        detail: JSON.stringify(info),
      },
    ],
    skipDuplicates: true,
  });
  return info;
}

async function settleCharge(eventId: string, o: Outcome, now: Date) {
  const effects: BillingEffect[] = [];
  const res = await inEventStore(eventId, tx => settleInTx(tx, eventId, o, now, effects), {
    transitioned: false,
  });
  await runBillingEffects(effects);
  if (res.held)
    await alertHeldBillingWebhook(res.held.provider ?? 'unknown', `settle:${eventId}`, res.held);
  return res;
}

/**
 * A super admin approved an InstaPay payment for a pending ledger row (add-on purchase): settle it through the SAME
 * guarded pending -> succeeded transition a card webhook uses, so the grant happens exactly once and a replay is a no-op.
 */
export const settleApprovedPayment = (
  eventId: string,
  providerRef: string,
  now: Date,
  /**
   * What the person confirmed was received. It is the gateway-style statement `maySettle` needs (#627): a success that
   * states no amount is held, and one that states an amount or currency different from the ledger row is held too, so a
   * tampered or mismatched claim never grants.
   */
  confirmed: { amountMinor: number; currency: string }
) =>
  settleDefinitive(
    eventId,
    {
      status: 'succeeded',
      providerRef,
      amountSource: 'gateway',
      amountMinor: confirmed.amountMinor,
      currency: confirmed.currency,
    },
    now
  );

/** Test seam: the pause between settle retries (ms per attempt). */
export const settleRetry = { delayMs: 250, attempts: 3 };

/**
 * Settle a DEFINITIVE provider answer, retrying the DB write (Ruling EBDA-FUNNEL-6).
 * The money already moved (or was declined), so the outcome must not be lost to
 * one dropped connection. Settlement is idempotent (guarded transitions), so a
 * retry after a commit whose ack was lost is a no-op. If every attempt fails the
 * claimed row stays `pending` — still OWNED: no later run can re-send its key —
 * and a P1 alert carries the provider reference for the operator / webhook.
 */
async function settleDefinitive(eventId: string, o: Outcome, now: Date) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await settleCharge(eventId, o, now);
    } catch (err) {
      if (attempt >= settleRetry.attempts) {
        logger.error(
          { err, eventId, outcome: o.status },
          '[billing] settle failed after a provider answer'
        );
        void sendAlert({
          level: 'p1',
          title: 'Billing: provider answered but the ledger could not be settled',
          body: `billing_events ${eventId}: provider said ${o.status} (ref ${o.providerRef ?? 'n/a'}). Row left pending; reconcile from /billing-events.`,
        }).catch(() => undefined);
        throw err;
      }
      await new Promise(r => setTimeout(r, settleRetry.delayMs * attempt));
    }
  }
}

// ───────────────────────── provider call (outside tx) ─────────────────────

type ChargeAttempt = { settled: 'succeeded' | 'failed' } | { settled: 'pending'; reason?: string };

export async function chargeAndSettle(args: {
  provider: BillingProvider;
  eventId: string;
  token: string;
  amountMinor: number;
  idempotencyKey: string;
  description: string;
  now: Date;
}): Promise<ChargeAttempt> {
  let res: ChargeResult;
  try {
    res = await args.provider.chargeSavedCard({
      token: args.token,
      amountMinor: args.amountMinor,
      currency: 'EGP',
      idempotencyKey: args.idempotencyKey,
      description: args.description,
      merchantOrderId: args.eventId,
    });
  } catch (err) {
    if (err instanceof BillingProviderError && err.notCharged) {
      logger.error({ err, eventId: args.eventId }, '[billing] provider refused the charge');
      void sendAlert({
        level: 'p1',
        title: 'Billing provider refused a charge',
        body: `billing_events ${args.eventId}: ${err.message}`,
      }).catch(() => undefined);
      await settleCharge(
        args.eventId,
        { status: 'failed', failureReason: `provider_error: ${err.message}` },
        args.now
      );
      return { settled: 'failed' };
    }
    // Unknown outcome (timeout / 5xx): leave `pending`; never re-send blindly. Loud (M-023): nothing else is
    // going to look at it - the daily sweep asks the gateway, then hands it to dunning after the give-up window.
    logger.error({ err, eventId: args.eventId }, '[billing] charge outcome unknown — left pending');
    void sendAlert({
      level: 'p1',
      title: 'Billing: charge outcome unknown',
      body: `billing_events ${args.eventId}: the gateway call did not answer (${(err as Error).message}). Left pending and NOT retried; the daily sweep asks the gateway where it can and names what it cannot resolve.`,
    }).catch(() => undefined);
    return { settled: 'pending', reason: (err as Error).message };
  }
  if (res.status === 'pending') {
    await inEventStore(
      args.eventId,
      (tx, storeId) =>
        tx.billingEvent.updateMany({
          where: { id: args.eventId, storeId, status: 'pending' },
          data: { providerRef: res.chargeId ?? undefined },
        }),
      { count: 0 }
    );
    return { settled: 'pending' };
  }
  await settleDefinitive(
    args.eventId,
    {
      status: res.status,
      providerRef: res.chargeId,
      failureReason: res.failureReason,
      raw: res.raw,
      // the gateway's direct answer to OUR charge of `args.amountMinor` for this row
      amountSource: 'charge_request',
      amountMinor: res.amountMinor ?? undefined,
      currency: res.currency ?? undefined,
    },
    args.now
  );
  return { settled: res.status };
}

// ───────────────────────────── checkout ───────────────────────────────────

async function loadSub(storeId: string) {
  return withStore(storeId, tx => tx.storeSubscription.findUnique({ where: { storeId } }));
}

/** Every plan row (platform-owned, on D1). The card and the manual path price an upgrade from this one read. */
export const planCatalogue = () => prisma.plan.findMany();

/** A public-or-hidden plan that can be paid for at `interval` (price set, not free/granted). */
export async function loadPayablePlan(planCode: string, interval: BillingInterval) {
  const plan = await prisma.plan.findUnique({ where: { code: planCode } });
  if (!plan) throw new AppError(404, 'PLAN_NOT_FOUND', 'Plan not found');
  if (plan.code === FREE_PLAN_CODE || isGrantedPlan(plan.code)) {
    throw new AppError(400, 'PLAN_NOT_PURCHASABLE', 'This plan cannot be purchased');
  }
  const price = priceFor(plan, interval);
  if (price === null || price === undefined) {
    throw new AppError(
      400,
      'PLAN_PRICE_NOT_SET',
      `The ${interval} price for this plan has not been set yet`
    );
  }
  if (!Number.isSafeInteger(price) || price <= 0) {
    throw new AppError(400, 'PLAN_PRICE_INVALID', 'The plan price is invalid');
  }
  return { plan, price };
}

export async function startCheckout(args: {
  storeId: string;
  planCode: string;
  interval?: BillingInterval;
  provider?: BillingProvider;
  returnUrl?: string;
}): Promise<{ redirectUrl: string; billingEventId: string }> {
  const interval = args.interval ?? 'monthly';
  await assertPayableStore(args.storeId);
  // Hosted card checkout exists only in card mode (Ruling EBDA-FUNNEL-17).
  if (resolveTrialCardMode(args.provider) !== 'card_on_file') {
    throw new AppError(
      409,
      'CARD_BILLING_DISABLED',
      'Card payments are not available on Ebda Store right now. Pay by InstaPay instead.'
    );
  }
  const provider = args.provider ?? getBillingProvider();
  const { plan, price } = await loadPayablePlan(args.planCode, interval);

  const [sub, store] = await Promise.all([
    loadSub(args.storeId),
    withStore(args.storeId, tx =>
      tx.store.findUnique({
        where: { id: args.storeId },
        select: {
          id: true,
          name: true,
          settings: true,
          owner: { select: { email: true, firstName: true } },
        },
      })
    ),
  ]);
  if (!store) throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found');
  if (sub?.status === 'comped') {
    throw new AppError(409, 'STORE_COMPED', 'Comped stores are not billed');
  }
  if (sub?.providerPaymentMethodRef && ['active', 'trialing', 'past_due'].includes(sub.status)) {
    throw new AppError(409, 'ALREADY_SUBSCRIBED', 'Use change-plan to move between paid plans');
  }
  if (!store.owner?.email) {
    throw new AppError(409, 'NO_BILLING_EMAIL', 'The store owner has no email address');
  }

  // ONE VAT read per charge: the ledger row and the provider see the same amount.
  const amount = await chargeFor(price);
  const eventId = await claimEvent({
    storeId: args.storeId,
    subscriptionId: sub?.id,
    type: 'checkout',
    planCode: plan.code,
    billingInterval: interval,
    amountMinor: amount.totalMinor,
    charge: amount,
    provider: provider.name,
    // Unique per attempt: each "Upgrade" click is its own checkout session.
    idempotencyKey: `checkout:${args.storeId}:${crypto.randomUUID()}`,
  });
  if (!eventId) throw new AppError(409, 'CHECKOUT_IN_PROGRESS', 'Checkout already in progress');

  const lang: 'ar' | 'en' =
    (store.settings as { defaultLanguage?: string } | null)?.defaultLanguage === 'en' ? 'en' : 'ar';
  try {
    const out = await provider.createCheckoutForSubscription({
      merchantOrderId: eventId,
      amountMinor: amount.totalMinor,
      currency: 'EGP',
      description: `${plan.nameEn} (${interval})`,
      customer: { reference: args.storeId, email: store.owner.email, name: store.owner.firstName },
      returnUrl:
        args.returnUrl ?? `${config.adminUrl}/stores/${args.storeId}/billing?checkout=return`,
      webhookUrl: `${config.apiUrl}/api/v1/webhooks/billing/${provider.name}`,
      locale: lang,
    });
    await withStore(args.storeId, tx =>
      tx.billingEvent.updateMany({
        where: { id: eventId, storeId: args.storeId, status: 'pending' },
        data: { raw: { providerSessionId: out.providerSessionId } },
      })
    );
    return { redirectUrl: out.redirectUrl, billingEventId: eventId };
  } catch (err) {
    await markFailedUnlessSettled(eventId, `checkout_error: ${(err as Error).message}`);
    logger.error({ err, storeId: args.storeId }, '[billing] createCheckout failed');
    throw new AppError(502, 'BILLING_PROVIDER_ERROR', 'Could not start the checkout, try again');
  }
}

// ─────────────────────── signup funnel: plan + card ───────────────────────

/**
 * Record the plan chosen at signup while the store is on its Growth trial. The
 * trial-end charge bills `pendingPlanCode` at `billingInterval` (Ruling EBDA-FUNNEL-3).
 * Only a public, priced plan is accepted (same check as checkout).
 */
export async function selectTrialPlan(args: {
  storeId: string;
  planCode: string;
  interval: BillingInterval;
}): Promise<{ planCode: string; interval: BillingInterval; amountMinor: number }> {
  await assertPayableStore(args.storeId);
  const { plan, price } = await loadPayablePlan(args.planCode, args.interval);
  if (!plan.isPublic)
    throw new AppError(400, 'PLAN_NOT_PURCHASABLE', 'This plan cannot be purchased');
  const { count } = await withStore(args.storeId, tx =>
    tx.storeSubscription.updateMany({
      where: { storeId: args.storeId, status: 'trialing' },
      data: { pendingPlanCode: plan.code, billingInterval: args.interval },
    })
  );
  if (count === 0) {
    throw new AppError(409, 'NOT_TRIALING', 'The plan can only be chosen here during the trial');
  }
  return {
    planCode: plan.code,
    interval: args.interval,
    amountMinor: (await chargeFor(price)).totalMinor,
  };
}

/**
 * Start a hosted "save your card" page. NOTHING is charged: the ledger row is a
 * `card_setup` of amount 0, settled only by a signed `card.saved`/`card.failed`
 * delivery. Refused (409 CARD_SETUP_UNAVAILABLE) when the trial runs in
 * `pay_at_trial_end` mode — the provider cannot save a card without a charge.
 */
export async function startCardSetup(args: {
  storeId: string;
  provider?: BillingProvider;
  returnUrl?: string;
}): Promise<{ redirectUrl: string; billingEventId: string }> {
  await assertPayableStore(args.storeId);
  const provider = args.provider ?? getBillingProvider();
  if (resolveTrialCardMode(provider) !== 'card_on_file') {
    throw new AppError(
      409,
      'CARD_SETUP_UNAVAILABLE',
      'Saving a card without a charge is not available; you will pay at the end of the trial'
    );
  }
  const [sub, store] = await Promise.all([
    loadSub(args.storeId),
    withStore(args.storeId, tx =>
      tx.store.findUnique({
        where: { id: args.storeId },
        select: { id: true, settings: true, owner: { select: { email: true, firstName: true } } },
      })
    ),
  ]);
  if (!store) throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found');
  if (
    !sub ||
    !['trialing', 'active', 'past_due'].includes(sub.status) ||
    isGrantedPlan(sub.planCode)
  ) {
    throw new AppError(
      409,
      'NO_BILLABLE_SUBSCRIPTION',
      'This store has no subscription to save a card for'
    );
  }
  if (!store.owner?.email) {
    throw new AppError(409, 'NO_BILLING_EMAIL', 'The store owner has no email address');
  }
  const eventId = await claimEvent({
    storeId: args.storeId,
    subscriptionId: sub.id,
    type: 'card_setup',
    planCode: sub.pendingPlanCode ?? sub.planCode,
    billingInterval: isInterval(sub.billingInterval) ? sub.billingInterval : 'monthly',
    amountMinor: 0,
    provider: provider.name,
    idempotencyKey: `card_setup:${args.storeId}:${crypto.randomUUID()}`,
  });
  if (!eventId) throw new AppError(409, 'CARD_SETUP_IN_PROGRESS', 'Card setup already in progress');
  const lang: 'ar' | 'en' =
    (store.settings as { defaultLanguage?: string } | null)?.defaultLanguage === 'en' ? 'en' : 'ar';
  try {
    const out = await provider.createCardSetupSession({
      merchantOrderId: eventId,
      customer: { reference: args.storeId, email: store.owner.email, name: store.owner.firstName },
      returnUrl: args.returnUrl ?? `${config.adminUrl}/onboarding?card=return`,
      webhookUrl: `${config.apiUrl}/api/v1/webhooks/billing/${provider.name}`,
      locale: lang,
    });
    await withStore(args.storeId, tx =>
      tx.billingEvent.updateMany({
        where: { id: eventId, storeId: args.storeId, status: 'pending' },
        data: { raw: { providerSessionId: out.providerSessionId } },
      })
    );
    return { redirectUrl: out.redirectUrl, billingEventId: eventId };
  } catch (err) {
    await markFailedUnlessSettled(eventId, `checkout_error: ${(err as Error).message}`);
    logger.error({ err, storeId: args.storeId }, '[billing] createCardSetupSession failed');
    throw new AppError(502, 'BILLING_PROVIDER_ERROR', 'Could not open the card page, try again');
  }
}

// ───────────────────────────── renewal / dunning ──────────────────────────

export type RenewalResult =
  | { action: 'skipped'; reason: string }
  | { action: 'charged'; status: 'succeeded' | 'failed' | 'pending'; eventId: string }
  | { action: 'canceled' | 'no_payment_method_downgrade' | 'suspended' };

/** One subscription. A closed / removed store is skipped with a log, never thrown (it would fail the whole daily run). */
export async function renewSubscription(
  subscriptionId: string,
  now: Date = new Date(),
  providerArg?: BillingProvider
): Promise<RenewalResult> {
  try {
    return await renewSubscriptionInner(subscriptionId, now, providerArg);
  } catch (err) {
    if (!isStoreGoneError(err)) throw err;
    logger.warn(
      { subscriptionId, code: (err as { code?: string }).code },
      '[billing] store gone; renewal skipped'
    );
    return { action: 'skipped', reason: 'store_gone' };
  }
}

async function renewSubscriptionInner(
  subscriptionId: string,
  now: Date,
  providerArg?: BillingProvider
): Promise<RenewalResult> {
  const subStoreId = await getEntityStoreId('store_subscription', subscriptionId);
  const sub = subStoreId
    ? await withStore(subStoreId, tx =>
        tx.storeSubscription.findUnique({ where: { id: subscriptionId, storeId: subStoreId } })
      )
    : null;
  if (!sub) return { action: 'skipped', reason: 'not_found' };
  // Comped is NEVER charged (checked on both the status and the plan).
  if (sub.status === 'comped' || isGrantedPlan(sub.planCode)) {
    return { action: 'skipped', reason: 'comped' };
  }
  // A child store is included in its parent's plan and is NEVER charged on its own
  // (Ruling EBDA-FUNNEL-18). Fail closed: a store the owner list cannot place is skipped too.
  if (!(await isBillableStoreId(sub.storeId))) return { action: 'skipped', reason: 'child_store' };
  const billable = ['active', 'trialing', 'past_due'].includes(sub.status);
  const periodEnd = periodEndOf(sub);
  if (!billable || !periodEnd) return { action: 'skipped', reason: 'not_billable' };
  const trialEnd = sub.status === 'trialing';

  // Cancel-at-period-end (or a downgrade to free): finalize once the period is over.
  // RECEIPT-THEN-CANCEL-1: not while a receipt waits for our answer.
  if (sub.cancelAtPeriodEnd && periodEnd.getTime() <= now.getTime()) {
    const end = await endCanceledPlan(sub.storeId, now);
    if (end === 'ended') return { action: 'canceled' };
    return {
      action: 'skipped',
      reason: end === 'receipt_waiting' ? 'receipt_waiting' : 'already_advanced',
    };
  }

  // An InstaPay row whose grace already ended (`nextRetryAt` cleared) but that an earlier build never downgraded (#836).
  if (sub.billingMethod === 'instapay' && sub.status === 'past_due' && !sub.nextRetryAt) {
    const review = await receiptReview(sub.storeId, periodEnd);
    if (review.keepsOpen) return { action: 'skipped', reason: 'receipt_waiting' };
    if (review.pauseAt(periodEnd).getTime() > now.getTime())
      return { action: 'skipped', reason: 'not_due' };
    return lapseManualSubscription(sub, now);
  }

  const attempt = sub.status === 'past_due' ? sub.dunningAttempts : 0;
  const due =
    sub.status === 'past_due'
      ? !!sub.nextRetryAt && sub.nextRetryAt.getTime() <= now.getTime()
      : periodEnd.getTime() <= now.getTime();
  if (!due) return { action: 'skipped', reason: 'not_due' };

  // InstaPay (manual) subscriptions are never charged by the provider: on the due
  // day they go past_due, and after the grace period the store is suspended until
  // a super-admin records the payment (Ruling EBDA-FUNNEL-11).
  if (sub.billingMethod === 'instapay') return manualPayDue(sub, periodEnd, now);
  const noCard = !sub.provider || !sub.providerPaymentMethodRef;
  // A trial that ended with no saved card (and no payment method chosen) moves to free.
  if (trialEnd && noCard) {
    const effects: BillingEffect[] = [];
    await withStore(sub.storeId, tx => downgradeToFree(tx, sub.storeId, 'trial_ended', effects));
    await runBillingEffects(effects);
    return { action: 'no_payment_method_downgrade' };
  }
  if (!sub.provider) return { action: 'skipped', reason: 'not_billed_by_platform' };

  if (!sub.providerPaymentMethodRef) {
    const effects: BillingEffect[] = [];
    await withStore(sub.storeId, tx =>
      downgradeToFree(tx, sub.storeId, 'no_payment_method', effects)
    );
    await runBillingEffects(effects);
    return { action: 'no_payment_method_downgrade' };
  }

  const interval = isInterval(sub.billingInterval) ? sub.billingInterval : 'monthly';
  const targetCode = sub.pendingPlanCode ?? sub.planCode;
  const plan = await prisma.plan.findUnique({ where: { code: targetCode } });
  const price = plan ? priceFor(plan, interval) : null;
  if (!plan || price === null || price <= 0) {
    logger.error({ subscriptionId, targetCode }, '[billing] renewal skipped: plan price not set');
    return { action: 'skipped', reason: 'price_not_set' };
  }

  // Resolved only when a card is actually charged: an InstaPay-only deployment
  // (no BILLING_PROVIDER) never needs a gateway for reminders/overdue/suspension.
  const provider = providerArg ?? getBillingProvider();
  const key = trialEnd
    ? `sub:${sub.id}:trial-end:${periodEnd.toISOString()}`
    : renewalKey(sub.id, periodEnd, attempt);
  const amount = await chargeFor(price);
  const eventId = await claimEvent({
    storeId: sub.storeId,
    subscriptionId: sub.id,
    type: 'renewal',
    planCode: plan.code,
    billingInterval: interval,
    forPeriodEnd: periodEnd,
    attempt,
    amountMinor: amount.totalMinor,
    charge: amount,
    provider: provider.name,
    idempotencyKey: key,
  });
  if (!eventId) return { action: 'skipped', reason: 'already_claimed' };

  let token: string;
  try {
    token = encryption.decrypt(sub.providerPaymentMethodRef);
  } catch {
    await settleCharge(
      eventId,
      { status: 'failed', failureReason: 'payment_method_unreadable' },
      now
    );
    return { action: 'charged', status: 'failed', eventId };
  }
  const r = await chargeAndSettle({
    provider,
    eventId,
    token,
    amountMinor: amount.totalMinor,
    idempotencyKey: key,
    description: `${plan.nameEn} subscription (${interval})`,
    now,
  });
  return { action: 'charged', status: r.settled, eventId };
}

type SubRow = NonNullable<Awaited<ReturnType<typeof loadSub>>>;

/** When the plan of a merchant who cancelled ends; null = not cancelled (any more), or not a live plan. */
function cancelDateOf(sub: SubRow | null): Date | null {
  return sub?.cancelAtPeriodEnd && ['trialing', 'active', 'past_due'].includes(sub.status)
    ? periodEndOf(sub)
    : null;
}

/**
 * Let a merchant's cancellation take effect if it can (RECEIPT-THEN-CANCEL-1): a receipt that waits for our answer comes first.
 * `'ended'` = the plan ended now; a date = it ends then; null = there is nothing to end (an approval in this moment moved the
 * period on: the row is read again AFTER the receipt, because an approval writes the row before it closes the receipt).
 */
async function endCanceledPlan(
  storeId: string,
  now: Date
): Promise<'ended' | 'receipt_waiting' | Date | null> {
  const sub = await loadSub(storeId);
  const endsAt = cancelDateOf(sub);
  if (!endsAt) return null;
  if (receiptHolds(sub, await receiptReview(storeId, endsAt))) return 'receipt_waiting';
  if (endsAt.getTime() > now.getTime()) return endsAt;
  const effects: BillingEffect[] = [];
  const ended = await withStore(storeId, async tx => {
    const row = await tx.storeSubscription.findUnique({ where: { storeId } });
    const current = cancelDateOf(row);
    if (!row || !current || current.getTime() > now.getTime()) return false;
    return downgradeToFree(tx, storeId, 'canceled', effects, { row, at: row.cancelRequestedAt });
  });
  await runBillingEffects(effects);
  return ended ? 'ended' : null;
}

/**
 * After a plan receipt was rejected: end the plan of a merchant who cancelled, or say when it ends. Null = not cancelled, or
 * another receipt still waits. Never throws: the rejection is already written, and the daily job ends the plan too.
 */
export async function cancellationAfterRejection(
  storeId: string,
  now: Date = new Date()
): Promise<'now' | Date | null> {
  try {
    const end = await endCanceledPlan(storeId, now);
    return end === 'ended' ? 'now' : end === 'receipt_waiting' ? null : end;
  } catch (err) {
    logger.error({ err, storeId }, '[billing] cancellation after a rejected receipt failed');
    return null;
  }
}

/**
 * One step of the manual-payment policy (no money moves, so no ledger row):
 *  - due day, not yet past_due  -> past_due, retry (= suspension) at due + grace;
 *  - grace over, still unpaid   -> store suspended (`unpaid`) AND downgraded to free / `canceled`
 *    (`downgradeToFree(..., 'dunning')`, same end state as a card's third failed retry).
 * Both are compare-and-set on the row's state, so a second run the same day is
 * a no-op. A recorded payment (manual or card) makes the row active again and
 * lifts the suspension (reconcileStoreAccess; `recordManualPayment` accepts a canceled row).
 *
 * Before #836 the grace step only cleared `nextRetryAt` and suspended: the row stayed `past_due` on its paid plan
 * forever (the due scan never selected it again), so the merchant kept the paid plan's admin features and AI after
 * the storefront went down.
 */
async function manualPayDue(sub: SubRow, periodEnd: Date, now: Date): Promise<RenewalResult> {
  // RECEIPT-KEEPS-SHOP-OPEN-1: while a receipt waits for our review nothing is written and the row stays due.
  const review = await receiptReview(sub.storeId, periodEnd);
  if (review.keepsOpen) return { action: 'skipped', reason: 'receipt_waiting' };
  if (sub.status !== 'past_due') {
    const suspendAt = review.pauseAt(addDays(periodEnd, INSTAPAY_GRACE_DAYS));
    // Ruling BILL-NOTICE-1: the grace-start notice stage is claimed in the SAME transaction as the
    // past_due decision, BEFORE anything is sent; a re-run finds the row taken and sends nothing.
    const { count, claimed } = await withStore(sub.storeId, async tx => {
      const upd = await tx.storeSubscription.updateMany({
        where: { id: sub.id, storeId: sub.storeId, status: sub.status, billingMethod: 'instapay' },
        data: { status: 'past_due', currentPeriodEnd: periodEnd, nextRetryAt: suspendAt },
      });
      const won =
        // d1-exact-ok: prisma-lite updateMany count is a row count; the where is keyed by id (at most one row)
        upd.count === 1 &&
        (await claimGraceStage(tx, {
          storeId: sub.storeId,
          subscriptionId: sub.id,
          dueAt: periodEnd,
          kind: 'grace_start',
        }));
      return { count: upd.count, claimed: won };
    });
    if (count === 1) {
      await auditLog({
        action: 'billing.manual_payment_overdue',
        resourceType: 'store_subscription',
        resourceId: sub.id,
        storeId: sub.storeId,
        details: { dueAt: periodEnd.toISOString(), graceDays: INSTAPAY_GRACE_DAYS },
      });
    }
    if (claimed) {
      await deliverGraceStage(
        { storeId: sub.storeId, subscriptionId: sub.id, dueAt: periodEnd, kind: 'grace_start' },
        { kind: 'grace_started', storeId: sub.storeId, suspendAt }
      );
    }
    return {
      action: 'skipped',
      reason: count === 1 ? 'awaiting_manual_payment' : 'already_advanced',
    };
  }
  if (!sub.nextRetryAt || sub.nextRetryAt.getTime() > now.getTime()) {
    return { action: 'skipped', reason: 'not_due' };
  }
  // A receipt rejected after the due date gives time for the right one (normally written by the rejection itself).
  const pauseAt = review.pauseAt(sub.nextRetryAt);
  if (pauseAt.getTime() > now.getTime()) {
    await movePauseDate(sub, pauseAt);
    return { action: 'skipped', reason: 'not_due' };
  }
  // Ruling BILL-NOTICE-2: D1 has no interactive transaction, so the writes below are NOT atomic. The ORDER makes a crash
  // between any two of them self-healing, because the retry (what keeps the row in the due scan) is cleared LAST:
  // (1) suspend the store (idempotent: only an `active` store flips); (2) claim the `suspended` notice stage (once-only
  // insert); (3) clear the retry. A failure after (1) or (2) leaves the row due, so the next cycle re-runs (1) as a no-op,
  // (2) as a no-op and finishes (3). Clearing the retry first (the old order) stranded the store: the row left the due
  // scan and nothing ever suspended it.
  await suspendForBilling(sub.storeId, 'unpaid', now);
  // A receipt sent while we were pausing: take the pause back before anybody is told, and leave the row due. Asked whether or
  // not this run made the pause: an earlier run may have stopped half way, and this one only finished it.
  if ((await receiptReview(sub.storeId, periodEnd)).keepsOpen) {
    await undoUnpaidPause(sub.storeId);
    return { action: 'skipped', reason: 'receipt_waiting' };
  }
  const claimed = await withStore(sub.storeId, tx =>
    claimGraceStage(tx, {
      storeId: sub.storeId,
      subscriptionId: sub.id,
      dueAt: periodEnd,
      kind: 'suspended',
    })
  );
  const { count } = await withStore(sub.storeId, tx =>
    tx.storeSubscription.updateMany({
      where: { id: sub.id, storeId: sub.storeId, status: 'past_due', nextRetryAt: sub.nextRetryAt },
      data: { nextRetryAt: null },
    })
  );
  if (count === 0) {
    // Lost the compare-and-set: a payment may have landed between (1) and now.
    await reopenIfPaid(sub);
    return { action: 'skipped', reason: 'already_advanced' };
  }
  // The suspension and the `suspended` notice stage are already done above (BILL-NOTICE-2); the lapse now downgrades the row
  // (#836) and, when this run claimed the stage, delivers the notice through the outbox (BILL-NOTICE-3).
  const lapsed = await lapseManualSubscription(sub, now, { periodEnd, claimed });
  // The downgrade lost its compare-and-set: a payment may have landed after the retry was cleared.
  if (lapsed.action === 'skipped') await reopenIfPaid(sub);
  return lapsed;
}

/**
 * A payment landed while the run was pausing: the row is `active` again, so open what the run closed, the covered shops too. A row
 * another run already lapsed is `canceled` and keeps its pause. Not tied to this run having made the pause: it may only have
 * finished one an earlier run started. Changes nothing when all is well.
 */
async function reopenIfPaid(sub: SubRow): Promise<void> {
  const cur = await withStore(sub.storeId, tx =>
    tx.storeSubscription.findUnique({ where: { id: sub.id, storeId: sub.storeId } })
  );
  if (cur?.status === 'active') await reconcileStoreAccess(sub.storeId);
}

/**
 * The grace is over on an InstaPay subscription: suspend the store (`unpaid`) and downgrade the row to free /
 * `canceled`. Also the self-heal for rows an earlier build left `past_due` with `nextRetryAt = null` (the due scan
 * selects them; see findDueSubscriptionIds). Idempotent: the downgrade only applies to a row that is still the same
 * InstaPay `past_due` subscription, and suspendForBilling is compare-and-set.
 * `grace` is passed by the normal grace-over path, which has ALREADY suspended the store and claimed the `suspended`
 * notice stage (BILL-NOTICE-2/3); the self-heal call has neither, so it keeps the plain `store_suspended` effect.
 */
async function lapseManualSubscription(
  sub: SubRow,
  now: Date,
  grace?: { periodEnd: Date; claimed: boolean }
): Promise<RenewalResult> {
  const effects: BillingEffect[] = [];
  const downgraded = await withStore(sub.storeId, async tx => {
    const cur = await tx.storeSubscription.findUnique({ where: { storeId: sub.storeId } });
    if (!cur || cur.id !== sub.id || cur.status !== 'past_due' || cur.billingMethod !== 'instapay')
      return false;
    await downgradeToFree(tx, sub.storeId, 'dunning', effects);
    return true;
  });
  if (!downgraded) return { action: 'skipped', reason: 'already_advanced' };
  // Suspend BEFORE the downgrade effects run: the `downgraded` effect calls reconcileStoreAccess, which must find the
  // store already suspended (a canceled row never lifts an `unpaid` suspension) and drops every feature cache layer.
  const suspended = await suspendForBilling(sub.storeId, 'unpaid', now);
  await auditLog({
    action: 'billing.manual_payment_lapsed',
    resourceType: 'store_subscription',
    resourceId: sub.id,
    storeId: sub.storeId,
    details: { planCode: sub.planCode, graceDays: INSTAPAY_GRACE_DAYS },
  });
  if (grace) {
    await runBillingEffects(effects);
    // `applied` = this run owns the notice (the stage row is claimed once), even when a previous run did the suspension.
    if (grace.claimed)
      await deliverGraceStage(
        { storeId: sub.storeId, subscriptionId: sub.id, dueAt: grace.periodEnd, kind: 'suspended' },
        { kind: 'store_suspended', storeId: sub.storeId, applied: true }
      );
  } else {
    await runBillingEffects([
      { kind: 'store_suspended', storeId: sub.storeId, applied: suspended },
      ...effects,
    ]);
  }
  return { action: 'suspended' };
}

export interface CycleSummary {
  examined: number;
  charged: number;
  skipped: number;
  canceled: number;
  errors: number;
  expiredCheckouts: number;
  reminders: number;
  suspended: number;
}

/** Subscription ids that need attention at `now` (renewal due, dunning retry due, cancellation due). */
export async function findDueSubscriptionIds(
  now: Date,
  only?: { subscriptionIds?: string[] }
): Promise<string[]> {
  // Per store, each in its own scope (store_subscriptions is strict-RLS): no
  // bypass, and a store whose scope fails does not hide the rest.
  const parts = await acrossBilling(
    storeId =>
      prisma.storeSubscription.findMany({
        where: {
          ...(storeId ? { storeId } : {}),
          ...(only?.subscriptionIds ? { id: { in: only.subscriptionIds } } : {}),
          planCode: { notIn: [...GRANTED_PLAN_CODES, FREE_PLAN_CODE] },
          OR: [
            {
              status: { in: ['active', 'trialing'] },
              currentPeriodEnd: { lte: now },
              OR: [
                { provider: { not: null } },
                { cancelAtPeriodEnd: true },
                { billingMethod: 'instapay' },
              ],
            },
            { status: 'trialing', trialEndsAt: { lte: now } },
            { status: 'past_due', nextRetryAt: { lte: now } },
            // a lapsed InstaPay row left past_due with no retry by an earlier build (#836 self-heal)
            { status: 'past_due', billingMethod: 'instapay', nextRetryAt: null },
            // cancelled while a receipt waited: ends with our answer, not with the old pause date
            { status: 'past_due', cancelAtPeriodEnd: true, currentPeriodEnd: { lte: now } },
          ],
        },
        select: { id: true, currentPeriodEnd: true },
      }),
    { onStoreError: (storeId, err) => logger.error({ err, storeId }, '[billing] due scan failed') }
  );
  const seen = new Set<string>();
  const rows = parts
    .flatMap(p => p.value)
    .filter(r => (seen.has(r.id) ? false : (seen.add(r.id), true)))
    .sort((x, y) => (x.currentPeriodEnd?.getTime() ?? 0) - (y.currentPeriodEnd?.getTime() ?? 0));
  return rows.map(r => r.id);
}

/** Ledger rows matching `where` in every store (one D1 query, or one scope per store on Postgres); a failing store is logged. */
async function ledgerRowsAcrossStores(
  where: Prisma.BillingEventWhereInput,
  label: string
): Promise<
  Array<{
    id: string;
    storeId: string;
    idempotencyKey: string;
    providerRef: string | null;
    provider: string | null;
    createdAt: Date;
  }>
> {
  const parts = await acrossBilling(
    storeId =>
      prisma.billingEvent.findMany({
        where: { ...(storeId ? { storeId } : {}), ...where },
        select: {
          id: true,
          storeId: true,
          idempotencyKey: true,
          providerRef: true,
          provider: true,
          createdAt: true,
        },
      }),
    { onStoreError: (storeId, err) => logger.error({ err, storeId }, `[billing] ${label} failed`) }
  );
  return parts.flatMap(p => p.value);
}

/** A renewal / upgrade charge is "stuck" when its outcome has not arrived this long after it was claimed. */
export const STUCK_CHARGE_AFTER_MS = 3_600_000;

/**
 * Charges whose gateway answer was lost (M-023). For each renewal/upgrade row pending > 1 h the gateway is ASKED
 * (`getChargeStatus`):
 *  - a definitive answer is settled through the guarded pending -> succeeded|failed transition;
 *  - `null` (the provider says it has no record of that charge: it was never taken) is settled `failed`, which
 *    sends the renewal into dunning;
 *  - anything else - no lookup on this provider, no transaction id to look up, the gateway unreachable, a settle
 *    error - leaves the row PENDING and is named in one P1. It is NEVER given up on blindly: a claim that was
 *    never sent and an answer that was lost look the same from here, and failing the second kind would send a
 *    dunning retry (a new key) that charges the customer twice.
 * Idempotent; one bad row never stops the rest.
 */
export async function sweepStuckCharges(
  now: Date,
  provider?: BillingProvider
): Promise<{ polled: number; settled: number; notFound: number; stillStuck: number }> {
  const cutoff = new Date(now.getTime() - STUCK_CHARGE_AFTER_MS);
  const parts = await ledgerRowsAcrossStores(
    { type: { in: ['renewal', 'upgrade'] }, status: 'pending', createdAt: { lt: cutoff } },
    'stuck scan'
  );
  // An InstaPay add-on row is pending only between the claim and a super admin's approval retry: the card gateway has
  // never heard of it, so asking it would answer "never taken" and fail a payment that was made.
  const rows = parts.filter(r => r.provider !== 'instapay');
  let active: BillingProvider | null = provider ?? null;
  if (!active && rows.length > 0) {
    try {
      active = getBillingProvider();
    } catch {
      active = null; // card billing is off (InstaPay only): nothing to ask
    }
  }
  const out = { polled: 0, settled: 0, notFound: 0, stillStuck: 0 };
  const stuck: string[] = [];
  for (const r of rows) {
    try {
      if (!active?.getChargeStatus) {
        stuck.push(r.id);
        continue;
      }
      out.polled++;
      const res = await active.getChargeStatus({
        idempotencyKey: r.idempotencyKey,
        merchantOrderId: r.id,
        chargeId: r.providerRef,
      });
      if (res === null) {
        const t = await settleCharge(
          r.id,
          { status: 'failed', failureReason: 'not_found_at_gateway' },
          now
        );
        if (t.transitioned) out.notFound++;
        continue;
      }
      if (res.status === 'pending') {
        stuck.push(r.id);
        continue;
      }
      const t = await settleCharge(
        r.id,
        {
          status: res.status,
          providerRef: res.chargeId,
          failureReason: res.failureReason,
          raw: res.raw,
          // #627: a status lookup only counts when it STATES the amount; a bare SUCCESS is held, not settled
          amountSource: 'gateway',
          amountMinor: res.amountMinor ?? null,
          currency: res.currency ?? null,
        },
        now
      );
      if (t.transitioned) out.settled++;
      else if (t.held) stuck.push(r.id);
    } catch (err) {
      logger.warn(
        { err, eventId: r.id },
        '[billing] stuck charge lookup / settle failed; left pending'
      );
      stuck.push(r.id);
    }
  }
  out.stillStuck = stuck.length;
  // an open hold whose first P1 was lost (a crash between COMMIT and the alert) must not stay silent: every sweep re-alerts
  try {
    const open = await listHeldBillingWebhooks({ status: 'open', limit: 200 });
    if (open.length > 0)
      await sendAlert({
        level: 'p1',
        source: 'billing.held.open',
        title: `Billing: ${open.length} held subscription payment(s) awaiting a person`,
        body: `Open on the super-admin billing page (Held payments). Merchants may have paid without being upgraded.`,
      });
  } catch (err) {
    logger.warn({ err }, '[billing] open-hold digest failed');
  }
  if (stuck.length > 0) {
    void sendAlert({
      level: 'p1',
      title: 'Billing: charges with an unknown outcome',
      body: `${stuck.length} renewal/upgrade charge(s) pending for over an hour with no gateway answer: ${stuck.slice(0, 10).join(', ')}. Not retried (a retry could charge the customer twice). Check the gateway dashboard and /billing-events.`,
    }).catch(() => undefined);
  }
  await sweepStuckRefunds(now, active).catch(err =>
    logger.error({ err }, '[billing] stuck-refund sweep failed')
  );
  return out;
}

/**
 * Ebda Store refunds whose outcome never arrived (pending past the in-flight window, MONEY-REVERSAL-2): asked against
 * the gateway's record of the CHARGE (`listReversals`). The refund's own ref listed as a successful reversal settles
 * it `succeeded`. A refund with no ref, or one the gateway does not list (yet), stays pending and is paged; it is
 * never failed blindly, because the money may already be back with the customer.
 */
async function sweepStuckRefunds(now: Date, provider: BillingProvider | null): Promise<void> {
  const rows = await ledgerRowsAcrossStores(
    {
      type: 'refund',
      status: 'pending',
      createdAt: { lt: new Date(now.getTime() - REFUND_IN_FLIGHT_MS) },
    },
    'stuck refund scan'
  );
  if (rows.length === 0) return;
  let active = provider;
  if (!active) {
    try {
      active = getBillingProvider();
    } catch {
      active = null;
    }
  }
  const unresolved: string[] = [];
  for (const r of rows) {
    // a settled full refund that ends access pushes its `downgraded` effect here; it runs after the tx commits
    const effects: BillingEffect[] = [];
    try {
      const settled = await withStore(r.storeId, async tx => {
        const refund = await tx.billingEvent.findUnique({
          where: { id: r.id, storeId: r.storeId },
        });
        const charge = refund?.relatedEventId
          ? await tx.billingEvent.findUnique({
              where: { id: refund.relatedEventId, storeId: r.storeId },
            })
          : null;
        if (!refund?.providerRef || !charge?.providerRef || !active?.listReversals) return false;
        const res = await active.listReversals({
          chargeId: charge.providerRef,
          merchantOrderId: charge.id,
        });
        if (!res.reversals.some(v => v.ref === refund.providerRef)) return false;
        if (
          await linkToBookedReversal(tx, r.storeId, refund.id, refund.provider, refund.providerRef)
        )
          return true;
        await settleRefundInTx(tx, r.storeId, refund.id, true, undefined, effects);
        return true;
      });
      await runBillingEffects(effects);
      if (!settled) unresolved.push(r.id);
    } catch (err) {
      logger.warn({ err, eventId: r.id }, '[billing] stuck refund lookup failed; left pending');
      unresolved.push(r.id);
    }
  }
  if (unresolved.length) {
    void sendAlert({
      level: 'p1',
      title: 'Billing: refunds with an unknown outcome',
      body: `${unresolved.length} Ebda Store refund(s) pending past the in-flight window that the gateway record does not settle: ${unresolved.slice(0, 10).join(', ')}. Left pending (the money may already be back). A reversal the gateway reports for that charge is booked on its own. Check the gateway dashboard and /billing-events.`,
    }).catch(() => undefined);
  }
}

export async function expireStaleCheckouts(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_CHECKOUT_MS);
  const parts = await acrossBilling(
    storeId =>
      prisma.billingEvent.updateMany({
        where: {
          ...(storeId ? { storeId } : {}),
          type: { in: ['checkout', 'card_setup'] },
          status: 'pending',
          createdAt: { lt: cutoff },
          AND: [NOT_HELD],
          // a row holding a LIVE D1 settle lease is being paid, not abandoned; a stale lease (its settler died) expires
          OR: [
            { failureReason: null },
            { failureReason: { not: SETTLE_LEASE } },
            { updatedAt: { lt: new Date(now.getTime() - SETTLE_LEASE_MS) } },
          ],
        },
        data: { status: 'failed', failureReason: 'abandoned' },
      }),
    { onStoreError: (storeId, err) => logger.error({ err, storeId }, '[billing] expiry failed') }
  );
  return parts.reduce((n, p) => n + p.value.count, 0);
}

// ───────────────── the daily sweeps (BILLING-SWEEPS-1221, register row 3504) ─────────────────
// Plan: docs/plans/2026-12-21-billing-cycle-caller.md. These six passes have no other caller. `billing-renewal-daily` runs them as ONE
// step before it reads the due list (a granted month, a settled stuck charge or a booked reversal moves who is due today), and
// `runBillingCycle` (the operator re-run) calls the same function, so the pass list and its order exist once.
// The deferred-webhook pass is NOT here: the `*/15` cron owns it.

// pq-allow(unused-export): the pass names are the keys of the summary the daily job returns
export type SweepPass =
  | 'stuckCharges'
  | 'freeMonthGrants'
  | 'planTiers'
  | 'gatewayReversals'
  | 'graceNoticeResend'
  | 'addonRenewal';

/** The one order. The stuck sweep runs first (Ruling P10-2 e: a store with a charge in flight must be settled before grants or tiers look at it). */
// pq-allow(unused-export): test seam, imported by tests/unit/billing-sweeps.test.ts
export const SWEEP_PASSES: readonly SweepPass[] = [
  'stuckCharges',
  'freeMonthGrants',
  'planTiers',
  'gatewayReversals',
  'graceNoticeResend',
  'addonRenewal',
];

// pq-allow(unused-export): the return type of runBillingSweeps
export interface SweepsSummary {
  mode: SweepsMode;
  day: string;
  /** `ran` = the passes ran (live) or were counted (shadow); `skipped_done` = today's run in this mode already finished; `off` = nothing ran. */
  status: 'ran' | 'skipped_done' | 'off';
  /** live: how many things the pass did; shadow: how many it WOULD do (a count of candidates, never a decision). */
  passes: Record<SweepPass, { count: number; errors: number }>;
}

const emptyPasses = (): SweepsSummary['passes'] => ({
  stuckCharges: { count: 0, errors: 0 },
  freeMonthGrants: { count: 0, errors: 0 },
  planTiers: { count: 0, errors: 0 },
  gatewayReversals: { count: 0, errors: 0 },
  graceNoticeResend: { count: 0, errors: 0 },
  addonRenewal: { count: 0, errors: 0 },
});

/**
 * SHADOW: what each pass would look at, with READ-ONLY queries only. It never calls a pass, so it cannot claim a notice (no Redis
 * sentinel), send mail or a bell, drop a cache, call a provider, settle or book anything, or alert. The one thing it may do outside
 * its own run row is the single summary line the caller sends.
 */
async function countSweepCandidates(now: Date): Promise<SweepsSummary['passes']> {
  const passes = emptyPasses();
  const run = async (pass: SweepPass, count: () => Promise<number>) => {
    try {
      passes[pass].count = await count();
    } catch (err) {
      passes[pass].errors++;
      logger.error({ err, pass }, '[billing] shadow sweep count failed');
    }
  };
  await run('stuckCharges', async () => {
    const rows = await ledgerRowsAcrossStores(
      {
        type: { in: ['renewal', 'upgrade'] },
        status: 'pending',
        createdAt: { lt: new Date(now.getTime() - STUCK_CHARGE_AFTER_MS) },
      },
      'shadow stuck scan'
    );
    return rows.filter(r => r.provider !== 'instapay').length;
  });
  await run('freeMonthGrants', async () => {
    return (await pendingGrantBeneficiaries()).length;
  });
  await run('planTiers', async () => ((await onD1()) ? (await planTierDriftD1(200)).length : 0));
  await run('gatewayReversals', async () => {
    let active: BillingProvider;
    try {
      active = getBillingProvider(); // resolves the configured provider; makes no gateway call
    } catch {
      return 0; // card billing is off (InstaPay only): no gateway to ask
    }
    if (!active.listReversals) return 0;
    const since = new Date(now.getTime() - REVERSAL_LOOKBACK_DAYS * 86_400_000);
    const charges = await ledgerRowsAcrossStores(
      {
        provider: active.name,
        type: { in: CARD_MONEY_IN_TYPES },
        status: 'succeeded',
        providerRef: { not: null },
        createdAt: { gte: since },
      },
      'shadow reversal scan'
    );
    return charges.length;
  });
  await run('graceNoticeResend', () => countUnsentGraceNotices(now));
  await run('addonRenewal', async () => {
    const r = await countAddonTermsInRenewalWindow(now);
    passes.addonRenewal.errors += r.scanErrors; // a store whose scan failed: the total is too low, and the run says so
    return r.count;
  });
  return passes;
}

/** LIVE: the six passes, in `SWEEP_PASSES` order. One failing pass never stops the next; each failure is counted and logged. */
async function runSweepPasses(
  now: Date,
  provider?: BillingProvider
): Promise<SweepsSummary['passes']> {
  const passes = emptyPasses();
  const run = async (pass: SweepPass, fn: () => Promise<number>) => {
    try {
      passes[pass].count = await fn();
    } catch (err) {
      passes[pass].errors++;
      logger.error({ err, pass }, '[billing] sweep pass failed');
    }
  };
  await run('stuckCharges', async () => {
    const r = await sweepStuckCharges(now, provider);
    return r.settled + r.notFound;
  });
  await run('freeMonthGrants', async () => {
    const r = await sweepFreeMonthGrants(now);
    return r.applied + r.created;
  });
  await run('planTiers', async () => (await reconcilePlanTiers()).repaired);
  await run(
    'gatewayReversals',
    async () => (await reconcileGatewayReversals(now, provider)).booked
  );
  await run('graceNoticeResend', () => resendUnsentGraceNotices(now));
  await run('addonRenewal', () => renewDueAddons(now, provider));
  return passes;
}

/**
 * The daily sweeps. `off` does nothing. `shadow` (the default) counts what each pass would do and writes only its `billing_cycle_runs`
 * row plus one info line. `live` runs the passes. With `record` (the daily job) a run already finished today in this mode is skipped,
 * and one that died is resumed (every pass is idempotent); without it (the operator re-run) it always runs.
 * Money is never computed here: counts only, so there is no amount to round.
 */
export async function runBillingSweeps(
  now: Date,
  provider: BillingProvider | undefined,
  mode: SweepsMode,
  opts: { record?: boolean } = {}
): Promise<SweepsSummary> {
  const day = cairoDay(now);
  if (mode === 'off') return { mode, day, status: 'off', passes: emptyPasses() };
  const record = opts.record ?? true;
  if (record) {
    let claim;
    try {
      claim = await claimCycleRun(day, mode, now);
    } catch (err) {
      // The daily job logs this error and goes on, so without an alert nobody would learn that the day has no sweeps.
      await sendAlert({
        level: 'p1',
        title: `Billing sweeps (${mode}) did not start on ${day}`,
        body: 'The run record could not be written, so no pass ran. The renewals of the day go on.',
      }).catch(() => undefined);
      throw err;
    }
    if (claim === 'done') return { mode, day, status: 'skipped_done', passes: emptyPasses() };
  }
  const passes =
    mode === 'live' ? await runSweepPasses(now, provider) : await countSweepCandidates(now);
  const summary: SweepsSummary = { mode, day, status: 'ran', passes };
  if (record)
    await finishCycleRun(day, mode, now, summary).catch(err =>
      logger.error({ err }, '[billing] sweeps run record failed')
    );
  const errors = Object.values(passes).reduce((n, p) => n + p.errors, 0);
  const line = SWEEP_PASSES.map(p => `${p}=${passes[p].count}`).join(' ');
  if (mode === 'shadow' || record) {
    // ONE summary line (shadow: the only alert a run that started may send). A live run with an erroring pass also raises one P1.
    // Awaited: the instance can be stopped as soon as the job step returns, and an alert still in flight would be lost.
    await sendAlert({
      level: 'info',
      title: `Billing sweeps (${mode}) ${day}`,
      body:
        mode === 'shadow'
          ? `would do: ${line}; errors ${errors}`
          : `did: ${line}; errors ${errors}`,
    }).catch(() => undefined);
  }
  if (mode === 'live' && errors > 0)
    await sendAlert({
      level: 'p1',
      title: `Billing sweeps: ${errors} pass error(s) on ${day}`,
      body: SWEEP_PASSES.filter(p => passes[p].errors > 0).join(', '),
    }).catch(() => undefined);
  return summary;
}

/** One pass of the daily cycle. Idempotent: running it twice charges once. */
export async function runBillingCycle(
  now: Date = new Date(),
  provider?: BillingProvider,
  /** Restrict the pass to specific subscriptions (operator re-run for one store). */
  only?: { subscriptionIds?: string[] }
): Promise<CycleSummary> {
  const summary: CycleSummary = {
    examined: 0,
    charged: 0,
    skipped: 0,
    canceled: 0,
    errors: 0,
    expiredCheckouts: await expireStaleCheckouts(now),
    reminders: 0,
    suspended: 0,
  };
  if (!only) {
    for (const id of await findReminderCandidates(now)) {
      try {
        if ((await sendDueReminder(id, now)).sent) summary.reminders++;
      } catch (err) {
        summary.errors++;
        logger.error({ err, subscriptionId: id }, '[billing] reminder threw');
      }
    }
  }
  if (!only) {
    // M-023: deferred webhooks (stored during a freeze) are applied BEFORE the sweeps and the due list. The `*/15` cron owns this
    // pass too (cf/cron.ts); it is deliberately NOT part of `runBillingSweeps` (BILLING-SWEEPS-1221, reviewer change 1).
    await processDeferredBillingWebhooks().catch(err =>
      logger.error({ err }, '[billing] deferred webhook processing failed')
    );
    // The six sweeps, once, in their one order (see `runBillingSweeps`). An operator re-run is always live and keeps no run record.
    const sweeps = await runBillingSweeps(now, provider, 'live', { record: false });
    summary.errors += Object.values(sweeps.passes).reduce((n, p) => n + p.errors, 0);
    summary.reminders += sweeps.passes.graceNoticeResend?.count ?? 0;
  }
  const ids = await findDueSubscriptionIds(now, only);
  for (const id of ids) {
    summary.examined++;
    try {
      const r = await renewSubscription(id, now, provider);
      if (r.action === 'charged') summary.charged++;
      else if (r.action === 'skipped') summary.skipped++;
      else if (r.action === 'suspended') summary.suspended++;
      else summary.canceled++;
    } catch (err) {
      summary.errors++;
      logger.error({ err, subscriptionId: id }, '[billing] renewal threw');
    }
  }
  return summary;
}

// ───────────────────────── merchant plan operations ───────────────────────

export type ChangePlanResult =
  | {
      mode: 'upgraded';
      status: 'succeeded' | 'failed' | 'pending';
      eventId: string;
      /** What was charged: the prorated difference (Ruling G35-PRORATE-1). */
      amountMinor: number;
    }
  | { mode: 'scheduled'; effectiveAt: Date; planCode: string };

/** What a plan change would do and cost right now: the change-plan screen, the assistant card and `changePlan` itself. */
interface ChangePlanPreview {
  planCode: string;
  interval: BillingInterval;
  quote: PlanChangeQuote;
  /**
   * How an upgrade is priced (money review of #887). `prorated`: the current period was PAID, so the difference for the
   * days left is charged and the period is kept. `full`: nothing was paid for the current term (a trial, or a plan the
   * team assigned with no payment), so the new plan's full price is charged and a fresh period starts now.
   */
  basis: 'prorated' | 'full';
}

/**
 * What was actually paid for the current period (VAT included): succeeded plan payments (checkout, renewal, upgrade,
 * manual payment naming a catalogue plan, so never an add-on) since the period started (one day of slack), minus the
 * refunds that succeeded against them. 0 = the term was not paid for (trial, team-assigned).
 */
export async function paidForCurrentPeriod(
  storeId: string,
  periodStart: Date,
  planCodes: string[],
  /** The plan the store is on and the end of this period: an upgrade INTO that plan priced for this period already paid its difference. */
  current: { planCode: string; periodEnd: Date | null },
  /** Inside a store transaction already (the manual-payment path): read through it instead of opening another. */
  inTx?: Tx
): Promise<{ paidMinor: number; currentPlanPaidInFull: boolean }> {
  const since = new Date(periodStart.getTime() - 86_400_000);
  const run = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    inTx ? fn(inTx) : withStore(storeId, fn);
  const charges = await run(tx =>
    tx.billingEvent.findMany({
      where: {
        storeId,
        status: 'succeeded',
        amountMinor: { gt: 0 },
        type: { in: ['checkout', 'renewal', 'upgrade', 'manual_payment'] },
        planCode: { in: planCodes },
        // made since the period began, or made earlier FOR it: a renewal paid ahead is up to a week old by then
        OR: [
          { createdAt: { gte: since } },
          ...(current.periodEnd ? [{ forPeriodEnd: current.periodEnd }] : []),
        ],
      },
      select: {
        id: true,
        amountMinor: true,
        type: true,
        planCode: true,
        forPeriodEnd: true,
        raw: true,
      },
    })
  );
  if (charges.length === 0) return { paidMinor: 0, currentPlanPaidInFull: false };
  const refunds = await run(tx =>
    tx.billingEvent.findMany({
      where: {
        storeId,
        type: 'refund',
        status: 'succeeded',
        relatedEventId: { in: charges.map(c => c.id) },
      },
      select: { amountMinor: true, relatedEventId: true },
    })
  );
  const paid = charges.reduce((n, c) => n + c.amountMinor, 0);
  const paidMinor = Math.max(0, paid - refunds.reduce((n, r) => n + r.amountMinor, 0));
  // G35-PRORATE-1: base + the prorated difference of an earlier upgrade of THIS period together bought the current plan's
  // whole period, but their sum is below the plan's catalogue total (the difference is for the days left only). A second
  // upgrade must credit that whole total, or it charges the merchant the first upgrade's missing days again. An upgrade
  // row with any refund against it is not trusted this way: the plain paid-minus-refunds sum applies.
  const refunded = new Set(refunds.map(r => r.relatedEventId));
  const currentPlanPaidInFull =
    current.periodEnd !== null &&
    charges.some(
      c =>
        // a prorated MANUAL upgrade (PLAN-AI-1) is the same thing: its ledger row says so in raw.prorated
        (c.type === 'upgrade' ||
          (c.type === 'manual_payment' &&
            (c.raw as { prorated?: unknown } | null)?.prorated === true)) &&
        c.planCode === current.planCode &&
        c.forPeriodEnd?.getTime() === current.periodEnd!.getTime() &&
        !refunded.has(c.id)
    );
  return { paidMinor, currentPlanPaidInFull };
}

/**
 * Price a card plan change for a store (Ruling G35-PRORATE-1) without changing anything. Throws the same refusals
 * `changePlan` would (no subscription, comped, same plan, no price). An upgrade is prorated ONLY for an active, paid,
 * still-running period, crediting min(catalogue price, what was paid); a trial or an unpaid (team-assigned) term pays
 * the full new price for a fresh period; an upgrade while the period has already ended is refused (409 RENEW_FIRST),
 * never priced at zero.
 */
export async function previewChangePlan(args: {
  storeId: string;
  planCode: string;
  now?: Date;
}): Promise<ChangePlanPreview> {
  const now = args.now ?? new Date();
  const sub = await loadSub(args.storeId);
  if (!sub) throw new AppError(409, 'NO_SUBSCRIPTION', 'Start a plan first');
  if (sub.status === 'comped' || isGrantedPlan(sub.planCode)) {
    throw new AppError(409, 'STORE_COMPED', 'Comped stores are not billed');
  }
  const interval = isInterval(sub.billingInterval) ? sub.billingInterval : 'monthly';
  const { plan, price } = await loadPayablePlan(args.planCode, interval);
  if (plan.code === sub.planCode && !sub.pendingPlanCode) {
    throw new AppError(400, 'SAME_PLAN', 'Already on this plan');
  }
  const catalogue = await planCatalogue();
  const current = catalogue.find(p => p.code === sub.planCode);
  const currentPrice = (current && priceFor(current, interval)) || 0;
  const vat = await resolvePlatformVat();
  const isUpgrade = price > currentPrice;
  const periodEnd = sub.currentPeriodEnd;

  if (isUpgrade) {
    const ended = periodEnd !== null && periodEnd.getTime() <= now.getTime();
    if (!['active', 'trialing'].includes(sub.status) || (sub.status === 'active' && ended)) {
      // C2: a period that is over (or a store past due) has nothing left to prorate: renewing comes first.
      throw new AppError(
        409,
        'RENEW_FIRST',
        'The paid period has ended: renew the current plan first, then upgrade'
      );
    }
    const periodStart =
      sub.currentPeriodStart ?? (periodEnd ? periodStartFor(periodEnd, interval) : now);
    const { paidMinor: paid, currentPlanPaidInFull } =
      sub.status === 'active' && periodEnd
        ? await paidForCurrentPeriod(
            args.storeId,
            periodStart,
            catalogue.map(p => p.code),
            { planCode: sub.planCode, periodEnd }
          )
        : { paidMinor: 0, currentPlanPaidInFull: false };
    if (paid === 0 || !periodEnd) {
      // C1: a trial or a term the team assigned with no payment: the full new price, a fresh period from now.
      const charge = subscriptionChargeAmount(price, vat);
      const freshEnd = addInterval(now, interval);
      return {
        planCode: plan.code,
        interval,
        basis: 'full',
        quote: {
          kind: 'upgrade',
          remainingDays: 0,
          periodDays: 0,
          currentTotalMinor: 0,
          newTotalMinor: charge.totalMinor,
          charge,
          effectiveAt: now,
          periodEnd: freshEnd,
        },
      };
    }
    const quote = quotePlanChange({
      currentPriceMinor: currentPrice,
      newPriceMinor: price,
      periodStart,
      periodEnd,
      now,
      vat,
      // C3: never credit more than was paid for this period; an earlier upgrade INTO the current plan this period = its whole total
      paidTotalMinor: currentPlanPaidInFull ? null : paid,
    });
    return { planCode: plan.code, interval, basis: 'prorated', quote };
  }

  const end = periodEnd ?? now;
  const quote = quotePlanChange({
    currentPriceMinor: currentPrice,
    newPriceMinor: price,
    periodStart: sub.currentPeriodStart ?? periodStartFor(end, interval),
    periodEnd: end,
    now,
    vat,
  });
  return { planCode: plan.code, interval, basis: 'prorated', quote };
}

export async function changePlan(args: {
  storeId: string;
  planCode: string;
  /** The amount the merchant was shown (quote endpoint). Given and different from today's quote = 409, nothing charged. */
  expectedAmountMinor?: number;
  now?: Date;
  provider?: BillingProvider;
}): Promise<ChangePlanResult> {
  await assertPayableStore(args.storeId);
  const now = args.now ?? new Date();
  // The card provider is resolved only where a card is charged (the upgrade below): a downgrade or a switch to the free
  // plan charges nothing, so it must work with card billing off (BILLING_PROVIDER=none throws CARD_BILLING_DISABLED).
  const sub = await loadSub(args.storeId);
  if (!sub) throw new AppError(409, 'NO_SUBSCRIPTION', 'Start a plan first');
  if (sub.status === 'comped' || isGrantedPlan(sub.planCode)) {
    throw new AppError(409, 'STORE_COMPED', 'Comped stores are not billed');
  }
  if (args.planCode === FREE_PLAN_CODE) {
    await cancelSubscription({ storeId: args.storeId });
    return {
      mode: 'scheduled',
      effectiveAt: sub.currentPeriodEnd ?? now,
      planCode: FREE_PLAN_CODE,
    };
  }
  const { planCode, interval, quote, basis } = await previewChangePlan({ ...args, now });
  // A change that charges a card is refused first, and typed, with card billing off (BILLING_PROVIDER=none): answering
  // "add a payment method" there would send the merchant to a card form that cannot work. A downgrade charges nothing.
  if (quote.kind === 'upgrade' && quote.charge.totalMinor > 0)
    void (args.provider ?? getBillingProvider());
  if (
    !sub.providerPaymentMethodRef ||
    !sub.provider ||
    !(sub.status === 'active' || (sub.status === 'trialing' && basis === 'full'))
  ) {
    throw new AppError(409, 'NO_PAYMENT_METHOD', 'Start a checkout to add a payment method first');
  }
  const plan = (await loadPayablePlan(planCode, interval)).plan;
  if (
    args.expectedAmountMinor !== undefined &&
    args.expectedAmountMinor !== (quote.kind === 'upgrade' ? quote.charge.totalMinor : 0)
  ) {
    throw new AppError(
      409,
      'QUOTE_CHANGED',
      'The amount changed since it was shown; check it again',
      {
        amountMinor: quote.kind === 'upgrade' ? quote.charge.totalMinor : 0,
      }
    );
  }

  if (quote.kind === 'upgrade' && quote.charge.totalMinor > 0) {
    // UPGRADE (Ruling G35-PRORATE-1). prorated: the difference for the days left, same period (the row names the period
    // it was priced for). full: the new plan's full price, a fresh period from the payment (`forPeriodEnd` null).
    const forPeriodEnd = basis === 'prorated' ? sub.currentPeriodEnd : null;
    const amount = quote.charge;
    // C4: ONE upgrade charge per (subscription, period, target plan) at a time. A pending one is returned, not repeated.
    const prior = await withStore(args.storeId, tx =>
      tx.billingEvent.findMany({
        where: {
          storeId: args.storeId,
          subscriptionId: sub.id,
          type: 'upgrade',
          planCode: plan.code,
          forPeriodEnd,
        },
        select: { id: true, status: true, amountMinor: true },
      })
    );
    const pending = prior.find(p => p.status === 'pending');
    if (pending) {
      return {
        mode: 'upgraded',
        status: 'pending',
        eventId: pending.id,
        amountMinor: pending.amountMinor,
      };
    }
    const provider = args.provider ?? getBillingProvider();
    const key = upgradeKey(sub.id, plan.code, sub.currentPeriodEnd, prior.length + 1);
    const eventId = await claimEvent({
      storeId: args.storeId,
      subscriptionId: sub.id,
      type: 'upgrade',
      planCode: plan.code,
      billingInterval: interval,
      forPeriodEnd,
      amountMinor: amount.totalMinor,
      charge: amount,
      provider: provider.name,
      idempotencyKey: key,
    });
    if (!eventId) {
      // a concurrent submit claimed the same key first: answer with ITS charge, never charge twice
      const held = await withStore(args.storeId, tx =>
        tx.billingEvent.findFirst({
          where: { storeId: args.storeId, idempotencyKey: key },
          select: { id: true, status: true, amountMinor: true },
        })
      );
      if (!held)
        throw new AppError(409, 'UPGRADE_IN_PROGRESS', 'An upgrade charge is already in progress');
      return {
        mode: 'upgraded',
        status: held.status === 'succeeded' || held.status === 'failed' ? held.status : 'pending',
        eventId: held.id,
        amountMinor: held.amountMinor,
      };
    }
    let token: string;
    try {
      token = encryption.decrypt(sub.providerPaymentMethodRef);
    } catch {
      await settleCharge(
        eventId,
        { status: 'failed', failureReason: 'payment_method_unreadable' },
        now
      );
      return { mode: 'upgraded', status: 'failed', eventId, amountMinor: amount.totalMinor };
    }
    const r = await chargeAndSettle({
      provider,
      eventId,
      token,
      amountMinor: amount.totalMinor,
      idempotencyKey: key,
      description:
        basis === 'prorated'
          ? `${plan.nameEn} upgrade (${interval}, ${quote.remainingDays}/${quote.periodDays} days)`
          : `${plan.nameEn} (${interval})`,
      now,
    });
    return { mode: 'upgraded', status: r.settled, eventId, amountMinor: amount.totalMinor };
  }

  // DOWNGRADE (or an upgrade with no paid day left, or a switch back to the current plan): at the period end; the
  // renewal then charges the plan in `pendingPlanCode` (null = the current plan) at its full price.
  const pendingPlanCode = plan.code === sub.planCode ? null : plan.code;
  await withStore(args.storeId, tx =>
    tx.storeSubscription.update({
      where: { storeId: args.storeId },
      // a card switch carries no interval: an earlier InstaPay interval pick dies with the schedule it belonged to
      data: { ...CLEAR_PENDING_PLAN_CHANGE, pendingPlanCode, cancelAtPeriodEnd: false },
    })
  );
  return { mode: 'scheduled', effectiveAt: sub.currentPeriodEnd ?? now, planCode: plan.code };
}

interface CancelResult {
  mode: 'at_period_end' | 'immediate' | 'after_receipt';
  effectiveAt: Date | null;
}
const CANCEL_ATTEMPTS = 3;

/**
 * Every press keeps its time, also a second one: a receipt sent before it no longer makes the plan go on. Our approval can land
 * while this runs, so each write applies only to the row it was decided on; otherwise it is decided again on the new row.
 */
export async function cancelSubscription(args: {
  storeId: string;
  now?: Date;
}): Promise<CancelResult> {
  const at = args.now ?? new Date();
  for (let i = 0; i < CANCEL_ATTEMPTS; i++) {
    const done = await tryCancel(args.storeId, at);
    if (done) return done;
  }
  throw new AppError(
    409,
    'SUBSCRIPTION_CHANGED',
    'The subscription changed while it was being canceled; retry',
    { retryable: true }
  );
}

/** Null = the row changed between reading and writing: nothing was canceled. */
async function tryCancel(storeId: string, at: Date): Promise<CancelResult | null> {
  const sub = await loadSub(storeId);
  if (!sub || sub.status === 'canceled' || sub.planCode === FREE_PLAN_CODE) {
    throw new AppError(409, 'NOTHING_TO_CANCEL', 'There is no paid plan to cancel');
  }
  if (sub.status === 'comped')
    throw new AppError(409, 'STORE_COMPED', 'Comped stores are not billed');
  const canceled = { cancelAtPeriodEnd: true, cancelRequestedAt: at };
  const stillSame = samePlanState(sub);
  // RECEIPT-THEN-CANCEL-1: they probably paid already, so the cancellation waits for our answer, also past the due date.
  const dueAt = periodEndOf(sub);
  if (
    sub.billingMethod === 'instapay' &&
    dueAt &&
    receiptHolds(sub, await receiptReview(storeId, dueAt))
  ) {
    const { count } = await withStore(storeId, tx =>
      tx.storeSubscription.updateMany({ where: stillSame, data: canceled })
    );
    return count > 0 ? { mode: 'after_receipt', effectiveAt: null } : null;
  }
  if (sub.status === 'past_due' || !sub.currentPeriodEnd) {
    const effects: BillingEffect[] = [];
    const ended = await withStore(storeId, async tx => {
      // Read again AFTER the receipt: an approval writes the row before it closes the receipt.
      const row = await tx.storeSubscription.findFirst({ where: stillSame });
      return !!row && downgradeToFree(tx, storeId, 'canceled', effects, { row, at });
    });
    await runBillingEffects(effects);
    return ended ? { mode: 'immediate', effectiveAt: null } : null;
  }
  const { count } = await withStore(storeId, tx =>
    tx.storeSubscription.updateMany({
      where: stillSame,
      data: { ...canceled, ...CLEAR_PENDING_PLAN_CHANGE },
    })
  );
  return count > 0 ? { mode: 'at_period_end', effectiveAt: sub.currentPeriodEnd } : null;
}

export async function resumeSubscription(args: { storeId: string }): Promise<void> {
  const sub = await loadSub(args.storeId);
  const overdueCanceled = sub?.status === 'past_due' && sub.cancelAtPeriodEnd;
  if (!sub || !(['active', 'trialing'].includes(sub.status) || overdueCanceled)) {
    throw new AppError(409, 'NOTHING_TO_RESUME', 'Nothing to resume');
  }
  // QA-123 (a): a scheduled plan change also overwrote `billingInterval` with the new plan's interval, so "keep my plan"
  // must put the interval back too - read from the period the store actually paid (its own dates), else left as is.
  const restored = sub.status === 'active' ? intervalOfPeriod(sub) : null;
  await withStore(args.storeId, tx =>
    tx.storeSubscription.update({
      where: { storeId: args.storeId },
      data: {
        cancelAtPeriodEnd: false,
        ...CLEAR_PENDING_PLAN_CHANGE,
        ...(sub.pendingPlanCode && restored ? { billingInterval: restored } : {}),
      },
    })
  );
}

// ───────────────────────────── webhooks ───────────────────────────────────

export interface WebhookResult {
  duplicate: boolean;
  outcome: 'processed' | 'ignored' | 'deferred' | 'held';
  detail?: string;
}

/**
 * #627: a signed `charge.succeeded` we cannot match to what we billed (unknown order, a different amount or currency, or no
 * amount / currency at all) is MONEY THE MERCHANT PAID. It is never `ignored`: the dedupe row is kept as `held` with the
 * facts in `detail` (JSON), a P1 alert goes out after the commit, and the super-admin billing page lists it until a person
 * resolves it (`resolveHeldBillingWebhook`). The provider still gets 200: the fact is recorded, a retry adds nothing.
 */
const WEBHOOK_HELD = 'held';
const WEBHOOK_HELD_RESOLVED = 'held_resolved';
interface HeldBillingWebhook {
  reason:
    | 'unknown_order'
    | 'amount_mismatch'
    | 'currency_mismatch'
    | 'amount_missing'
    | 'currency_missing'
    | 'kind_mismatch'
    | 'row_resolved';
  /** The ledger row's earlier failure reason, replaced by the `held:` marker. */
  priorFailureReason?: string;
  /** The billing provider that owns the row (set by `holdLedgerRow`; the alert names it). */
  provider?: string;
  kind: string;
  storeId: string | null;
  merchantOrderId: string | null;
  providerRef: string | null;
  expectedMinor: number | null;
  gotMinor: number | null;
  expectedCurrency: string | null;
  gotCurrency: string | null;
  occurredAt: string;
}

/**
 * Apply a VERIFIED provider event. Dedupe (UNIQUE provider+eventId), the
 * settlement and its subscription effects share ONE transaction, so a crash
 * never leaves an event "seen" but unapplied (the provider's retry re-runs it).
 */
export async function applyWebhookEvent(
  providerName: string,
  event: BillingWebhookEvent,
  now: Date = new Date()
): Promise<WebhookResult> {
  const effects: BillingEffect[] = [];
  // A signed provider callback names a ledger row or a provider reference, not a
  // store: the store comes from a definer, and the dedupe + settlement then run
  // in ONE transaction scoped to it. With no resolvable store only the (store-less)
  // dedupe ledger is touched and the event is ignored.
  let webhookStoreId: string | null = null;
  if (event.kind === 'refund.succeeded' || event.kind === 'refund.failed') {
    webhookStoreId = event.providerRef
      ? await getBillingRefundStoreId(providerName, event.providerRef)
      : null;
    // A refund Ebda did not start (gateway dashboard, reversal) has no pending refund row to find the store by: the
    // charge it reverses does, through the merchant order id the gateway echoes (#837).
    if (!webhookStoreId && event.merchantOrderId && UUID_RE.test(event.merchantOrderId)) {
      webhookStoreId = await getEntityStoreId('billing_event', event.merchantOrderId);
    }
  } else if (
    event.kind !== 'ignored' &&
    event.merchantOrderId &&
    UUID_RE.test(event.merchantOrderId)
  ) {
    webhookStoreId = await getEntityStoreId('billing_event', event.merchantOrderId);
  }
  const scopedStoreId = webhookStoreId;
  const reversals: ReversalOutcome[] = [];
  let unmatchedReversal = false;
  let ambiguousReversal = false;
  const heldRef: { v: HeldBillingWebhook | null } = { v: null };
  const applyInner = async (tx: Tx): Promise<WebhookResult> => {
    const ignore = async (detail: string): Promise<WebhookResult> => {
      await tx.billingWebhookEvent.updateMany({
        where: { provider: providerName, eventId: event.eventId },
        data: { outcome: 'ignored', detail },
      });
      return { duplicate: false, outcome: 'ignored', detail };
    };

    if (event.kind === 'ignored') return ignore('unhandled_event');
    let currentRow: { failureReason: string | null } | null = null;
    const hold = async (
      reason: HeldBillingWebhook['reason'],
      expected: { amountMinor: number; currency: string } | null
    ): Promise<WebhookResult> => {
      const info: HeldBillingWebhook = {
        reason,
        kind: event.kind,
        storeId: scopedStoreId,
        merchantOrderId: event.merchantOrderId,
        providerRef: event.providerRef,
        expectedMinor: expected?.amountMinor ?? null,
        gotMinor: event.amountMinor,
        expectedCurrency: expected?.currency ?? null,
        gotCurrency: event.currency,
        occurredAt: event.occurredAt.toISOString(),
      };
      await tx.billingWebhookEvent.updateMany({
        where: { provider: providerName, eventId: event.eventId },
        data: { outcome: WEBHOOK_HELD, detail: JSON.stringify(info) },
      });
      // the ledger row (when there is one) carries the hold too, so NO other settle path (the stuck-charge sweep, a
      // later delivery) can settle it while a person has not decided (maySettle)
      // (an already-held row keeps its FIRST reason: the later delivery is still recorded on its own dedupe row)
      if (
        event.merchantOrderId &&
        scopedStoreId &&
        UUID_RE.test(event.merchantOrderId) &&
        !currentRow?.failureReason?.startsWith('held')
      )
        await tx.billingEvent.updateMany({
          where: {
            id: event.merchantOrderId,
            storeId: scopedStoreId,
            // only THIS provider's own charge row: a foreign/refund row with a guessed id is never marked
            provider: providerName,
            type: { not: 'refund' },
            status: { in: ['pending', 'failed'] },
            AND: [NOT_HELD],
          },
          data: { failureReason: `${HELD_ROW_PREFIX}${reason}` },
        });
      heldRef.v = info;
      return { duplicate: false, outcome: 'held', detail: reason };
    };
    const isCharge = event.kind === 'charge.succeeded';

    // Refund confirmations (async refunds only; sync ones are settled by refundCharge).
    if (event.kind === 'refund.succeeded' || event.kind === 'refund.failed') {
      const refundRow =
        event.providerRef && scopedStoreId
          ? await tx.billingEvent.findFirst({
              where: {
                storeId: scopedStoreId,
                type: 'refund',
                provider: providerName,
                providerRef: event.providerRef,
                status: 'pending',
              },
            })
          : null;
      if (!refundRow) {
        if (event.kind !== 'refund.succeeded' || !event.providerRef)
          return ignore('unknown_refund');
        // A confirmed refund Ebda did not start (#837): book it against the charge it reverses. Never dropped: a
        // reversal that matches no charge pages a person below.
        const charge = scopedStoreId
          ? await findReversedCharge(tx, scopedStoreId, providerName, event)
          : null;
        if (!charge) {
          unmatchedReversal = true;
          return ignore('unknown_refund');
        }
        const known = await reversalIdentity(tx, charge, providerName, event.providerRef);
        if (known.kind === 'booked') return ignore('refund_already_booked');
        if (known.kind === 'ebda_refund_pending' && refundInFlight(known.row, now)) {
          // Ebda Store started a refund on this charge minutes ago and its API call has not written the ref yet: the
          // webhook can beat the response (Ruling MONEY-REVERSAL-2). Whatever the amount, nothing is booked from here
          // while it is in flight: the gateway redelivers, and once refundCharge has written the ref the delivery
          // matches that row (or, past the window, is booked once and paged). Booking now could count the money twice.
          throw new AppError(
            503,
            'REFUND_NOT_YET_RECORDED',
            'An Ebda Store refund for this charge is still being recorded; retry shortly',
            { retryable: true }
          );
        }
        if (known.kind === 'ebda_refund_unreferenced') {
          ambiguousReversal = true;
          return ignore('refund_ambiguous');
        }
        const out = await applyOutOfBandReversalInTx(
          tx,
          charge,
          {
            provider: providerName,
            ref: event.providerRef,
            amountMinor: event.amountMinor,
            operation: 'refund',
            source: 'webhook',
          },
          now,
          effects
        );
        if (out) reversals.push(out);
        return { duplicate: false, outcome: 'processed', detail: 'out_of_band_reversal' };
      }
      await settleRefundInTx(
        tx,
        refundRow.storeId,
        refundRow.id,
        event.kind === 'refund.succeeded',
        event.failureReason,
        effects
      );
      return { duplicate: false, outcome: 'processed' };
    }

    const row =
      event.merchantOrderId && UUID_RE.test(event.merchantOrderId) && scopedStoreId
        ? await tx.billingEvent.findUnique({
            where: { id: event.merchantOrderId, storeId: scopedStoreId },
          })
        : null;
    currentRow = row;
    if (!row || row.provider !== providerName || row.type === 'refund') {
      logger.warn({ providerName, eventId: event.eventId }, '[billing] webhook for unknown order');
      return isCharge ? hold('unknown_order', null) : ignore('unknown_order');
    }
    // A person already decided this row (held_resolved:*): FINAL. Record the late delivery as a needs-attention fact
    // (never drop money), P1 only when it is a success; the provider still gets 200; nothing is settled or re-held.
    if (row.failureReason?.startsWith(RESOLVED_ROW_PREFIX)) {
      const info: HeldBillingWebhook = {
        reason: 'row_resolved',
        kind: event.kind,
        provider: providerName,
        storeId: scopedStoreId,
        merchantOrderId: row.id,
        providerRef: event.providerRef,
        expectedMinor: row.amountMinor,
        gotMinor: event.amountMinor,
        expectedCurrency: row.currency,
        gotCurrency: event.currency,
        occurredAt: event.occurredAt.toISOString(),
      };
      await tx.billingWebhookEvent.updateMany({
        where: { provider: providerName, eventId: event.eventId },
        data: { outcome: WEBHOOK_HELD, detail: JSON.stringify(info) },
      });
      if (isCharge) heldRef.v = info;
      return { duplicate: false, outcome: 'held', detail: 'row_resolved' };
    }
    const expected = { amountMinor: row.amountMinor, currency: row.currency };
    // A card event settles ONLY a card_setup row, and a charge event never does:
    // otherwise a "card saved" delivery could activate a paid plan with no money,
    // or a charge could be booked against a no-charge setup.
    const isCardEvent = event.kind === 'card.saved' || event.kind === 'card.failed';
    if (isCardEvent !== (row.type === 'card_setup')) {
      logger.error(
        { eventId: event.eventId, kind: event.kind, rowType: row.type },
        '[billing] webhook kind does not match the ledger row'
      );
      return isCharge ? hold('kind_mismatch', expected) : ignore('kind_mismatch');
    }
    // a success MUST carry its amount and currency: a charge we cannot check is held, never settled on trust
    if (isCharge && event.amountMinor === null) return hold('amount_missing', expected);
    if (isCharge && !event.currency) return hold('currency_missing', expected);
    if (event.amountMinor !== null && event.amountMinor !== row.amountMinor) {
      logger.error(
        { eventId: event.eventId, expected: row.amountMinor, got: event.amountMinor },
        '[billing] webhook amount mismatch'
      );
      return isCharge ? hold('amount_mismatch', expected) : ignore('amount_mismatch');
    }
    if (event.currency && event.currency.toUpperCase() !== String(row.currency).toUpperCase())
      return isCharge ? hold('currency_mismatch', expected) : ignore('currency_mismatch');
    const settled = await settleInTx(
      tx,
      row.id,
      {
        status:
          event.kind === 'charge.succeeded' || event.kind === 'card.saved' ? 'succeeded' : 'failed',
        providerRef: event.providerRef,
        failureReason: event.failureReason,
        raw: event.raw,
        cardToken: event.card?.token,
        cardLast4: event.card?.last4,
        cardBrand: event.card?.brand,
        customerRef: event.customerRef,
        amountSource: 'gateway',
        amountMinor: event.amountMinor,
        currency: event.currency,
      },
      now,
      effects
    );
    // the shared predicate refused (an open hold on the row): the delivery is recorded as held, not processed
    if (settled.refused) {
      await tx.billingWebhookEvent.updateMany({
        where: { provider: providerName, eventId: event.eventId },
        data: {
          outcome: WEBHOOK_HELD,
          detail: JSON.stringify({
            reason: 'row_already_held',
            merchantOrderId: row.id,
            storeId: scopedStoreId,
          }),
        },
      });
      return { duplicate: false, outcome: 'held', detail: 'row_already_held' };
    }
    return { duplicate: false, outcome: 'processed' };
  };
  // The dedupe row is a CLAIM, not a receipt: it is inserted as `processing` and finalised after the settlement. On
  // Postgres a failure rolls the claim back with everything else; D1 commits the claim at once, so a failure deletes it
  // and a crash leaves a `processing` row that the provider's retry may take over once it is stale. Without this a
  // throw after the claim turned the provider's retry into a "replay" and the paid checkout never got its plan.
  let tookDeferred = false;
  const apply = async (tx: Tx): Promise<WebhookResult> => {
    const ins = await tx.billingWebhookEvent.createMany({
      data: [
        {
          provider: providerName,
          eventId: event.eventId,
          eventType: event.kind,
          outcome: WEBHOOK_PROCESSING,
        },
      ],
      skipDuplicates: true,
    });
    if (ins.count === 0) {
      // A delivery that arrived during the cutover freeze was stored `deferred` (handleBillingWebhook); whoever flips it
      // to `processing` first (this delivery or the deferred-queue processor) applies it, exactly once.
      const fromDeferred = await tx.billingWebhookEvent.updateMany({
        where: { provider: providerName, eventId: event.eventId, outcome: WEBHOOK_DEFERRED },
        data: { outcome: WEBHOOK_PROCESSING, receivedAt: now },
      });
      tookDeferred = fromDeferred.count === 1;
      const takeover = tookDeferred
        ? { count: 1 }
        : await tx.billingWebhookEvent.updateMany({
            where: {
              provider: providerName,
              eventId: event.eventId,
              outcome: WEBHOOK_PROCESSING,
              receivedAt: { lt: new Date(now.getTime() - WEBHOOK_CLAIM_STALE_MS) },
            },
            data: { receivedAt: now },
          });
      if (takeover.count === 0) {
        const held = await tx.billingWebhookEvent.findFirst({
          where: { provider: providerName, eventId: event.eventId, outcome: WEBHOOK_PROCESSING },
          select: { id: true },
        });
        if (held)
          throw new AppError(
            503,
            'WEBHOOK_IN_FLIGHT',
            'This webhook is being processed; retry shortly',
            { retryable: true }
          );
        return { duplicate: true, outcome: 'ignored', detail: 'replay' };
      }
    }
    try {
      const out = await applyInner(tx);
      await tx.billingWebhookEvent.updateMany({
        where: { provider: providerName, eventId: event.eventId, outcome: WEBHOOK_PROCESSING },
        // `detail` held the encrypted deferred event (card token included): gone once applied
        data: { outcome: 'processed', detail: null },
      });
      return out;
    } catch (err) {
      if (await onD1()) {
        // a claim taken over from the deferred queue goes BACK to the queue (the payment must not be forgotten)
        const release = tookDeferred
          ? tx.billingWebhookEvent.updateMany({
              where: {
                provider: providerName,
                eventId: event.eventId,
                outcome: WEBHOOK_PROCESSING,
              },
              data: { outcome: WEBHOOK_DEFERRED },
            })
          : tx.billingWebhookEvent.deleteMany({
              where: {
                provider: providerName,
                eventId: event.eventId,
                outcome: WEBHOOK_PROCESSING,
              },
            });
        await release.catch(undo =>
          logger.error(
            { err: undo, eventId: event.eventId },
            '[billing] could not release a webhook claim'
          )
        );
      }
      throw err;
    }
  };
  const result = webhookStoreId
    ? await withStore(webhookStoreId, apply)
    : await apply(prisma as unknown as Tx);
  await runBillingEffects(effects);
  for (const r of reversals) alertReversal(r);
  if (unmatchedReversal) {
    void sendAlert({
      level: 'p1',
      title: 'Billing: a gateway refund matches no Ebda Store charge',
      body: `${providerName} confirmed a refund (transaction ${event.providerRef}, order ${event.merchantOrderId ?? 'none'}, amount ${event.amountMinor ?? 'not stated'} piastres) that Ebda Store did not start and that matches no charge. Nothing was revoked. Find the store in the gateway dashboard and record it by hand.`,
    }).catch(() => undefined);
  }
  if (ambiguousReversal) void alertAmbiguousReversal(providerName, event.providerRef);
  if (result.outcome === 'held' && heldRef.v)
    await alertHeldBillingWebhook(providerName, event.eventId, heldRef.v);
  return result;
}

async function alertHeldBillingWebhook(
  providerName: string,
  eventId: string,
  h: HeldBillingWebhook
): Promise<void> {
  const { sendAlert } = await import('../alerts.service.js');
  await sendAlert({
    level: 'p1',
    ...(h.storeId ? { scope: 'store' as const, store: { id: h.storeId, name: h.storeId } } : {}),
    source: `billing.webhook.held.${h.reason}`,
    title: `Subscription payment held: ${h.reason}`,
    body: `${providerName} reported a successful charge we could not match (${h.reason}): expected ${h.expectedMinor ?? '?'} ${h.expectedCurrency ?? ''}, got ${h.gotMinor ?? '?'} ${h.gotCurrency ?? ''}. The merchant may have paid without being upgraded. Resolve it on the super-admin billing page (Held payments).`,
    context: { provider: providerName, eventId, ...h },
  }).catch(err => logger.error({ err, eventId }, '[billing] held-webhook alert failed'));
}

/**
 * The `billing_webhook_events` client for the held queue. The table is PLATFORM-owned (model-split: d1; GLOBAL_MODELS in the tenant
 * guard: no tenant scope applies), so the queue is read and written where the webhook handler writes it: the platform D1 client once
 * `billing` is on D1 (a bare `prisma` call there is POSTGRES_REMOVED on a Worker), the Postgres client before that. One place, one
 * narrow cast (the D1 client is prisma-shaped), instead of a cast at every call site.
 */
type WebhookEvents = Pick<Tx['billingWebhookEvent'], 'findMany' | 'findFirst' | 'updateMany'>;
async function heldQueueDb(): Promise<WebhookEvents> {
  if (await onD1()) {
    const platform = await platformDb();
    if (platform) return platform.billingWebhookEvent as unknown as WebhookEvents;
  }
  // before billing is on D1 the queue is still the Postgres table
  const postgres = prisma as unknown as Tx;
  return postgres.billingWebhookEvent;
}

/** Super-admin queue: every held subscription payment (newest first), with its facts. */
export async function listHeldBillingWebhooks(args: {
  status: 'open' | 'resolved';
  limit?: number;
  /** also say which open holds are add-on payments (the admin panel); the sweep's digest only counts and skips the extra reads */
  flagAddons?: boolean;
}) {
  const rows = await (
    await heldQueueDb()
  ).findMany({
    where: { outcome: args.status === 'open' ? WEBHOOK_HELD : WEBHOOK_HELD_RESOLVED },
    orderBy: { receivedAt: 'desc' },
    take: Math.min(Math.max(args.limit ?? 100, 1), 200),
  });
  const parsed = rows.map(r => {
    let detail: Record<string, unknown> = {};
    try {
      detail = r.detail ? (JSON.parse(r.detail) as Record<string, unknown>) : {};
    } catch {
      detail = { unparsed: r.detail };
    }
    return { r, detail };
  });
  // Which held rows are ADD-ON payments (the panel offers them only refund / not ours, Ruling ADDON-HELD-CREDIT-A): one ledger read per
  // store, open holds only (a handful).
  const addonRows = new Set<string>();
  if (args.status === 'open' && args.flagAddons) {
    const byStore = new Map<string, string[]>();
    for (const { detail } of parsed) {
      const sid = typeof detail.storeId === 'string' ? detail.storeId : null;
      const oid = typeof detail.merchantOrderId === 'string' ? detail.merchantOrderId : null;
      if (sid && oid && UUID_RE.test(oid)) byStore.set(sid, [...(byStore.get(sid) ?? []), oid]);
    }
    for (const [sid, ids] of byStore) {
      const found = await withStore(sid, tx =>
        tx.billingEvent.findMany({
          where: { storeId: sid, id: { in: ids }, planCode: { startsWith: ADDON_PLAN_PREFIX } },
          select: { id: true },
        })
      ).catch(() => []);
      for (const f of found) addonRows.add(f.id);
    }
  }
  return parsed.map(({ r, detail }) => ({
    id: r.id,
    provider: r.provider,
    eventId: r.eventId,
    receivedAt: r.receivedAt,
    status: args.status,
    ...detail,
    isAddon: typeof detail.merchantOrderId === 'string' && addonRows.has(detail.merchantOrderId),
  }));
}

/**
 * A person settled a held payment (credited the plan by hand, refunded it at the provider, or confirmed it is not ours):
 * the row moves to `held_resolved` with who, when and the note. Only an OPEN hold can be resolved (a second click is 409).
 */
export async function resolveHeldBillingWebhook(args: {
  id: string;
  actorId: string;
  action: 'credited' | 'refunded' | 'not_ours';
  note: string;
  /** the audit row, written BEFORE anything changes: a resolve that cannot be audited changes nothing */
  audit: () => Promise<void>;
}): Promise<void> {
  const queue = await heldQueueDb();
  // An OPEN hold, or a hold an earlier build / attempt already moved to `held_resolved` whose LEDGER row is still `held:` (the
  // queue closed first in the old order and the ledger close then failed): that one must stay resolvable, never a 409 that
  // strands a paid merchant. Whether the ledger half is still owed is decided below, against the ledger row itself.
  const row = await queue.findFirst({
    where: { id: args.id, outcome: { in: [WEBHOOK_HELD, WEBHOOK_HELD_RESOLVED] } },
  });
  if (!row)
    throw new AppError(
      409,
      'HELD_PAYMENT_NOT_OPEN',
      'This held payment is already resolved or does not exist'
    );
  const queueAlreadyClosed = row.outcome === WEBHOOK_HELD_RESOLVED;
  let detail: Record<string, unknown> = {};
  try {
    detail = row.detail ? (JSON.parse(row.detail) as Record<string, unknown>) : {};
  } catch {
    detail = { unparsed: row.detail };
  }
  const priorAction = (detail.resolution as { action?: unknown } | undefined)?.action;
  // Ruling ADDON-HELD-CREDIT-A: nothing can write a hand credit for an add-on, so `credited` could only ever match a later card purchase
  // (a double charge). Refused BEFORE the audit row and before any write: the person refunds it (the merchant can buy again) or marks it
  // not ours.
  if (args.action === 'credited') {
    const preRowId = typeof detail.merchantOrderId === 'string' ? detail.merchantOrderId : null;
    const preStoreId = typeof detail.storeId === 'string' ? detail.storeId : null;
    if (preRowId && preStoreId && UUID_RE.test(preRowId)) {
      const pre = await withStore(preStoreId, tx =>
        tx.billingEvent.findFirst({
          where: { id: preRowId, storeId: preStoreId },
          select: { planCode: true },
        })
      );
      if (pre?.planCode?.startsWith(ADDON_PLAN_PREFIX))
        throw new AppError(
          409,
          'HELD_ADDON_CREDIT_UNSUPPORTED',
          'An add-on payment cannot be credited by hand: refund it (the merchant can buy the add-on again) or mark it not ours'
        );
    }
  }
  await args.audit();
  // 1) the LEDGER row first (the money truth, in its OWN store's scope): a person's decision. Idempotent: a row already
  //    `held_resolved:<same action>` (an earlier attempt whose queue close failed) completes; a failure here leaves the
  //    queue entry OPEN so the resolve can simply be retried. `ledgerStillOwed` = this call found the ledger row still
  //    `held:` and closed it (the only thing a queue entry that is ALREADY closed can still need).
  const rowId = typeof detail.merchantOrderId === 'string' ? detail.merchantOrderId : null;
  const storeId = typeof detail.storeId === 'string' ? detail.storeId : null;
  let ledgerClosedNow = false;
  if (rowId && storeId && UUID_RE.test(rowId))
    await withStore(storeId, async tx => {
      const r = await tx.billingEvent.findFirst({
        where: { id: rowId, storeId },
        select: { failureReason: true, status: true, planCode: true, idempotencyKey: true },
      });
      if (!r || r.status === 'succeeded') return;
      // an add-on's InstaPay CLAIM closes with its held ledger row (idempotent: a retry after a failed queue close repeats it)
      const closeClaim = async () => {
        if (args.action === 'credited') return; // refused up front for an add-on row; a plan row has no claim to close here
        const { closeAddonClaimForResolvedHold } = await import('./addon-claim-close.js');
        await closeAddonClaimForResolvedHold(tx, {
          storeId,
          row: { id: rowId, planCode: r.planCode, idempotencyKey: r.idempotencyKey },
          action: args.action,
          note: args.note,
          actorId: args.actorId,
        });
      };
      if (r.failureReason?.startsWith(RESOLVED_ROW_PREFIX)) {
        if (queueAlreadyClosed) return; // both halves done already: the usual "not open" below
        if (r.failureReason !== `${RESOLVED_ROW_PREFIX}${args.action}`)
          throw new AppError(
            409,
            'HELD_PAYMENT_ACTION_CONFLICT',
            `This payment was already resolved as ${r.failureReason.slice(RESOLVED_ROW_PREFIX.length)}`
          );
        await closeClaim();
        return;
      }
      if (r.failureReason?.startsWith(HELD_ROW_PREFIX)) {
        // the ledger half is still owed for a queue entry an earlier build closed: it completes the decision ALREADY recorded
        if (queueAlreadyClosed && typeof priorAction === 'string' && priorAction !== args.action)
          throw new AppError(
            409,
            'HELD_PAYMENT_ACTION_CONFLICT',
            `This payment was already resolved as ${priorAction}`
          );
        const closed = await tx.billingEvent.updateMany({
          where: { id: rowId, storeId, failureReason: r.failureReason },
          data: { status: 'failed', failureReason: `${RESOLVED_ROW_PREFIX}${args.action}` },
        });
        ledgerClosedNow = closed.count > 0;
        await closeClaim();
      }
    });
  // 2) then the queue entry (already closed by an earlier attempt / build: nothing left to do here unless the ledger half was owed)
  if (queueAlreadyClosed) {
    if (!ledgerClosedNow)
      throw new AppError(
        409,
        'HELD_PAYMENT_NOT_OPEN',
        'This held payment is already resolved or does not exist'
      );
    return;
  }
  const done = await queue.updateMany({
    where: { id: args.id, outcome: WEBHOOK_HELD },
    data: {
      outcome: WEBHOOK_HELD_RESOLVED,
      detail: JSON.stringify({
        ...detail,
        resolution: {
          action: args.action,
          note: args.note,
          by: args.actorId,
          at: new Date().toISOString(),
        },
      }),
    },
  });
  if (done.count < 1)
    throw new AppError(
      409,
      'HELD_PAYMENT_NOT_OPEN',
      'This held payment is already resolved or does not exist'
    );
}

// ───────────────────── refunds / chargebacks made outside Ebda (#837) ─────────────────────

/** Ledger rows that took money by card for a plan: what a gateway reversal can take back. */
const CARD_MONEY_IN_TYPES = ['checkout', 'upgrade', 'renewal'];
/** A full `billing_events` row (the module's LedgerRow carries only the settle fields). */
type BillingEventRow = NonNullable<Awaited<ReturnType<Tx['billingEvent']['findFirst']>>>;

interface ReversalFact {
  provider: string;
  /** The gateway's own id for the reversal transaction (the idempotency key: one ledger row per reversal). */
  ref: string;
  /** As the gateway states it; null = not stated (treated as the whole remainder, and a person is paged). */
  amountMinor: number | null;
  operation: string;
  source: 'webhook' | 'reconcile';
}

interface ReversalOutcome {
  storeId: string;
  chargeId: string;
  refundEventId: string;
  provider: string;
  operation: string;
  source: ReversalFact['source'];
  /** What the gateway said (null = not stated). */
  reportedMinor: number | null;
  /** What the ledger books: never more than the charge still holds. */
  bookedMinor: number;
  /** Reported above what the charge still held: recorded in `raw`, paged, never refused. */
  excessMinor: number;
  fullReversal: boolean;
  revokedPlan: boolean;
}

/**
 * Has this gateway reversal already been booked, or could it be one Ebda Store started itself? The gateway's reversal
 * id is the ONE identity for Ebda-started and external refunds alike:
 *  - `booked`: a refund row with this provider + ref exists, in ANY status (Ebda-started or out-of-band);
 *  - `ebda_refund_pending`: Ebda started a refund on this charge whose API call has not written its ref yet (the
 *    webhook can beat the response; refundCharge records the pending row BEFORE it calls the gateway);
 *  - `ebda_refund_unreferenced`: a succeeded Ebda refund on this charge has no ref (the gateway returned none), so it
 *    cannot be told apart: never auto-booked, a person is paged;
 *  - `new`: nothing Ebda knows of.
 */
async function reversalIdentity(
  tx: Tx,
  charge: BillingEventRow,
  provider: string,
  ref: string
): Promise<
  | { kind: 'booked' | 'ebda_refund_unreferenced' | 'new' }
  | { kind: 'ebda_refund_pending'; row: BillingEventRow }
> {
  const sameRef = await tx.billingEvent.findFirst({
    where: { storeId: charge.storeId, type: 'refund', provider, providerRef: ref },
    select: { id: true },
  });
  if (sameRef) return { kind: 'booked' };
  const unref = await tx.billingEvent.findFirst({
    where: {
      storeId: charge.storeId,
      type: 'refund',
      relatedEventId: charge.id,
      providerRef: null,
      status: { in: ['pending', 'succeeded'] },
    },
    orderBy: { createdAt: 'asc' },
  });
  if (unref?.status === 'pending') return { kind: 'ebda_refund_pending', row: unref };
  if (unref) return { kind: 'ebda_refund_unreferenced' };
  return { kind: 'new' };
}

/**
 * A pending Ebda Store refund whose gateway ref turns out to be booked already by ANOTHER refund row (an out-of-band
 * booking made after the in-flight window): close this one as linked to that booking instead of settling it, so one
 * gateway reversal stays one ledger row. Returns true when it linked.
 */
async function linkToBookedReversal(
  tx: Tx,
  storeId: string,
  refundId: string,
  provider: string,
  ref: string
): Promise<boolean> {
  const booked = await tx.billingEvent.findFirst({
    where: { storeId, type: 'refund', provider, providerRef: ref, NOT: { id: refundId } },
    select: { id: true },
  });
  if (!booked) return false;
  await tx.billingEvent.updateMany({
    where: { id: refundId, storeId, status: 'pending' },
    data: { status: 'failed', failureReason: `linked_to_gateway_reversal:${booked.id}` },
  });
  return true;
}

/**
 * A pending Ebda Store refund counts as "its API call is still running" only this long (Ruling MONEY-REVERSAL-2).
 * Past it, a reversal the gateway reports is booked, and the stuck sweep asks the gateway about the pending row.
 */
const REFUND_IN_FLIGHT_MS = 15 * 60_000;
const refundInFlight = (row: { createdAt: Date }, now: Date) =>
  now.getTime() - row.createdAt.getTime() < REFUND_IN_FLIGHT_MS;

function alertAmbiguousReversal(provider: string, ref: string | null, chargeId?: string): void {
  void sendAlert({
    level: 'p1',
    title: 'Billing: a gateway refund may duplicate an Ebda Store refund',
    body: `${provider} reports reversal ${ref ?? '(no id)'}${chargeId ? ` on charge ${chargeId}` : ''}, and that charge has an Ebda Store refund with no gateway id yet, so they cannot be told apart for sure. A pending refund past its in-flight window, or one of another amount, does not stop the booking (access fails closed); a succeeded one does. Compare the gateway dashboard with /billing-events.`,
  }).catch(() => undefined);
}

/**
 * When the term a card charge paid for ends: a renewal pays from the period end it renewed (`forPeriodEnd`) for one
 * interval; a checkout or upgrade starts a fresh period when it settles (no proration), so from its creation.
 */
function chargeTermEnd(charge: BillingEventRow): Date {
  const interval = isInterval(charge.billingInterval) ? charge.billingInterval : 'monthly';
  const from =
    charge.type === 'renewal' && charge.forPeriodEnd ? charge.forPeriodEnd : charge.createdAt;
  return addInterval(from, interval);
}

async function findReversedCharge(
  tx: Tx,
  storeId: string,
  provider: string,
  event: BillingWebhookEvent
): Promise<BillingEventRow | null> {
  const where = {
    storeId,
    provider,
    type: { in: CARD_MONEY_IN_TYPES },
    status: { in: ['succeeded', 'refunded'] },
  };
  if (event.merchantOrderId && UUID_RE.test(event.merchantOrderId)) {
    const byOrder = await tx.billingEvent.findFirst({
      where: { ...where, id: event.merchantOrderId },
    });
    if (byOrder) return byOrder;
  }
  return event.providerRef
    ? tx.billingEvent.findFirst({ where: { ...where, providerRef: event.providerRef } })
    : null;
}

/**
 * Book a refund or chargeback the gateway made OUTSIDE Ebda against the charge it reverses. Global rule: an external
 * money fact is never refused. It is recorded in full (the reported amount stays in `raw`), the ledger amount is
 * clamped to what the charge still holds, and the excess is paged. Idempotent on the gateway's reversal id.
 *
 * Once the charge is FULLY reversed: the charge flips to `refunded`, the free months it earned are revoked, and if it
 * is the payment behind the CURRENT plan (the latest money-in row of the store) the plan is revoked at once
 * (`downgradeToFree(..., 'payment_reversed')`, which drops every cache layer through the `downgraded` effect). The
 * plan is not put back into dunning: retrying a card whose holder disputed the charge would charge them again. A
 * partial reversal changes no plan; the P1 asks a person to decide.
 */
async function applyOutOfBandReversalInTx(
  tx: Tx,
  charge: BillingEventRow,
  fact: ReversalFact,
  now: Date,
  effects: BillingEffect[]
): Promise<ReversalOutcome | null> {
  const storeId = charge.storeId;
  const key = `oob-reversal:${fact.provider}:${fact.ref}`;
  // One identity (the gateway ref): booked = nothing to do. A succeeded Ebda refund with no ref cannot be told apart:
  // paged, not booked. A PENDING Ebda refund is "in flight" only inside the window (MONEY-REVERSAL-2): the reconcile
  // waits for it; past the window, or for a refund of another amount, the reversal is booked (fail closed on access,
  // never lose the money fact) and a person is paged. A stale pending row of the same amount is closed as superseded
  // so it can never settle a second time; the daily reconcile books the gateway's own record of it if it was real.
  const known = await reversalIdentity(tx, charge, fact.provider, fact.ref);
  if (known.kind === 'booked') return null;
  if (known.kind === 'ebda_refund_unreferenced') {
    if (fact.source === 'reconcile') alertAmbiguousReversal(fact.provider, fact.ref, charge.id);
    return null;
  }
  if (known.kind === 'ebda_refund_pending') {
    const inFlight = refundInFlight(known.row, now);
    if (inFlight && fact.source === 'reconcile') return null;
    alertAmbiguousReversal(fact.provider, fact.ref, charge.id);
    if (!inFlight && (fact.amountMinor === null || fact.amountMinor === known.row.amountMinor)) {
      await tx.billingEvent.updateMany({
        where: { id: known.row.id, storeId, status: 'pending' },
        data: {
          status: 'failed',
          failureReason: `superseded_by_gateway_reversal:${fact.ref}`.slice(0, 200),
        },
      });
    }
  }
  const prior = await tx.billingEvent.aggregate({
    where: { storeId, relatedEventId: charge.id, type: 'refund', status: 'succeeded' },
    _sum: { amountMinor: true },
  });
  const priorMinor = prior._sum.amountMinor ?? 0;
  const remaining = Math.max(0, charge.amountMinor - priorMinor);
  const reported =
    fact.amountMinor !== null && Number.isSafeInteger(fact.amountMinor) && fact.amountMinor > 0
      ? fact.amountMinor
      : null;
  const booked = Math.min(reported ?? remaining, remaining);
  const excess = reported !== null ? reported - booked : 0;
  const refundEventId = crypto.randomUUID();
  await tx.billingEvent.create({
    data: {
      id: refundEventId,
      storeId,
      subscriptionId: charge.subscriptionId,
      type: 'refund',
      planCode: charge.planCode,
      billingInterval: charge.billingInterval,
      amountMinor: booked,
      currency: charge.currency,
      provider: fact.provider,
      providerRef: fact.ref,
      idempotencyKey: key,
      status: 'succeeded',
      relatedEventId: charge.id,
      vatMinor: charge.vatMinor ? Math.round((charge.vatMinor * booked) / charge.amountMinor) : 0,
      raw: {
        outOfBand: true,
        operation: fact.operation,
        source: fact.source,
        reportedAmountMinor: fact.amountMinor,
        excessMinor: excess,
        recordedAt: now.toISOString(),
      },
    },
  });
  const fullReversal = priorMinor + booked >= charge.amountMinor;
  let revokedPlan = false;
  if (fullReversal) {
    const flipped = await tx.billingEvent.updateMany({
      where: { id: charge.id, storeId, status: 'succeeded' },
      data: { status: 'refunded' },
    });
    if (flipped.count > 0) {
      await revokeGrantsForEvent(tx, charge.id, 'payment_refunded', now, storeId);
      // An add-on / AI-pack charge bought no plan period: reversing it ends THAT add-on's term only (the flip above), moves
      // a term queued behind it up, and drops every cache layer (entitlements are NEVER-stale). The plan is untouched.
      if (isAddonRow(charge)) {
        const sku = skuOfPlanCode(charge.planCode);
        if (sku) await replaceQueuedTerms(tx, storeId, sku, now);
        effects.push({ kind: 'addon_granted', storeId });
      }
    }
    if (isAddonRow(charge)) {
      return {
        storeId,
        chargeId: charge.id,
        refundEventId,
        provider: fact.provider,
        operation: fact.operation,
        source: fact.source,
        reportedMinor: fact.amountMinor,
        bookedMinor: booked,
        excessMinor: excess,
        fullReversal,
        revokedPlan: false,
      };
    }
    // add-on / marker rows are not plan payments: they never count as "the payment behind the current plan"
    const recent = await tx.billingEvent.findMany({
      where: {
        storeId,
        type: { in: [...CARD_MONEY_IN_TYPES, 'manual_payment'] },
        status: { in: ['succeeded', 'refunded'] },
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: { id: true, type: true, planCode: true },
    });
    const latest = recent.find(r => !isAddonRow(r) && !isAddonMarkerRow(r)) ?? null;
    const sub = await tx.storeSubscription.findUnique({ where: { storeId } });
    // Revoke when the reversed charge is the payment behind the current plan OR the term it paid for is still running
    // (e.g. a yearly payment followed by an upgrade: the later charge is the latest, but the term the reversed money
    // bought has not ended). Only a charge whose term is fully over leaves access unchanged (MONEY-REVERSAL-1).
    if (
      (latest?.id === charge.id || chargeTermEnd(charge).getTime() > now.getTime()) &&
      sub &&
      ['active', 'trialing', 'past_due'].includes(sub.status) &&
      sub.planCode !== FREE_PLAN_CODE &&
      !isGrantedPlan(sub.planCode)
    ) {
      await downgradeToFree(tx, storeId, 'payment_reversed', effects);
      revokedPlan = true;
    }
  }
  return {
    storeId,
    chargeId: charge.id,
    refundEventId,
    provider: fact.provider,
    operation: fact.operation,
    source: fact.source,
    reportedMinor: fact.amountMinor,
    bookedMinor: booked,
    excessMinor: excess,
    fullReversal,
    revokedPlan,
  };
}

function alertReversal(r: ReversalOutcome): void {
  const what = r.operation === 'chargeback' || r.operation === 'dispute' ? 'chargeback' : 'refund';
  void sendAlert({
    level: 'p1',
    title: `Billing: a ${what} was made outside Ebda Store (${r.provider})`,
    body:
      `Store ${r.storeId}, charge ${r.chargeId}: ${r.provider} reports a ${r.operation} of ` +
      `${r.reportedMinor ?? 'an unstated amount (booked as the whole remainder)'} piastres (via ${r.source}). ` +
      `Booked ${r.bookedMinor} as refund ${r.refundEventId}.` +
      (r.excessMinor > 0
        ? ` ${r.excessMinor} piastres MORE than the charge still held: recorded, not booked. Check the gateway.`
        : '') +
      (r.revokedPlan
        ? ' It paid the current plan: the store is now on free (canceled).'
        : r.fullReversal
          ? ' Fully reversed; it was not the payment behind the current plan, so the plan is unchanged.'
          : ' Partial: the plan is unchanged. Decide whether access should change.'),
  }).catch(() => undefined);
}

/**
 * Daily reversal reconcile (#837). Kashier's webhook docs list no chargeback / dispute event, so a webhook alone
 * cannot be trusted to report every take-back. Once a day, every card charge from the last
 * `REVERSAL_LOOKBACK_DAYS` that still counts as paid is checked against the gateway's own record
 * (`provider.listReversals`), and any reversal the ledger does not have yet is booked through the same path as the
 * webhook (idempotent on the gateway's reversal id). Skip-if-unchanged by construction: no card provider (production
 * is InstaPay-only today, `BILLING_PROVIDER=none`) or no charge in the window = no gateway call. A gateway that
 * cannot answer, or an operation this code does not know, pages a person; it is never read as "nothing happened".
 */
const REVERSAL_LOOKBACK_DAYS = 120;

// pq-allow(unused-export): runBillingCycle (same file) is the runtime caller; exported for the D1 money test
export async function reconcileGatewayReversals(
  now: Date,
  provider?: BillingProvider
): Promise<{ checked: number; booked: number; failed: number }> {
  const out = { checked: 0, booked: 0, failed: 0 };
  let active: BillingProvider | null = provider ?? null;
  if (!active) {
    try {
      active = getBillingProvider();
    } catch {
      return out; // card billing is off (InstaPay only): no gateway to ask
    }
  }
  if (!active.listReversals) return out;
  const since = new Date(now.getTime() - REVERSAL_LOOKBACK_DAYS * 86_400_000);
  const charges = await ledgerRowsAcrossStores(
    {
      provider: active.name,
      type: { in: CARD_MONEY_IN_TYPES },
      status: 'succeeded',
      providerRef: { not: null },
      createdAt: { gte: since },
    },
    'reversal reconcile scan'
  );
  const failures: string[] = [];
  const unknown: string[] = [];
  for (const c of charges) {
    out.checked++;
    try {
      const res = await active.listReversals({ chargeId: c.providerRef!, merchantOrderId: c.id });
      if (res.unknownOperations.length) unknown.push(`${c.id}: ${res.unknownOperations.join('/')}`);
      for (const rev of res.reversals) {
        const effects: BillingEffect[] = [];
        const outcome = await withStore(c.storeId, async tx => {
          const charge = await tx.billingEvent.findUnique({
            where: { id: c.id, storeId: c.storeId },
          });
          if (!charge) return null;
          return applyOutOfBandReversalInTx(
            tx,
            charge,
            {
              provider: active!.name,
              ref: rev.ref,
              amountMinor: rev.amountMinor,
              operation: rev.operation,
              source: 'reconcile',
            },
            now,
            effects
          );
        });
        await runBillingEffects(effects);
        if (outcome) {
          out.booked++;
          alertReversal(outcome);
        }
      }
    } catch (err) {
      out.failed++;
      failures.push(c.id);
      logger.warn(
        { err, eventId: c.id },
        '[billing] reversal reconcile could not read the gateway'
      );
    }
  }
  if (failures.length || unknown.length) {
    void sendAlert({
      level: 'p1',
      title: 'Billing: the daily refund/chargeback check could not read every charge',
      body:
        (failures.length
          ? `${failures.length} charge(s) the gateway did not answer for (retried tomorrow): ${failures.slice(0, 10).join(', ')}. `
          : '') +
        (unknown.length
          ? `Operations this code does not know (could be a chargeback): ${unknown.slice(0, 10).join('; ')}. Check them in the gateway dashboard.`
          : ''),
    }).catch(() => undefined);
  }
  return out;
}

/**
 * The adapter a billing webhook URL names. 404 for a provider this deployment does not serve;
 * 503 `BILLING_NOT_CONFIGURED` when subscription billing is not set up (production with no
 * `BILLING_PROVIDER`, or Kashier without its keys): a configuration gap is the server's state,
 * not the caller's fault and not a crash, so it is never a 500 (Ruling PROVIDERS-20).
 */
function billingWebhookProvider(providerName: string) {
  let provider: ReturnType<typeof getBillingProviderByName>;
  try {
    provider = getBillingProviderByName(providerName);
  } catch (err) {
    logger.warn(
      { providerName, reason: (err as Error).message },
      '[billing-webhook] subscription billing is not configured'
    );
    throw new AppError(503, 'BILLING_NOT_CONFIGURED', 'Subscription billing is not configured');
  }
  if (!provider) throw new AppError(404, 'UNKNOWN_PROVIDER', 'Unknown billing provider');
  if (provider.isConfigured && !provider.isConfigured()) {
    logger.warn({ providerName }, '[billing-webhook] provider credentials are missing');
    throw new AppError(503, 'BILLING_NOT_CONFIGURED', 'Subscription billing is not configured');
  }
  return provider;
}

/**
 * Route entry: resolve adapter, verify signature, confirm, apply. Throws AppError 404 / 503 and
 * BillingSignatureError (401 at the route).
 */
export async function handleBillingWebhook(
  providerName: string,
  rawBody: Buffer | string,
  headers: Record<string, string | string[] | undefined>
): Promise<WebhookResult> {
  const provider = billingWebhookProvider(providerName);
  const event = provider.verifyWebhook(rawBody, headers); // signature / HMAC FIRST: nothing unauthenticated is stored
  // Cutover freeze: the family's writes are refused, but a payment notification must not be lost (Paymob documents no
  // retry for failed deliveries; Kashier's is unverified). Store the authenticated event durably, answer 200, and let the
  // deferred queue apply it once the freeze is lifted (confirm-before-apply runs THEN).
  if (await isFamilyFrozen('billing')) {
    await deferBillingWebhookD1({
      provider: provider.name,
      eventId: event.eventId,
      eventType: event.kind,
      // The raw body is NEVER stored (the signature is verified, it is not needed again). The parsed event may carry a card
      // token, so the whole blob is encrypted at rest; it is decrypted by processDeferredBillingWebhooks and erased
      // (detail = NULL) the moment the event is applied.
      payload: encryption.encrypt(JSON.stringify({ event })),
    });
    return { duplicate: false, outcome: 'deferred', detail: 'family_frozen' };
  }
  cfWaitUntil(drainDeferredSoon()); // a bare `void` dies with the response on a Worker
  return confirmAndApplyWebhook(provider, event);
}

/** A deferred webhook older than this with no marker is an aborted cutover, not a freeze in progress (the freeze TTL is 15 min). */
export const ORPHANED_DEFERRED_AFTER_MS = 30 * 60_000;
const ORPHAN_ALERT_EVERY_MS = 6 * 60 * 60_000;
let lastOrphanAlert = 0;
/** Test seam. */
export const resetOrphanedDeferredAlert = (): void => {
  lastOrphanAlert = 0;
};

/**
 * P1 when deferred billing webhooks older than 30 minutes exist and the `billing` marker does not (called only without the
 * marker). At most once per 6 hours per isolate; a D1 outage is logged, never thrown (the cron must not die on its monitor).
 */
export async function alertOrphanedDeferredWebhooks(now = Date.now()): Promise<boolean> {
  if (!cfBindings()?.PLATFORM_DB) return false;
  try {
    const { count, oldestMs } = await staleDeferredBillingWebhooksD1(
      now - ORPHANED_DEFERRED_AFTER_MS
    );
    if (count === 0 || now - lastOrphanAlert < ORPHAN_ALERT_EVERY_MS) return false;
    lastOrphanAlert = now;
    await sendAlert({
      level: 'p1',
      scope: 'platform',
      source: 'billing.deferred_webhooks_orphaned',
      title: 'Deferred billing webhooks are waiting for a marker that does not exist',
      body:
        `${count} authenticated billing webhook(s) stored during a cutover freeze are older than 30 minutes (oldest ` +
        `${oldestMs ? new Date(oldestMs).toISOString() : 'unknown'}) and platform_cutover.billing is not set, so nothing applies them. ` +
        'Re-run `node scripts/cf/cutover-platform-family.mjs --family billing ... --commit` (runbook: docs/runbooks/platform-family-cutover.md, "Deferred webhooks with no marker").',
    });
    return true;
  } catch (err) {
    logger.error({ err }, '[billing] orphaned deferred webhook check failed');
    return false;
  }
}

let lastDeferredDrain = 0;
/** Opportunistic: the first webhook after the freeze drains the queue (at most every 30 s per isolate). */
function drainDeferredSoon(): Promise<void> {
  if (Date.now() - lastDeferredDrain < 30_000) return Promise.resolve();
  lastDeferredDrain = Date.now();
  return processDeferredBillingWebhooks()
    .then(() => undefined)
    .catch(err => logger.error({ err }, '[billing] deferred webhook drain failed'));
}

/**
 * Apply the webhooks stored during a cutover freeze (cron every 15 min, the daily cycle, and the first webhook after the
 * freeze). Each is confirmed at the gateway like a live delivery, then applied through the same claim, so a delivery
 * that also arrives live is applied once. A row that cannot be applied stays deferred.
 */
export async function processDeferredBillingWebhooks(limit = 50): Promise<number> {
  if (!(await onD1())) {
    // Ruling NZ-PG-6: no marker = nothing is applied. After a `--commit` that aborted and was not re-run, the events stored
    // during its freeze would wait for a marker that never comes: the gateway got its 200, the payment is not booked.
    await alertOrphanedDeferredWebhooks();
    return 0;
  }
  if (await isFamilyFrozen('billing')) return 0;
  let applied = 0;
  for (const row of await listDeferredBillingWebhooksD1(limit)) {
    try {
      const { event } = JSON.parse(encryption.decrypt(row.detail)) as {
        event: BillingWebhookEvent;
      };
      event.occurredAt = new Date(event.occurredAt);
      const provider = billingWebhookProvider(row.provider);
      await confirmAndApplyWebhook(provider, event);
      applied++;
    } catch (err) {
      logger.error(
        { err, provider: row.provider, eventId: row.eventId },
        '[billing] deferred webhook not applied yet'
      );
    }
  }
  return applied;
}

async function confirmAndApplyWebhook(
  provider: ReturnType<typeof billingWebhookProvider>,
  verified: BillingWebhookEvent
): Promise<WebhookResult> {
  let event = verified;
  // PROVIDERS-17 confirm-before-apply: only the gateway's own record of the transaction is
  // applied. Failure throws (500, the gateway redelivers, the dedupe row is never written).
  if (provider.confirmWebhookEvent && event.kind !== 'ignored') {
    let confirmation;
    try {
      confirmation = await provider.confirmWebhookEvent(event);
    } catch (err) {
      await auditLog({
        action: 'BILLING_WEBHOOK_UNCONFIRMED',
        resourceType: 'billing',
        resourceId: event.merchantOrderId ?? undefined,
        details: {
          provider: provider.name,
          eventId: event.eventId,
          claimed: event.kind,
          reason: (err as Error).message.slice(0, 300),
        },
      });
      throw new AppError(
        503,
        'WEBHOOK_UNCONFIRMED',
        'The gateway could not confirm this webhook; it was not applied and will be retried'
      );
    }
    await auditLog({
      action: confirmation.mismatch ? 'BILLING_WEBHOOK_CORRECTED' : 'BILLING_WEBHOOK_CONFIRMED',
      resourceType: 'billing',
      resourceId: event.merchantOrderId ?? undefined,
      details: {
        provider: provider.name,
        eventId: event.eventId,
        claimed: confirmation.claimed,
        confirmed: confirmation.confirmed,
        source: confirmation.source,
      },
    });
    if (confirmation.mismatch) {
      logger.error(
        {
          provider: provider.name,
          claimed: confirmation.claimed,
          confirmed: confirmation.confirmed,
        },
        '[billing-webhook] delivery label disagreed with the gateway record — applying the record'
      );
    }
    event = confirmation.event;
  }
  return applyWebhookEvent(provider.name, event);
}

// ───────────────────────────── refunds ────────────────────────────────────

/**
 * R-REFUND-PERIOD-1 (amended): a FULL refund of the latest paid charge (checkout / renewal / upgrade) that bought the
 * CURRENT period ends that access at once: the subscription moves to free / `canceled` (`downgradeToFree`), with no
 * provider and no saved card, so NO automatic charge ever follows the refund. Putting the store into dunning instead
 * would charge the same card again ~3 days after the money went back. `keepAccess` (goodwill refund) skips it; a
 * partial refund never changes the plan; an older charge (a newer paid charge exists) bought a period already used.
 */
async function endAccessForRefund(
  tx: Tx,
  charge: { id: string; storeId: string; type: string; createdAt: Date; planCode?: string | null },
  keepAccess: boolean,
  now: Date,
  effects: BillingEffect[]
): Promise<void> {
  if (keepAccess || !['checkout', 'renewal', 'upgrade'].includes(charge.type)) return;
  // An add-on / AI-pack payment (`upgrade` + `addon:<sku>`) bought no plan period: refunding it never touches the plan
  // (its entitlement is revoked by settleRefundInTx), and it is never the "newer charge" that owns the period.
  if (isAddonRow({ type: charge.type, planCode: charge.planCode ?? null })) return;
  const { storeId } = charge;
  const sub = await tx.storeSubscription.findUnique({ where: { storeId } });
  if (!sub || !['active', 'past_due', 'trialing'].includes(sub.status)) return;
  if (sub.planCode === FREE_PLAN_CODE || isGrantedPlan(sub.planCode)) return;
  // only the NEWEST paid charge can own the current period: an older one bought a period already used up
  const newerRows = await tx.billingEvent.findMany({
    where: {
      storeId,
      id: { not: charge.id },
      type: { in: ['checkout', 'renewal', 'upgrade'] },
      status: { in: ['succeeded', 'refunded'] },
      createdAt: { gt: charge.createdAt },
    },
    select: { id: true, type: true, planCode: true },
  });
  if (newerRows.some(r => !isAddonRow(r) && !isAddonMarkerRow(r))) return;
  // the free months this payment earned go too (FOUNDING-3)
  await revokeGrantsForEvent(tx, charge.id, 'payment_refunded', now, storeId);
  await downgradeToFree(tx, storeId, 'canceled', effects);
}

async function settleRefundInTx(
  tx: Tx,
  storeId: string,
  refundId: string,
  succeeded: boolean,
  reason: string | undefined,
  /** a full refund that ends access pushes its `downgraded` effect here; the caller runs it after the tx */
  effects: BillingEffect[],
  /**
   * Finish an interrupted settlement: the refund row already reads `succeeded` but the charge it refunds was not flipped yet
   * (D1 has no interactive transaction). Every step below is compare-and-set, so repeating it only completes what is missing.
   */
  resume = false
): Promise<void> {
  const upd = await tx.billingEvent.updateMany({
    where: { id: refundId, storeId, status: 'pending' },
    data: succeeded
      ? { status: 'succeeded' }
      : { status: 'failed', failureReason: reason ?? 'refund_failed' },
  });
  if (!succeeded || (upd.count === 0 && !resume)) return;
  const refund = await tx.billingEvent.findUnique({ where: { id: refundId, storeId } });
  if (upd.count === 0 && refund?.status !== 'succeeded') return;
  if (!refund?.relatedEventId) return;
  const charge = await tx.billingEvent.findUnique({
    where: { id: refund.relatedEventId, storeId },
  });
  if (!charge) return;
  const agg = await tx.billingEvent.aggregate({
    where: { storeId, relatedEventId: charge.id, type: 'refund', status: 'succeeded' },
    _sum: { amountMinor: true },
  });
  if ((agg._sum.amountMinor ?? 0) >= charge.amountMinor) {
    const flipped = await tx.billingEvent.updateMany({
      where: { id: charge.id, storeId, status: 'succeeded' },
      data: { status: 'refunded' },
    });
    // R-REFUND-PERIOD-1: a full refund of the charge that paid the current period takes the period back.
    if (flipped.count > 0) {
      const keep = (refund.raw as { keepAccess?: unknown } | null)?.keepAccess === true;
      await endAccessForRefund(tx, charge, keep, new Date(), effects);
    }
    // FOUNDING-3: the payment behind any free month is gone, so the free months go too (own store inline; a
    // referrer in another tenant is restored by restoreRevokedGrants / the daily sweep).
    if (flipped.count === 1) {
      await revokeGrantsForEvent(tx, charge.id, 'payment_refunded', new Date(), storeId);
      // A refunded add-on stops being an entitlement AT ONCE: drop the cached feature map (NEVER-stale class).
      if (isAddonRow(charge)) {
        // A term queued behind the refunded one starts now instead of waiting for its end (F1).
        const sku = skuOfPlanCode(charge.planCode);
        if (sku) await replaceQueuedTerms(tx, storeId, sku, new Date());
        effects?.push({ kind: 'addon_granted', storeId });
      }
    }
  }
}

/**
 * Refund (part of) a succeeded charge. Super-admin only (route). A FULL refund of the charge that paid the
 * current period also rolls that period back unless `keepAccess` (R-REFUND-PERIOD-1); a partial refund never
 * touches the subscription — plan changes are separate decisions.
 */
export async function refundCharge(args: {
  eventId: string;
  amountMinor?: number;
  /** Goodwill refund: money goes back, the paid period stays (R-REFUND-PERIOD-1). */
  keepAccess?: boolean;
  provider?: BillingProvider;
}): Promise<{ refundEventId: string; status: 'succeeded' | 'failed' | 'pending' }> {
  const provider = args.provider ?? getBillingProvider();
  const chargeStoreId = await getEntityStoreId('billing_event', args.eventId);
  const charge = chargeStoreId
    ? await withStore(chargeStoreId, tx =>
        tx.billingEvent.findUnique({ where: { id: args.eventId, storeId: chargeStoreId } })
      )
    : null;
  if (!charge || charge.type === 'refund')
    throw new AppError(404, 'CHARGE_NOT_FOUND', 'Charge not found');
  if (charge.type === 'manual_payment' || charge.type === 'card_setup') {
    // A manual payment was never taken by the gateway; a card setup took nothing.
    throw new AppError(409, 'NOT_REFUNDABLE', 'Refund manual payments outside the gateway');
  }
  if (charge.provider === 'instapay') {
    // InstaPay is push-only: its providerRef is the payer's transfer id, which the card gateway cannot refund.
    throw new AppError(409, 'NOT_REFUNDABLE', 'Refund InstaPay payments outside the gateway');
  }
  if (charge.status !== 'succeeded' || !charge.providerRef) {
    throw new AppError(409, 'NOT_REFUNDABLE', 'Only a succeeded charge can be refunded');
  }
  // EVERY attempt, whatever its outcome: the key below is numbered by attempts, so a failed / rejected refund
  // must still count or its retry regenerates the same key and is blocked for good (M-062). Only pending
  // and succeeded rows hold money, so only they count toward `remaining`.
  const attempts = await withStore(charge.storeId, tx =>
    tx.billingEvent.findMany({
      where: { storeId: charge.storeId, relatedEventId: charge.id, type: 'refund' },
      select: { amountMinor: true, status: true },
    })
  );
  if (attempts.some(p => p.status === 'pending')) {
    throw new AppError(409, 'REFUND_IN_PROGRESS', 'A refund is already pending for this charge');
  }
  const remaining =
    charge.amountMinor -
    attempts.filter(p => p.status === 'succeeded').reduce((s, p) => s + p.amountMinor, 0);
  const amount = args.amountMinor ?? remaining;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > remaining) {
    throw new AppError(
      400,
      'INVALID_REFUND_AMOUNT',
      `Refund must be between 1 and ${remaining} piastres`
    );
  }
  const key = `refund:${charge.id}:${attempts.length + 1}`;
  const refundId = await claimEvent({
    storeId: charge.storeId,
    subscriptionId: charge.subscriptionId,
    type: 'refund',
    planCode: charge.planCode,
    amountMinor: amount,
    provider: charge.provider,
    idempotencyKey: key,
    relatedEventId: charge.id,
    // stored at claim time, so an async (webhook) confirmation applies the same choice (R-REFUND-PERIOD-1)
    raw: { keepAccess: args.keepAccess === true },
  });
  if (!refundId) throw new AppError(409, 'REFUND_IN_PROGRESS', 'A refund is already in progress');
  const effects: BillingEffect[] = [];
  try {
    const res = await provider.refund({
      chargeId: charge.providerRef,
      amountMinor: amount,
      idempotencyKey: key,
    });
    await withStore(charge.storeId, async tx => {
      // One money fact = one ledger row: the gateway's ref may already be booked (a webhook / the reconcile booked it
      // out-of-band after the in-flight window). Then this row is linked to that booking and never settled again.
      if (
        res.refundId &&
        (await linkToBookedReversal(tx, charge.storeId, refundId, charge.provider, res.refundId))
      ) {
        return;
      }
      await tx.billingEvent.updateMany({
        where: { id: refundId, storeId: charge.storeId, status: 'pending' },
        data: {
          providerRef: res.refundId ?? undefined,
          raw: {
            ...((res.raw ?? {}) as object),
            keepAccess: args.keepAccess === true,
          } as Prisma.InputJsonValue,
        },
      });
      if (res.status !== 'pending') {
        await settleRefundInTx(
          tx,
          charge.storeId,
          refundId,
          res.status === 'succeeded',
          res.failureReason,
          effects
        );
      }
    });
    await runBillingEffects(effects);
    // the referrer's side of a revoked grant lives in another tenant: take it back now, the sweep retries a miss
    await restoreRevokedGrants().catch(() => undefined);
    return { refundEventId: refundId, status: res.status };
  } catch (err) {
    if (err instanceof BillingProviderError && err.notCharged) {
      await markFailedUnlessSettled(refundId, `provider_error: ${err.message}`);
      throw new AppError(502, 'BILLING_PROVIDER_ERROR', 'The provider rejected the refund');
    }
    logger.error({ err, refundId }, '[billing] refund outcome unknown — left pending');
    throw new AppError(502, 'BILLING_PROVIDER_ERROR', 'Refund outcome unknown; check the ledger');
  }
}

/**
 * Reverse an approved InstaPay ADD-ON purchase (money-abuse audit P5): the receipt was a mistake or a fake. Super admin
 * only (route). The money goes back OUTSIDE the gateway (InstaPay is push-only), so this records it and ends the
 * entitlement: a `refund` ledger row (provider `instapay`, key `addon-reverse:<id>`, once) settles through the same
 * transition a gateway refund uses, which flips the payment to `refunded` (the term ends AT ONCE: entitlement reads only
 * succeeded rows), revokes grants and emits `addon_granted` (drops the feature cache and the public store payload).
 * A replay returns the first reversal; nothing is ever reversed twice.
 */
export async function reverseInstapayAddonPayment(args: {
  eventId: string;
  reason: string;
  actorId: string;
}): Promise<{ refundEventId: string; duplicate: boolean }> {
  const storeId = await getEntityStoreId('billing_event', args.eventId);
  const charge = storeId
    ? await withStore(storeId, tx =>
        tx.billingEvent.findUnique({ where: { id: args.eventId, storeId } })
      )
    : null;
  if (!charge || !storeId) throw new AppError(404, 'NOT_FOUND', 'No such charge');
  if (charge.type !== 'upgrade' || !isAddonRow(charge) || charge.provider !== 'instapay')
    throw new AppError(
      409,
      'NOT_AN_INSTAPAY_ADDON',
      'Only an InstaPay add-on payment can be reversed here'
    );
  const key = `addon-reverse:${charge.id}`;
  const existing = await withStore(storeId, tx =>
    tx.billingEvent.findFirst({
      where: { storeId, idempotencyKey: key },
      select: { id: true, status: true },
    })
  );
  if (existing) {
    // D1 has no interactive transaction: the refund row and its settlement are two steps. A run interrupted between them
    // leaves a PENDING row, and answering "duplicate" for it would leave the purchase unrefunded and the add-on on while the
    // admin was told it was reversed. So a still-pending row is settled now, and so is a `succeeded` refund whose charge was
    // not flipped yet (every settlement step is compare-and-set, so a repeat only completes what is missing).
    if (
      existing.status === 'pending' ||
      (existing.status === 'succeeded' && charge.status === 'succeeded')
    ) {
      await settleAddonReversal(storeId, existing.id, args);
      return { refundEventId: existing.id, duplicate: false };
    }
    return { refundEventId: existing.id, duplicate: true };
  }
  if (charge.status !== 'succeeded')
    throw new AppError(409, 'NOT_REVERSIBLE', 'Only a succeeded payment can be reversed');
  const refundId = await claimEvent({
    storeId,
    subscriptionId: charge.subscriptionId,
    type: 'refund',
    planCode: charge.planCode,
    amountMinor: charge.amountMinor,
    provider: 'instapay',
    idempotencyKey: key,
    relatedEventId: charge.id,
  });
  if (!refundId) {
    // lost the claim race: the winner is (or was) settling; finish a pending row instead of reporting a bare duplicate
    const raced = await withStore(storeId, tx =>
      tx.billingEvent.findFirst({
        where: { storeId, idempotencyKey: key },
        select: { id: true, status: true },
      })
    );
    if (
      raced?.status === 'pending' ||
      (raced?.status === 'succeeded' && charge.status === 'succeeded')
    )
      await settleAddonReversal(storeId, raced.id, args);
    return { refundEventId: raced?.id ?? '', duplicate: true };
  }
  await settleAddonReversal(storeId, refundId, args);
  return { refundEventId: refundId, duplicate: false };
}

/** Settle the pending outside-the-gateway refund row of an InstaPay add-on reversal (guarded on pending, safe to repeat). */
async function settleAddonReversal(
  storeId: string,
  refundId: string,
  args: { reason: string; actorId: string }
): Promise<void> {
  const effects: BillingEffect[] = [];
  await withStore(storeId, async tx => {
    await tx.billingEvent.updateMany({
      where: { id: refundId, storeId, status: 'pending' },
      data: {
        raw: {
          outsideGateway: true,
          reason: args.reason.slice(0, 500),
          actorId: args.actorId,
        } as Prisma.InputJsonValue,
      },
    });
    await settleRefundInTx(tx, storeId, refundId, true, undefined, effects, true);
  });
  await runBillingEffects(effects);
  await restoreRevokedGrants().catch(() => undefined);
}

// ───────────────────────────── read models (UI) ───────────────────────────

const PUBLIC_FIELDS = {
  id: true,
  type: true,
  planCode: true,
  billingInterval: true,
  amountMinor: true,
  /** Ebda VAT inside amountMinor + the snapshot (rate, mode, Ebda TRN/legal name) for the invoice. */
  vatMinor: true,
  vat: true,
  currency: true,
  status: true,
  failureReason: true,
  attempt: true,
  createdAt: true,
} as const;

/** Merchant view: their own charges/invoices, newest first (no provider payloads). */
export async function listStoreCharges(storeId: string, limit = 50) {
  const rows = await withStore(storeId, tx =>
    tx.billingEvent.findMany({
      // the append-only cancel / resume rows are bookkeeping, not charges
      where: {
        storeId,
        OR: [{ planCode: null }, { NOT: { planCode: { startsWith: ADDON_MARKER_PREFIX } } }],
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 200),
      select: PUBLIC_FIELDS,
    })
  );
  // Internal failure codes (provider/config errors) are for operators only.
  return rows.map(r => ({
    ...r,
    failureReason: /^(provider_error|checkout_error|payment_method_unreadable)/.test(
      r.failureReason ?? ''
    )
      ? 'payment_not_completed'
      : r.failureReason,
  }));
}

/** Super-admin ledger, filterable, with store names and provider references. */
export async function listLedger(args: {
  storeId?: string;
  status?: string;
  type?: string;
  limit?: number;
  before?: Date;
}) {
  const take = Math.min(Math.max(args.limit ?? 50, 1), 200);
  // Cross-store, super_admin only (route): one window per store, merged by time.
  type LedgerRow = Prisma.BillingEventGetPayload<{
    include: { store: { select: { name: true; slug: true } } };
  }>;
  // D1: ONE indexed query over the whole ledger (no per-store fan-out, no Postgres scope per store).
  const d1Rows = (await onD1())
    ? await prisma.billingEvent.findMany({
        where: {
          ...(args.storeId ? { storeId: args.storeId } : {}),
          ...(args.status ? { status: args.status } : {}),
          ...(args.type ? { type: args.type } : {}),
          ...(args.before ? { createdAt: { lt: args.before } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take,
        include: { store: { select: { name: true, slug: true } } },
      })
    : null;
  const { rows } = d1Rows
    ? { rows: d1Rows as LedgerRow[] }
    : await pageAcrossStores<LedgerRow>({
        storeIds: args.storeId ? [args.storeId] : undefined,
        skip: 0,
        take,
        orderKey: r => r.createdAt,
        fetch: async window => {
          // Each fetch runs inside one store's scope (pageAcrossStores): that store.
          const where = {
            storeId: currentStoreId(),
            ...(args.status ? { status: args.status } : {}),
            ...(args.type ? { type: args.type } : {}),
            ...(args.before ? { createdAt: { lt: args.before } } : {}),
          };
          const [found, total] = await Promise.all([
            prisma.billingEvent.findMany({
              where,
              orderBy: { createdAt: 'desc' },
              take: window,
              include: { store: { select: { name: true, slug: true } } },
            }),
            prisma.billingEvent.count({ where }),
          ]);
          return { rows: found, total };
        },
      });
  const stuckBefore = Date.now() - 3_600_000;
  // FOLD-VAT: net / gross / rate, seller + buyer tax ids and the ETA document state (all empty while VAT is off).
  const tax = d1Rows ? await ledgerTaxFieldsD1(rows.map(r => r.id)) : new Map();
  return rows.map(r => ({
    tax: tax.get(r.id) ?? null,
    id: r.id,
    storeId: r.storeId,
    storeName: r.store.name,
    storeSlug: r.store.slug,
    type: r.type,
    planCode: r.planCode,
    billingInterval: r.billingInterval,
    amountMinor: r.amountMinor,
    vatMinor: r.vatMinor,
    vat: r.vat,
    currency: r.currency,
    provider: r.provider,
    providerRef: r.providerRef,
    idempotencyKey: r.idempotencyKey,
    status: r.status,
    failureReason: r.failureReason,
    attempt: r.attempt,
    relatedEventId: r.relatedEventId,
    raw: r.raw,
    createdAt: r.createdAt,
    /** A pending charge older than an hour: outcome unknown, reconcile manually. */
    stuck:
      r.status === 'pending' &&
      r.type !== 'checkout' &&
      r.type !== 'card_setup' &&
      r.createdAt.getTime() < stuckBefore,
  }));
}

type BillingStateSub = {
  status: string;
  planCode: string;
  pendingPlanCode: string | null;
  billingInterval: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  nextRetryAt: Date | null;
  cancelAtPeriodEnd: boolean;
  providerPaymentMethodRef: string | null;
};

/**
 * When and what the store is charged next (null = nothing scheduled): the trial
 * end bills the chosen plan, an active plan its renewal, past_due its retry.
 * Pure, so the merchant page, onboarding and the super-admin table agree.
 */
export function nextChargeOf(
  sub: BillingStateSub | null,
  plans: Array<{ code: string; priceMonthlyMinor: number | null; priceYearlyMinor: number | null }>,
  vat: PlatformVat,
  /** Price at this interval instead of the stored one (the InstaPay payment for a pending switch). */
  intervalOverride?: BillingInterval
): {
  at: Date;
  planCode: string;
  amountMinor: number | null;
  /** Ebda VAT inside `amountMinor` (null = no VAT line). */
  vat: LedgerVat | null;
} | null {
  if (
    !sub ||
    sub.cancelAtPeriodEnd ||
    isGrantedPlan(sub.planCode) ||
    sub.planCode === FREE_PLAN_CODE
  ) {
    return null;
  }
  const at =
    sub.status === 'trialing'
      ? (sub.trialEndsAt ?? sub.currentPeriodEnd)
      : sub.status === 'active'
        ? sub.currentPeriodEnd
        : sub.status === 'past_due'
          ? sub.nextRetryAt
          : null;
  if (!at) return null;
  const planCode = sub.pendingPlanCode ?? sub.planCode;
  const plan = plans.find(p => p.code === planCode);
  const interval: BillingInterval =
    intervalOverride ?? (isInterval(sub.billingInterval) ? sub.billingInterval : 'monthly');
  const price = plan ? priceFor(plan, interval) : null;
  if (price === null) return { at, planCode, amountMinor: null, vat: null };
  const charge = subscriptionChargeAmount(price, vat);
  return { at, planCode, amountMinor: charge.totalMinor, vat: ledgerVat(charge).vat };
}

type TermBasis = 'paid' | 'assigned' | 'comped' | 'trial';

/**
 * What the current term rests on (B2). `comped`/`trial` come from the status. Otherwise the term is `paid` when a
 * succeeded payment naming a catalogue plan (checkout, renewal, upgrade, manual payment; an add-on purchase or a row
 * with no plan never counts) was made
 * since the current period started (one day of slack), else `assigned`: a super admin set the plan with no payment.
 */
// pq-allow(unused-export): test seam, imported by tests/integration/subscription-billing.test.ts
export async function termBasisOf(
  storeId: string,
  sub: { status: string; planCode: string; currentPeriodStart: Date | null },
  /** The plan catalogue's codes (the caller already read the plans). */
  planCodes: string[]
): Promise<TermBasis | null> {
  if (sub.status === 'comped' || isGrantedPlan(sub.planCode)) return 'comped';
  if (sub.status === 'trialing') return 'trial';
  if (sub.status === 'canceled' || sub.planCode === FREE_PLAN_CODE) return null;
  const since = sub.currentPeriodStart
    ? new Date(sub.currentPeriodStart.getTime() - 86_400_000)
    : new Date(0);
  // A plan payment names a real plan: `planCode IN (the plan catalogue)` excludes add-on purchases (`addon:<sku>`) and
  // rows with no plan in the WHERE, so no cap on add-on rows can push the plan payment out (money review of #896).
  const paid = await withStore(storeId, tx =>
    tx.billingEvent.findFirst({
      where: {
        storeId,
        status: 'succeeded',
        amountMinor: { gt: 0 },
        type: { in: ['checkout', 'renewal', 'upgrade', 'manual_payment'] },
        planCode: { in: planCodes },
        createdAt: { gte: since },
      },
      select: { id: true },
    })
  );
  return paid ? 'paid' : 'assigned';
}

/** Billing-cycle facts the merchant Billing page needs beyond the entitlements. */
export async function getSubscriptionBillingState(storeId: string) {
  const sub = await loadSub(storeId);
  const plans = await prisma.plan.findMany({
    select: { code: true, priceMonthlyMinor: true, priceYearlyMinor: true },
  });
  let trialCardMode: 'card_on_file' | 'pay_at_trial_end' | null = null;
  try {
    trialCardMode = resolveTrialCardMode();
  } catch {
    trialCardMode = null;
  }
  // Ruling BILLING-NONE-COPY-1: with BILLING_PROVIDER=none (InstaPay only) no card is ever charged, so the merchant
  // screens must say "payment due", not "next charge". Resolving the provider throws exactly then (and when unset in prod).
  let cardBilling = true;
  try {
    resolveBillingProviderName();
  } catch {
    cardBilling = false;
  }
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({
      where: { id: storeId },
      select: { status: true, billingSuspendedReason: true, billingSuspendedAt: true },
    })
  );
  const pendingClaims = await withStore(storeId, tx =>
    tx.manualPaymentClaim.count({ where: { storeId, status: 'pending' } })
  );
  const review = await receiptReview(storeId, sub ? periodEndOf(sub) : null);
  const vat = await resolvePlatformVat();
  const next = nextChargeOf(sub, plans, vat);
  // BILLING-INTERVAL-PENDING-1: `next` (the renewal quote) always uses the CURRENT interval; what the merchant must
  // transfer for a pending switch is priced at the picked interval, the same one instapayDetails puts in the claim.
  const pendingInterval = isInterval(sub?.pendingBillingInterval)
    ? sub.pendingBillingInterval
    : null;
  // A merchant who cancelled can still pay to go on, so the transfer details keep the amount (nothing is charged by itself).
  const payQuote =
    pendingInterval || sub?.cancelAtPeriodEnd
      ? nextChargeOf(
          sub && { ...sub, cancelAtPeriodEnd: false },
          plans,
          vat,
          pendingInterval ?? undefined
        )
      : next;
  // PLAN-AI-1: a transfer for a higher plan inside a paid period is the difference for the days left, not the plan's price:
  // state what the receipt will be checked against (`instapayDetails`, the one place that says it).
  const transfer =
    sub?.status === 'active' && sub.pendingPlanCode
      ? await (await import('./account.service.js')).instapayDetails(storeId)
      : null;
  const difference = transfer?.prorated ? transfer : null;
  const now = Date.now();
  const daysLeft = next ? Math.ceil((next.at.getTime() - now) / 86_400_000) : null;
  const termBasis = sub
    ? await termBasisOf(
        storeId,
        sub,
        plans.map(p => p.code)
      )
    : null;
  const handle = instapayHandle();
  // QA-123 (b): a pending downgrade is paid from 7 days before the period ends; until then no amount / payee is shown.
  const notDue = await paymentNotDueYet(
    sub,
    { planCode: next?.planCode ?? sub?.planCode ?? '', amountMinor: next?.amountMinor ?? null },
    new Date(now)
  );
  const support = supportContact();
  return {
    billingInterval: sub?.billingInterval ?? 'monthly',
    pendingBillingInterval: pendingInterval,
    pendingPlanCode: sub?.pendingPlanCode ?? null,
    nextRetryAt: sub?.nextRetryAt ?? null,
    dunningAttempts: sub?.dunningAttempts ?? 0,
    hasPaymentMethod: !!sub?.providerPaymentMethodRef,
    billedByPlatform: !!sub?.provider,
    /** card | instapay | null (not chosen). */
    billingMethod: (sub?.billingMethod ?? null) as 'card' | 'instapay' | null,
    /** InstaPay instructions; `handle` null = InstaPay not offered (not configured). */
    instapay: {
      available: !!handle,
      /** A pending downgrade not due yet: payee, amount and QR are withheld (QA-123). */
      notDue,
      handle: notDue ? null : handle,
      /** The same account's mobile (EBDA_INSTAPAY_MOBILE); null = none configured. */
      mobile: notDue ? null : instapayMobile(),
      reference: sub?.paymentReference ?? null,
      amountMinor: difference
        ? difference.amountMinor
        : notDue
          ? null
          : (payQuote?.amountMinor ?? null),
      /** Ebda VAT inside the amount + Ebda's TRN/legal name; null = no VAT line. */
      vat: difference ? difference.vat : notDue ? null : (payQuote?.vat ?? null),
      /** The amount is the prorated difference of a mid-period upgrade, not the plan's price. */
      prorated: !!difference,
      /** Ebda's InstaPay QR image (EBDA_INSTAPAY_QR_URL); null = no QR shown. */
      qrUrl: handle && !notDue ? instapayQrUrl() : null,
      pendingClaims,
    },
    /**
     * B2: true while the next payment is inside the reminder window (REMINDER_OFFSETS, 7 days) or past due. Outside it
     * the screen says "renews on", never "payment due" or "returns to free" (a year-long term showed both a year early).
     */
    inRenewalWindow: daysLeft !== null && daysLeft <= Math.max(...REMINDER_OFFSETS),
    /** What the CURRENT term rests on: paid, assigned by Ebda Store (no payment), comped, trial; null = none. */
    termBasis,
    /** Banner input: the next due date when it is within 7 days (or already past). */
    dueSoon:
      next && daysLeft !== null && daysLeft <= 7
        ? { dueAt: next.at, daysLeft: Math.max(daysLeft, 0) }
        : null,
    overdue: sub?.status === 'past_due',
    /** InstaPay: the store is suspended at this time if still unpaid; null while a waiting receipt keeps it open. */
    suspendAt: sub ? openUntilOf(sub, periodEndOf(sub), review) : null,
    /** RECEIPT-KEEPS-SHOP-OPEN-1: a plan receipt waits for our review, whether it keeps the store open, and our last answer. */
    receiptReview: {
      waiting: review.waiting,
      keepsOpen: receiptHolds(sub, review),
      /** The plan ended and the store takes no orders: our approval opens it again. */
      opensAgain: sub?.status === 'canceled' && review.waiting,
      /** The merchant cancelled: the plan ends then, or with our answer if a receipt still waits (RECEIPT-THEN-CANCEL-1). */
      cancelAt: cancelDateOf(sub),
      /** They sent the receipt after they cancelled: our approval removes the cancellation. */
      goesOn:
        !!cancelDateOf(sub) && !!review.receipt && !cancellationStays(sub, review.receipt.sentAt),
      receipt: review.receipt,
      rejected: review.rejected,
    },
    /** wa.me link to Ebda support (no WhatsApp API); null when not configured. */
    supportWhatsappUrl: support.whatsappUrl,
    /** Always set (EBDA_SUPPORT_EMAIL, default BRAND.supportEmail): the fallback contact. */
    supportEmail: support.email,
    suspension: store?.billingSuspendedReason
      ? { reason: store.billingSuspendedReason, at: store.billingSuspendedAt }
      : null,
    card: sub?.providerPaymentMethodRef
      ? {
          last4: sub.paymentMethodLast4,
          brand: sub.paymentMethodBrand,
          savedAt: sub.paymentMethodSavedAt,
        }
      : null,
    trialEndsAt: sub?.status === 'trialing' ? sub.trialEndsAt : null,
    nextCharge: next,
    trialCardMode,
    cardBilling,
  };
}

/**
 * Super-admin: every store's subscription with card + next charge (one row per
 * store, newest store first). Cross-store, so it reads each store in its own
 * scope (store_subscriptions is strict RLS).
 */
export async function listSubscriptionsForAdmin(
  args: { status?: string; view?: 'due' | 'overdue' | 'suspended'; limit?: number } = {}
) {
  const take = Math.min(Math.max(args.limit ?? 100, 1), 500);
  const plans = await prisma.plan.findMany({
    select: { code: true, priceMonthlyMinor: true, priceYearlyMinor: true },
  });
  const vat = await resolvePlatformVat();
  const parts = await acrossBilling(
    storeId =>
      prisma.storeSubscription.findMany({
        where: {
          ...(storeId ? { storeId } : {}),
          ...(args.status ? { status: args.status as never } : {}),
        },
        include: {
          store: {
            select: {
              name: true,
              slug: true,
              status: true,
              createdAt: true,
              billingSuspendedReason: true,
              deletedAt: true,
            },
          },
        },
      }),
    { onStoreError: (storeId, err) => logger.error({ err, storeId }, '[billing] sub list failed') }
  );
  const soon = Date.now() + 7 * 86_400_000;
  return parts
    .flatMap(p => p.value)
    .filter(sub => {
      if (args.view === 'suspended') return !!sub.store.billingSuspendedReason;
      if (args.view === 'overdue') return sub.status === 'past_due';
      if (args.view === 'due') {
        const n = nextChargeOf(sub, plans, vat);
        return !!n && n.at.getTime() <= soon;
      }
      return true;
    })
    .sort((a, b) => b.store.createdAt.getTime() - a.store.createdAt.getTime())
    .slice(0, take)
    .map(sub => ({
      storeId: sub.storeId,
      storeName: sub.store.name,
      storeSlug: sub.store.slug,
      storeStatus: sub.store.status,
      storeArchived: sub.store.deletedAt != null,
      planCode: sub.planCode,
      chosenPlanCode: sub.pendingPlanCode,
      billingInterval: sub.billingInterval,
      pendingBillingInterval: sub.pendingBillingInterval,
      status: sub.status,
      trialEndsAt: sub.status === 'trialing' ? sub.trialEndsAt : null,
      card: sub.providerPaymentMethodRef
        ? {
            last4: sub.paymentMethodLast4,
            brand: sub.paymentMethodBrand,
            savedAt: sub.paymentMethodSavedAt,
          }
        : null,
      provider: sub.provider,
      billingMethod: sub.billingMethod,
      paymentReference: sub.paymentReference,
      suspendedReason: sub.store.billingSuspendedReason,
      dunningAttempts: sub.dunningAttempts,
      nextRetryAt: sub.nextRetryAt,
      currentPeriodEnd: sub.currentPeriodEnd,
      nextCharge: nextChargeOf(sub, plans, vat),
      pendingNextCharge: isInterval(sub.pendingBillingInterval)
        ? nextChargeOf(sub, plans, vat, sub.pendingBillingInterval)
        : null,
    }));
}

// ───────────────────── plan tier reconciliation (D1 subscription vs `stores.plan`) ─────────────────────

/**
 * On D1 the subscription and the tier on `stores` are written by two systems with no shared transaction. This compares
 * them (one D1 query: the directory mirror vs the tier of the plan the subscription names) and repairs `stores.plan` to the
 * SUBSCRIPTION's tier, which is the money truth. Raises one P1 naming the stores. Capped per run; D1 only.
 */
export async function reconcilePlanTiers(
  limit = 200
): Promise<{ checked: number; repaired: number }> {
  if (!(await onD1())) return { checked: 0, repaired: 0 };
  const drift = await planTierDriftD1(limit);
  let repaired = 0;
  for (const d of drift) {
    try {
      await withStore(d.storeId, tx =>
        storeUpdate(tx, { where: { id: d.storeId }, data: { plan: d.tier as never } })
      );
      repaired++;
      // A repaired plan is a plan change (Ruling RESOLVE-SWR-2): the feature map, then the public store answers that list it.
      await featureService.invalidateCache(d.storeId);
      await bustStoreCachesById(d.storeId)
        .catch(() => bustStoreCachesById(d.storeId))
        .catch(err =>
          logger.error(
            { err, storeId: d.storeId },
            '[billing] plan tier repaired, but the store caches could not be cleared (2 tries)'
          )
        );
    } catch (err) {
      logger.error({ err, storeId: d.storeId }, '[billing] plan tier repair failed');
    }
  }
  if (drift.length)
    void sendAlert({
      level: 'p1',
      title:
        'Billing: stores.plan disagreed with the subscription (repaired to the subscription tier)',
      body: `${drift.length} store(s), ${repaired} repaired: ${drift
        .slice(0, 10)
        .map(d => `${d.storeId} ${d.current}->${d.tier}`)
        .join(', ')}`,
    }).catch(() => undefined);
  return { checked: drift.length, repaired };
}
