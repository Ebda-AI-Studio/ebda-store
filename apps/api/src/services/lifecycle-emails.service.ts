/**
 * Self-serve lifecycle emails: setup nudges, trial recap, first-order referral ask (growth strategy
 * section 3.4). Each is triggered by REAL store state, never by the calendar alone: the Inngest function
 * wakes at the due time and `processLifecycleEmail` re-reads the state and exits (recording WHY) when the
 * step is already done.
 *
 * Idempotency: a row in `store_lifecycle_emails` (UNIQUE store + kind) is inserted BEFORE anything is
 * sent. Only the caller that wins the insert sends, so an Inngest retry, a duplicate event or a second
 * run never sends the same email twice. The row is the merchant-visible log (page
 * /stores/[id]/lifecycle-emails); an enqueue failure flips it to `failed` with a reason, never leaves it
 * looking sent.
 *
 * Consent: a merchant who clicked the unsubscribe link has an `optout` row; while it exists nothing is
 * sent (each kind is recorded `skipped: opted_out`). Only the store owner is ever mailed, never a shopper.
 *
 * Must run with the store's tenant context available: every read/write goes through `withStore`.
 */
import { isDemoStore } from '../lib/demo-store';
import { prisma, withStore } from '@ebda/database';
import { getAccountState } from '../lib/identity-client';
import { orderNoNews } from '../lib/order-news';
import { storeDb } from '../lib/repo-factory';
import { customersById, runInStoreCtx } from '../lib/jobs/store-db';
import {
  LIFECYCLE_EMAIL_KINDS,
  LIFECYCLE_OPTOUT_KIND,
  isLifecycleKind,
  REFERRAL_UTM,
  cairoDaysUntil,
  referralUrl,
  storeOrigin,
  type LifecycleEmailKind,
  type LifecycleStatus,
  type TrialEndMethod,
} from '@ebda/shared';
import { config } from '../config';
import logger from '../lib/logger';
import { receiptReview } from './billing/receipt-hold';
import { EmailService } from './email.service';
import { getOwnerMailsSwitch } from './owner-mails-switch.service';
import { getEntitlements } from './plan-entitlements';
import { ordersOpenFor } from './plan-limit.service';
import { SetupGuideService } from './setup-guide.service';
import { lifecycleUnsubscribeUrl } from '../lib/lifecycle-unsubscribe-token';

export type LifecycleResult =
  | { status: 'sent' }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; reason: string }
  | { status: 'duplicate' }
  /** Nothing recorded (the trigger does not apply to this store/order); the next trigger may retry. */
  | { status: 'ignored'; reason: string }
  /** The platform switch could not be read: nothing sent, nothing recorded, the job asks again later. */
  | { status: 'later' };

/**
 * A mail more than a day late is not sent: counted from its due time, or from the moment the first order was placed. The job keeps
 * the due days at least two apart, so never two of them on one day.
 */
const LATE_MS = 86_400_000;

/** A shop with this many orders before is past its first one, whoever placed them. */
const EARLIER_ORDERS = 20;

const TRIAL_END_SELECT = {
  trialEndsAt: true,
  cancelAtPeriodEnd: true,
  billingMethod: true,
  provider: true,
  providerPaymentMethodRef: true,
} as const;

/** The end-of-trial case of this subscription, in the order `renewSubscription` decides it. */
export function trialEndOf(
  sub: {
    trialEndsAt: Date | null;
    cancelAtPeriodEnd: boolean;
    billingMethod: string | null;
    provider: string | null;
    providerPaymentMethodRef: string | null;
  } | null
): { method: TrialEndMethod; trialEndsAt: Date } | undefined {
  if (!sub?.trialEndsAt) return undefined;
  if (sub.cancelAtPeriodEnd) return { method: 'cancelled', trialEndsAt: sub.trialEndsAt };
  const hasCard = !!sub.provider && !!sub.providerPaymentMethodRef;
  const method = sub.billingMethod === 'instapay' ? 'instapay' : hasCard ? 'card' : 'none';
  return { method, trialEndsAt: sub.trialEndsAt };
}

