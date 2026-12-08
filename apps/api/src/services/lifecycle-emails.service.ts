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
import { storeDb } from '../lib/repo-factory';
import { customersById, runInStoreCtx } from '../lib/jobs/store-db';
import {
  LIFECYCLE_EMAIL_KINDS,
  LIFECYCLE_OPTOUT_KIND,
  REFERRAL_UTM,
  referralUrl,
  storeOrigin,
  type LifecycleEmailKind,
  type LifecycleStatus,
  type TrialEndMethod,
} from '@ebda/shared';
import { config } from '../config';
import logger from '../lib/logger';
import { EmailService } from './email.service';
import { SetupGuideService } from './setup-guide.service';
import { lifecycleUnsubscribeUrl } from '../lib/lifecycle-unsubscribe-token';

export type LifecycleResult =
  | { status: 'sent' }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; reason: string }
  | { status: 'duplicate' }
  /** Nothing recorded (the trigger does not apply to this store/order); the next trigger may retry. */
  | { status: 'ignored'; reason: string };

/** A timed mail more than a day late is not sent; the job keeps the due days at least two apart, so never two of them on one day. */
const LATE_MS = 86_400_000;

const TRIAL_END_SELECT = {
  trialEndsAt: true,
  cancelAtPeriodEnd: true,
  billingMethod: true,
  provider: true,
  providerPaymentMethodRef: true,
} as const;

/** The end-of-trial case of this subscription, in the order `renewSubscription` decides it. */
function trialEndOf(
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
      return f.hasOrder ? null : 'no_order';
  }
}

async function record(
  storeId: string,
  kind: string,
  status: LifecycleStatus,
  reason: string | null
): Promise<boolean> {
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
  // The setup mails are for every shop that opens, also one a super admin made. The trial mail needs a trial, and the
  // first-order mail stays with shops that signed up themselves.
  if ((kind === 'trial_recap' || kind === 'first_order') && !sub?.trialEndsAt)
    return { status: 'ignored', reason: 'not_self_serve' };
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
    const earlier = await db.order.findMany({
      where: { storeId, status: { not: 'cancelled' }, createdAt: { lt: order.createdAt } },
      select: { shippingAddress: true, customerId: true },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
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

  const why = skipReason(kind, facts);
  if (why) return skip(why);

  // Win the row first; only the winner sends.
  if (!(await record_('sent', null))) return { status: 'duplicate' };

  const lang: 'ar' | 'en' =
    (store.settings as { defaultLanguage?: string } | null)?.defaultLanguage === 'en' ? 'en' : 'ar';
  const admin = `${(config.adminUrl ?? '').replace(/\/$/, '')}/stores/${storeId}`;
  const storefront = store.domain ? `https://${store.domain}` : storeOrigin(store.slug);
  let recoveredCarts: number | undefined;
  if (kind === 'trial_recap') {
    recoveredCarts = await (
      await storeDb(storeId)
    ).abandonedCart.count({ where: { storeId, recoveredAt: { not: null } } });
  }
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
        },
        unsubscribeUrl: lifecycleUnsubscribeUrl(storeId),
        recoveredCarts,
        closed,
        daysLeft: sub?.trialEndsAt
          ? Math.max(0, Math.ceil((sub.trialEndsAt.getTime() - now.getTime()) / 86_400_000))
          : undefined,
        trialEnd: kind === 'trial_recap' ? trialEndOf(sub) : undefined,
        referralUrl: kind === 'first_order' ? referralUrl('email', store.slug) : undefined,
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
        },
        unsubscribeUrl: lifecycleUnsubscribeUrl(storeId),
        recoveredCarts: kind === 'trial_recap' ? 0 : undefined,
        daysLeft: trialEndsAt
          ? Math.max(0, Math.ceil((trialEndsAt.getTime() - now.getTime()) / 86_400_000))
          : kind === 'trial_recap'
            ? 4
            : undefined,
        trialEnd: kind === 'trial_recap' ? trialEndOf(sub) : undefined,
        referralUrl: kind === 'first_order' ? referralUrl('email', store.slug) : undefined,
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