const receiptWaits = async (storeId: string, dueAt: Date | null | undefined): Promise<boolean> =>
  (await receiptReview(storeId, dueAt ?? null)).waiting;

/** Facts the skip rules read. Plain data so the rules are unit-testable without a database. */
export interface LifecycleFacts {
  productAdded: boolean;
  paymentDone: boolean;
  shippingDone: boolean;
  hasOrder: boolean;
  trialing: boolean;
}

/** Why a kind must NOT be sent given the facts, or null when it should go out. */
export function skipReason(kind: LifecycleEmailKind, f: LifecycleFacts): string | null {
  switch (kind) {
    case 'add_products':
      return f.productAdded ? 'products_added' : null;
    case 'payment_shipping':
      return f.paymentDone && f.shippingDone ? 'payment_and_shipping_done' : null;
    case 'test_order':
      return f.hasOrder ? 'order_placed' : null;
    case 'share_link':
      return null;
    case 'trial_recap':
      return f.trialing ? null : 'not_trialing';
    case 'first_order':
    case 'first_delivered':
      return f.hasOrder ? null : 'no_order';
  }
}

async function record(
  storeId: string,
  kind: string,
  status: LifecycleStatus,
  reason: string | null
): Promise<boolean> {
  // The kinds are validated HERE, not by a CHECK on the table (migration 0025 removed it, so a new kind never needs a rebuild).
  if (kind !== LIFECYCLE_OPTOUT_KIND && !isLifecycleKind(kind))
    throw new Error(`unknown lifecycle email kind: ${kind}`);
  const { count } = await withStore(storeId, tx =>
    tx.storeLifecycleEmail.createMany({
      data: [{ storeId, kind, status, reason }],
      skipDuplicates: true,
    })
  );
  return count === 1;
}

export async function isOptedOut(storeId: string): Promise<boolean> {
  const row = await withStore(storeId, tx =>
    tx.storeLifecycleEmail.findUnique({
      where: { storeId_kind: { storeId, kind: LIFECYCLE_OPTOUT_KIND } },
      select: { id: true },
    })
  );
  return !!row;
}

/** Record the merchant's unsubscribe. Idempotent. */
export async function optOut(storeId: string): Promise<void> {
  await record(storeId, LIFECYCLE_OPTOUT_KIND, 'sent', 'unsubscribed_by_link');
}

export interface LifecycleEnrollment {
  createdAt: string;
  trialEndsAt: string | null;
}

/** The dates the setup mails are planned with. A store made by a super admin has no trial; null = unknown store. */
export async function getEnrollment(storeId: string): Promise<LifecycleEnrollment | null> {
  return withStore(storeId, async tx => {
    const store = await tx.store.findUnique({
      where: { id: storeId },
      select: { createdAt: true },
    });
    if (!store) return null;
    const sub = await tx.storeSubscription.findUnique({
      where: { storeId },
      select: { trialEndsAt: true },
    });
    return {
      createdAt: store.createdAt.toISOString(),
      trialEndsAt: sub?.trialEndsAt?.toISOString() ?? null,
    };
  });
}

export async function processLifecycleEmail(
  storeId: string,
  kind: LifecycleEmailKind,
  opts: { orderId?: string; now?: Date; dueAt?: Date } = {}
): Promise<LifecycleResult> {
  const ctx = await withStore(storeId, async tx => {
    const store = await tx.store.findUnique({
      where: { id: storeId },
      select: {
        name: true,
        slug: true,
        domain: true,
        status: true,
        settings: true,
        ownerId: true,
        createdAt: true,
      },
    });
    if (!store) return null;
    const sub = await tx.storeSubscription.findUnique({
      where: { storeId },
      select: { status: true, ...TRIAL_END_SELECT },
    });
    return { store, sub };
  });
  if (!ctx) return { status: 'ignored', reason: 'store_missing' };
  const { store, sub } = ctx;
  // Setup and first-order mails are for every shop, also one a super admin made. Only the trial mail needs a trial.
  if (kind === 'trial_recap' && !sub?.trialEndsAt) return { status: 'ignored', reason: 'no_trial' };
  // A showroom has no merchant to nudge (its owner address is the operator's own).
  if (await isDemoStore(storeId)) return { status: 'ignored', reason: 'demo_store' };

  const record_ = (status: LifecycleStatus, reason: string | null) =>
    record(storeId, kind, status, reason);
  const skip = async (reason: string): Promise<LifecycleResult> =>
    (await record_('skipped', reason)) ? { status: 'skipped', reason } : { status: 'duplicate' };

  const now = opts.now ?? new Date();
  if (await isOptedOut(storeId)) return skip('opted_out');
  // A run that starts or wakes late never sends the series of the days before in one go.
  if (opts.dueAt && now.getTime() - opts.dueAt.getTime() > LATE_MS) return skip('moment_passed');
  // The account lives in the identity service; the store record's `owner` relation has no status on a Durable Object store, so
  // every one of these mails was skipped there. An outage throws (the job runs the step again) and is never recorded as a skip.
  const owner = await getAccountState(store.ownerId);
  // The trial runs out for a shop that was never opened too; a suspended one gets nothing.
  const closed = store.status === 'inactive';
  if (
    (store.status !== 'active' && !(closed && kind === 'trial_recap')) ||
    owner?.status !== 'active'
  )
    return skip('store_not_active');
  if (!owner.email || !owner.emailVerified) return skip('no_recipient');

  // Real state, read through the same service the dashboard checklist uses.
  const guide = await runInStoreCtx(storeId, () => SetupGuideService.get(storeId));
  const done = (key: string) => guide.items.find(i => i.key === key)?.done === true;
  const facts: LifecycleFacts = {
    productAdded: done('add_product'),
    paymentDone: done('payment'),
    shippingDone: done('shipping'),
    hasOrder: done('test_order'),
    trialing: sub?.status === 'trialing',
  };

  if (kind === 'first_order') {
    // The owner placing a test order from their own storefront is not "the first order".
    if (!opts.orderId) return { status: 'ignored', reason: 'no_order_id' };
    const db = await storeDb(storeId);
    const order = await db.order.findUnique({
      where: { id: opts.orderId, storeId },
      select: { status: true, shippingAddress: true, customerId: true, createdAt: true },
    });
    if (!order || order.status === 'cancelled')
      return { status: 'ignored', reason: 'order_unusable' };
    // An old cash order that is paid or delivered now, or an order the shop typed in, is not the news "your first order is in".
    const placed = { id: opts.orderId, createdAt: order.createdAt };
    const noNews = await orderNoNews(placed, LATE_MS, now);
    if (noNews) return { status: 'ignored', reason: noNews };
    const before = await db.order.findMany({
      where: { storeId, createdAt: { lt: order.createdAt } },
      select: {
        status: true,
        paymentStatus: true,
        shippingAddress: true,
        customerId: true,
        payments: { select: { provider: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: EARLIER_ORDERS,
    });
    if (before.length === EARLIER_ORDERS) return { status: 'ignored', reason: 'not_first_order' };
    // A cancelled order was still an order, unless it is a payment in advance that never came.
    const earlier = before.filter(
      o =>
        o.status !== 'cancelled' ||
        !['unpaid', 'failed'].includes(o.paymentStatus) ||
        o.payments.some(p => p.provider === 'cod')
    );
    // the buyer is a platform `User`, attached after the read (Ruling CF-JOBS-4)
    const customers = await customersById(
      storeId,
      [order, ...earlier].map(o => o.customerId)
    );
    const ownerEmail = owner.email.toLowerCase();
    const byOwner = (o: { shippingAddress: unknown; customerId: string | null }) => {
      const shipEmail = (o.shippingAddress as { email?: unknown } | null)?.email;
      const buyer =
        customers.get(o.customerId ?? '')?.email ||
        (typeof shipEmail === 'string' ? shipEmail : '');
      return buyer.toLowerCase() === ownerEmail;
    };
    if (byOwner(order)) return { status: 'ignored', reason: 'owner_test_order' };
    // "Your first order" must be true. No row: the job of the second order can run before the job of the first.
    if (earlier.some(o => !byOwner(o))) return { status: 'ignored', reason: 'not_first_order' };
    facts.hasOrder = true;
  }

  if (kind === 'first_delivered') {
    // The ask to recommend Ebda comes once the shop has seen an order reach a customer (register row 3244), never for the
    // owner's own test order, and only for the first delivered order of the shop.
    if (!opts.orderId) return { status: 'ignored', reason: 'no_order_id' };
    const db = await storeDb(storeId);
    const order = await db.order.findUnique({
      where: { id: opts.orderId, storeId },
      select: { status: true, shippingAddress: true, customerId: true },
    });
    if (!order || order.status !== 'delivered')
      return { status: 'ignored', reason: 'order_not_delivered' };
    // "First" must be true: this order is the shop's ONLY delivered order of a real buyer. A shop that delivered before this
    // mail existed has no row for it, so the row alone would send the referral ask on its next delivery (store#1489 review);
    // the owner's own test orders do not count, and neither does a shop with a long delivery history.
    const others = await db.order.findMany({
      where: { storeId, status: 'delivered', id: { not: opts.orderId } },
      select: { shippingAddress: true, customerId: true },
      take: EARLIER_ORDERS + 1,
    });
    const customers = await customersById(
      storeId,
      [order, ...others].map(o => o.customerId)
    );
    const ownerEmail = owner.email.toLowerCase();
    const byOwner = (o: { shippingAddress: unknown; customerId: string | null }) => {
      const shipEmail = (o.shippingAddress as { email?: unknown } | null)?.email;
      const buyer =
        customers.get(o.customerId ?? '')?.email ||
        (typeof shipEmail === 'string' ? shipEmail : '');
      return buyer.toLowerCase() === ownerEmail;
    };
    if (byOwner(order)) return { status: 'ignored', reason: 'owner_test_order' };
    if (others.length > EARLIER_ORDERS || others.some(o => !byOwner(o)))
      return { status: 'ignored', reason: 'not_first_delivered' };
    // The one row per shop and kind (`record` below) keeps it once; an owner's test order, ignored above, leaves no row.
    facts.hasOrder = true;
  }

  const why = skipReason(kind, facts);
  if (why) return skip(why);

  // Every read comes before the row: one that fails after it would leave a mail recorded as sent that never went out.
  let recoveredCarts: number | undefined;
  let trialFigures: { orders: number; delivered: number } | undefined;
  if (kind === 'trial_recap') {
    // While we check a receipt, this mail may neither ask for the payment nor say that nothing is due (a cancelled plan waits for
    // our answer too, RECEIPT-THEN-CANCEL-1). No row, like the payment reminder.
    if (await receiptWaits(storeId, sub?.trialEndsAt))
      return { status: 'ignored', reason: 'receipt_waiting' };
    recoveredCarts = await (
      await storeDb(storeId)
    ).abandonedCart.count({ where: { storeId, recoveredAt: { not: null } } });
    // What the shop did in the trial, from the dashboard's own figures (register row 3248). Read before the row; a read that fails
    // leaves the figures out and the mail says nothing about orders rather than a wrong zero.
    if (!store.status || store.status === 'active') {
      try {
        // loaded here, not at the top: the analytics services are only needed for this one mail
        const { merchantNumbers } = await import('./merchant-summary-numbers.js');
        const n = await runInStoreCtx(storeId, () =>
          merchantNumbers(storeId, { startDate: store.createdAt, endDate: now })
        );
        trialFigures = { orders: n.orders, delivered: n.delivered };
      } catch (err) {
        logger.warn({ err, storeId }, '[lifecycle-email] trial figures unreadable, left out');
      }
    }
  }

  // "Try an order" and "share your link" are wrong for a shop whose plan ended: it stays open but refuses every order.
  if (kind === 'test_order' || kind === 'share_link') {
    const plan = await getEntitlements(storeId);
    if (!plan || !ordersOpenFor(plan, now)) return skip('orders_closed');
  }

  // The platform switch, last. Off is recorded as skipped, so switching it on again never sends what was due in between.
  let seriesOn: boolean;
  try {
    seriesOn = (await getOwnerMailsSwitch()).enabled;
  } catch (err) {
    logger.error({ err, storeId, kind }, '[lifecycle-email] platform switch unreadable, not sent');
    return { status: 'later' };
  }
  if (!seriesOn) return skip('series_off');

  // Win the row first; only the winner sends. A row left by a mail that never reached the queue can be won again (one winner,
  // by the status in the WHERE), or that mail would never go out.
  if (!(await record_('sent', null))) {
    const { count } = await withStore(storeId, tx =>
      tx.storeLifecycleEmail.updateMany({
        where: { storeId, kind, status: 'failed', reason: 'ENQUEUE_FAILED' },
        data: { status: 'sent', reason: null },
      })
    );
    if (count !== 1) return { status: 'duplicate' };
  }

  const lang: 'ar' | 'en' =
    (store.settings as { defaultLanguage?: string } | null)?.defaultLanguage === 'en' ? 'en' : 'ar';
  const admin = `${(config.adminUrl ?? '').replace(/\/$/, '')}/stores/${storeId}`;
  const storefront = store.domain ? `https://${store.domain}` : storeOrigin(store.slug);
  try {
    await EmailService.sendLifecycleEmail(
      {
        kind,
        to: owner.email,
        storeName: store.name,
        links: {
          products: `${admin}/products`,
          payment: `${admin}/payment-settings`,
          storefront,
          billing: `${admin}/billing`,
          dashboard: admin,
        },
        unsubscribeUrl: lifecycleUnsubscribeUrl(storeId),
        recoveredCarts,
        trialFigures,
        closed,
        daysLeft: sub?.trialEndsAt ? cairoDaysUntil(sub.trialEndsAt, now) : undefined,
        trialEnd: kind === 'trial_recap' ? trialEndOf(sub) : undefined,
        referralUrl: kind === 'first_delivered' ? referralUrl('email', store.slug) : undefined,
        orderUrl:
          kind === 'first_order' && opts.orderId ? `${admin}/orders/${opts.orderId}` : undefined,
      },
      lang
    );
  } catch (err) {
    logger.warn({ err, storeId, kind }, '[lifecycle-email] enqueue failed');
    await withStore(storeId, tx =>
      tx.storeLifecycleEmail.updateMany({
        where: { storeId, kind },
        data: { status: 'failed', reason: 'ENQUEUE_FAILED' },
      })
    );
    return { status: 'failed', reason: 'ENQUEUE_FAILED' };
  }
  return { status: 'sent' };
}

type LifecycleTestResult =
  | { status: 'sent'; to: string }
  | { status: 'not_found' }
  | { status: 'not_owner' }
  | { status: 'no_recipient' }
  | { status: 'failed'; reason: string };

/**
 * Owner-only "send this email to myself". Goes ONLY to the store owner's own address (read from the
 * store, never from the request), only when the caller IS the owner (staff and super-admins are refused:
 * the mail would land in the owner's inbox, not theirs), with the real signed unsubscribe link so the
 * RFC 8058 headers can be checked on a received message. It bypasses the skip rules and the opt-out on
 * purpose (the owner asked for it) but writes NO `store_lifecycle_emails` row: the real sequence, its
 * once-per-store idempotency and the merchant log are untouched. A shopper address can never be reached.
 */
export async function sendLifecycleTestEmail(
  storeId: string,
  kind: LifecycleEmailKind,
  actorUserId: string,
  now: Date = new Date()
): Promise<LifecycleTestResult> {
  const ctx = await withStore(storeId, async tx => {
    const store = await tx.store.findUnique({
      where: { id: storeId },
      select: {
        name: true,
        slug: true,
        domain: true,
        settings: true,
        ownerId: true,
        owner: { select: { email: true } },
      },
    });
    if (!store) return null;
    const sub = await tx.storeSubscription.findUnique({
      where: { storeId },
      select: TRIAL_END_SELECT,
    });
    return { store, sub, trialEndsAt: sub?.trialEndsAt ?? null };
  });
  if (!ctx) return { status: 'not_found' };
  const { store, sub, trialEndsAt } = ctx;
  if (store.ownerId !== actorUserId) return { status: 'not_owner' };
  const to = store.owner?.email;
  if (!to) return { status: 'no_recipient' };

  const lang: 'ar' | 'en' =
    (store.settings as { defaultLanguage?: string } | null)?.defaultLanguage === 'en' ? 'en' : 'ar';
  const admin = `${(config.adminUrl ?? '').replace(/\/$/, '')}/stores/${storeId}`;
  try {
    await EmailService.sendLifecycleEmail(
      {
        kind,
        to,
        isTest: true,
        storeName: store.name,
        links: {
          products: `${admin}/products`,
          payment: `${admin}/payment-settings`,
          storefront: store.domain ? `https://${store.domain}` : storeOrigin(store.slug),
          billing: `${admin}/billing`,
          dashboard: admin,
        },
        unsubscribeUrl: lifecycleUnsubscribeUrl(storeId),
        recoveredCarts: kind === 'trial_recap' ? 0 : undefined,
        daysLeft: trialEndsAt
          ? cairoDaysUntil(trialEndsAt, now)
          : kind === 'trial_recap'
            ? 4
            : undefined,
        // the test copy leaves out the sentence about the payment while a receipt waits
        trialEnd:
          kind === 'trial_recap' && !(await receiptWaits(storeId, trialEndsAt))
            ? trialEndOf(sub)
            : undefined,
        referralUrl: kind === 'first_delivered' ? referralUrl('email', store.slug) : undefined,
      },
      lang
    );
  } catch (err) {
    logger.warn({ err, storeId, kind }, '[lifecycle-email] test send enqueue failed');
    return { status: 'failed', reason: 'ENQUEUE_FAILED' };
  }
  return { status: 'sent', to };
}

export interface LifecycleLogEntry {
  kind: LifecycleEmailKind;
  status: LifecycleStatus | 'pending';
  reason: string | null;
  at: string | null;
}

/** The merchant's view: every kind, in send order, with what happened (or `pending`). */
export async function listLifecycleLog(storeId: string): Promise<{
  optedOut: boolean;
  entries: LifecycleLogEntry[];
}> {
  const rows = await withStore(storeId, tx =>
    tx.storeLifecycleEmail.findMany({
      where: { storeId },
      select: { kind: true, status: true, reason: true, createdAt: true },
    })
  );
  const byKind = new Map(rows.map(r => [r.kind, r]));
  return {
    optedOut: byKind.has(LIFECYCLE_OPTOUT_KIND),
    entries: LIFECYCLE_EMAIL_KINDS.map(kind => {
      const r = byKind.get(kind);
      return {
        kind,
        status: (r?.status as LifecycleStatus | undefined) ?? 'pending',
        reason: r?.reason ?? null,
        at: r ? r.createdAt.toISOString() : null,
      };
    }),
  };
}

/**
 * Super-admin count of merchant signups that arrived through a referral surface: the "made with Ebda"
 * store badge and the first-order referral email. Read from the first-touch UTM captured at signup
 * (`users.acquisition`, kept only for visitors who consented), so it is a floor, not an exact figure.
 * Cross-tenant read: the caller wraps it in `asPlatformOperator`.
 */
export async function referralSignupCounts(): Promise<{ badge: number; email: number }> {
  const count = (source: string) =>
    prisma.user.count({
      where: {
        storeId: null,
        acquisition: { path: ['attribution', 'utm_source'], equals: source },
      },
    });
  const [badge, email] = await Promise.all([
    count(REFERRAL_UTM.badge.source),
    count(REFERRAL_UTM.email.source),
  ]);
  return { badge, email };
}
