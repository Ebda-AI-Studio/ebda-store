import { assertStoreOperational } from '../lib/store-operational';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { prisma, Prisma, hasTenantContext, withMoneyTx, withStore } from '@ebda/database';
import { cfWaitUntil } from '../cf/bindings';
import { customerRow } from '../lib/customer-directory';
import { inngest } from '../lib/inngest/client';
import { AppError } from '../middleware/error-handler';
import { auditLog } from '../middleware/security';
import { storeDb, storeMoney, storeWriter, storeWritesToDo } from '../lib/repo-factory';
import { opKey } from '../lib/money-idempotency';
import logger from '../lib/logger';
import { affiliateCommissionMinor, phoneMatchKey } from '@ebda/shared';
import { loadPriorReversedQty } from './accounting/posting/prior-reversed-qty';
import { sendAlert } from './alerts.service';
import { recordAffiliateEvent, affiliateEventCreate } from './affiliate-event.service';

// ==========================================
// Interfaces
// ==========================================

interface AffiliateConfigDefaults {
  defaultCommissionRate: number;
  cookieDurationDays: number;
  minPayoutAmount: number;
  autoApprove: boolean;
  publicSignupEnabled: boolean;
}

const CONFIG_DEFAULTS: AffiliateConfigDefaults = {
  defaultCommissionRate: 10,
  cookieDurationDays: 30,
  minPayoutAmount: 50000, // 500 EGP in piastres
  autoApprove: false,
  publicSignupEnabled: true,
};

/**
 * Run a commission money write atomically.
 *
 * Both production callers (the Inngest order-status-changed and order-refunded
 * fanouts) wrap the service in `runInTenantContext`, and `$transaction` is not
 * proxied onto that ambient transaction (see `hasTenantContext`): the old
 * `prisma.$transaction([...])` therefore ran the balance writes on a second,
 * GUC-less connection that committed independently of the tenant tx. Inside a
 * tenant context the ambient transaction already makes the writes atomic, so
 * use it; outside one, open a transaction of our own.
 */
function inAffiliateMoneyTx<T>(fn: (db: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return hasTenantContext()
    ? fn(prisma as unknown as Prisma.TransactionClient)
    : withMoneyTx(prisma, fn);
}

/** The longest a checkout waits for its affiliate link; after that the retry job takes over. */
const LINK_WAIT_MS = 3000;

export const AFFILIATE_LINK_RETRY_EVENT = 'affiliate/order-link.retry';
export interface AffiliateLinkRetry {
  storeId: string;
  orderId: string;
  referralCode: string;
  sessionKey: string;
}

/** How a click remembers its visitor: a digest, because the session id itself opens the visitor's cart. */
function affiliateSessionKey(storeId: string, sessionId: string): string {
  return createHash('sha256').update(`affiliate-click:${storeId}:${sessionId}`).digest('hex');
}

/**
 * Affiliates earn nothing on their own orders (AHMAD-LIST-D1-D10, D9): the buyer's account, or a contact on the order, has the
 * affiliate's email or phone. Contacts are compared in one spelling and never logged.
 */
async function isOwnOrder(
  storeId: string,
  affiliate: { email: string; phone: string | null },
  order: { customerId: string | null; shippingAddress: unknown; billingAddress: unknown }
): Promise<boolean> {
  type Contact = { email?: unknown; phone?: unknown } | null | undefined;
  const mail = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  const phone = (v: unknown) => (typeof v === 'string' ? phoneMatchKey(v) : '');
  const ownMail = mail(affiliate.email);
  const ownPhone = phone(affiliate.phone);
  const isOwn = (c: Contact) =>
    (ownMail !== '' && mail(c?.email) === ownMail) ||
    (ownPhone !== '' && phone(c?.phone) === ownPhone);
  if (isOwn(order.shippingAddress as Contact) || isOwn(order.billingAddress as Contact))
    return true;
  if (!order.customerId) return false;
  const id = order.customerId;
  const onDo = await customerRow(storeId, id);
  return isOwn(
    onDo === undefined
      ? await withStore(storeId, tx =>
          tx.user.findFirst({ where: { id }, select: { email: true, phone: true } })
        )
      : onDo
  );
}

interface ApplyAffiliateData {
  name: string;
  email: string;
  phone?: string;
  instagram?: string;
  tiktok?: string;
}

interface CreateAffiliateData {
  name: string;
  email: string;
  phone?: string;
  instagram?: string;
  tiktok?: string;
  commissionRate?: number;
  notes?: string;
}

interface UpdateAffiliateData {
  commissionRate?: number;
  notes?: string;
}

interface ListAffiliatesOptions {
  page?: number;
  limit?: number;
  status?: string;
}

interface ListReferralsOptions {
  page?: number;
  limit?: number;
}

interface CreatePayoutData {
  amount: number;
  method?: string;
  notes?: string;
}

// ==========================================
// Helpers
// ==========================================

function affiliatePrefix(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 10);
}

function randomChars(length: number): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(length);
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(bytes[i] % chars.length);
  }
  return result;
}

// ==========================================
// Service
// ==========================================

class AffiliateService {
  // ---- Config ----

  async getConfig(storeId: string) {
    const config = await (
      await storeDb(storeId)
    ).affiliateConfig.findUnique({
      where: { storeId },
    });

    if (!config) {
      return { storeId, ...CONFIG_DEFAULTS };
    }

    return config;
  }

  async upsertConfig(storeId: string, data: Partial<AffiliateConfigDefaults>) {
    const config = await (
      await storeWriter(storeId)
    ).affiliateConfig.upsert({
      where: { storeId },
      create: {
        storeId,
        defaultCommissionRate: data.defaultCommissionRate ?? CONFIG_DEFAULTS.defaultCommissionRate,
        cookieDurationDays: data.cookieDurationDays ?? CONFIG_DEFAULTS.cookieDurationDays,
        minPayoutAmount: data.minPayoutAmount ?? CONFIG_DEFAULTS.minPayoutAmount,
        autoApprove: data.autoApprove ?? CONFIG_DEFAULTS.autoApprove,
        publicSignupEnabled: data.publicSignupEnabled ?? CONFIG_DEFAULTS.publicSignupEnabled,
      },
      update: {
        ...(data.defaultCommissionRate !== undefined && {
          defaultCommissionRate: data.defaultCommissionRate,
        }),
        ...(data.cookieDurationDays !== undefined && {
          cookieDurationDays: data.cookieDurationDays,
        }),
        ...(data.minPayoutAmount !== undefined && { minPayoutAmount: data.minPayoutAmount }),
        ...(data.autoApprove !== undefined && { autoApprove: data.autoApprove }),
        ...(data.publicSignupEnabled !== undefined && {
          publicSignupEnabled: data.publicSignupEnabled,
        }),
      },
    });

    return config;
  }

  // ---- Referral Code Generation ----

  private async generateUniqueReferralCode(storeId: string, name: string): Promise<string> {
    const base = affiliatePrefix(name);

    for (let attempt = 0; attempt < 10; attempt++) {
      const code = `${base}${randomChars(4)}`;
      const existing = await (
        await storeDb(storeId)
      ).affiliate.findUnique({
        where: { storeId_referralCode: { storeId, referralCode: code } },
      });
      if (!existing) return code;
    }

    // Fallback: fully random
    return randomChars(12);
  }

  // ---- Public Signup ----

  async apply(storeId: string, data: ApplyAffiliateData) {
    const config = await this.getConfig(storeId);

    // Check if public signup is enabled
    if (!config.publicSignupEnabled) {
      throw new AppError(403, 'SIGNUP_DISABLED', 'Public affiliate signup is currently disabled');
    }

    // Check duplicate email
    const existing = await (
      await storeDb(storeId)
    ).affiliate.findUnique({
      where: { storeId_email: { storeId, email: data.email } },
    });
    if (existing) {
      throw new AppError(409, 'DUPLICATE_EMAIL', 'An affiliate with this email already exists');
    }

    const referralCode = await this.generateUniqueReferralCode(storeId, data.name);
    const status = config.autoApprove ? 'approved' : 'pending';
    const approvedAt = config.autoApprove ? new Date() : null;

    const affiliate = await (
      await storeWriter(storeId)
    ).affiliate.create({
      data: {
        storeId,
        name: data.name,
        email: data.email,
        phone: data.phone,
        instagram: data.instagram,
        tiktok: data.tiktok,
        referralCode,
        status,
        approvedAt,
      },
    });

    logger.info(
      { storeId, affiliateId: affiliate.id, status },
      '[AffiliateService] New affiliate applied'
    );

    await recordAffiliateEvent({
      affiliateId: affiliate.id,
      storeId,
      eventType: 'created',
      toStatus: status,
      details: { source: 'public_signup', autoApprove: config.autoApprove },
    });

    return affiliate;
  }

  // ---- Admin Invite ----

  async create(storeId: string, data: CreateAffiliateData) {
    // Check duplicate email
    const existing = await (
      await storeDb(storeId)
    ).affiliate.findUnique({
      where: { storeId_email: { storeId, email: data.email } },
    });
    if (existing) {
      throw new AppError(409, 'DUPLICATE_EMAIL', 'An affiliate with this email already exists');
    }

    const referralCode = await this.generateUniqueReferralCode(storeId, data.name);

    const affiliate = await (
      await storeWriter(storeId)
    ).affiliate.create({
      data: {
        storeId,
        name: data.name,
        email: data.email,
        phone: data.phone,
        instagram: data.instagram,
        tiktok: data.tiktok,
        referralCode,
        status: 'approved',
        approvedAt: new Date(),
        commissionRate: data.commissionRate,
        notes: data.notes,
      },
    });

    logger.info(
      { storeId, affiliateId: affiliate.id },
      '[AffiliateService] Admin created affiliate'
    );

    await recordAffiliateEvent({
      affiliateId: affiliate.id,
      storeId,
      eventType: 'created',
      toStatus: 'approved',
      details: { source: 'admin_invite' },
    });

    return affiliate;
  }

  // ---- List ----

  async list(storeId: string, options: ListAffiliatesOptions = {}) {
    const { status } = options;
    const page = Math.max(1, options.page || 1);
    const limit = Math.min(100, Math.max(1, options.limit || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.AffiliateWhereInput = { storeId };
    if (status) where.status = status;

    const db = await storeDb(storeId);
    const [affiliates, total] = await Promise.all([
      db.affiliate.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          _count: { select: { referrals: true, payouts: true } },
        },
      }),
      db.affiliate.count({ where }),
    ]);

    return {
      affiliates,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // ---- Get by ID ----

  async getById(storeId: string, id: string) {
    // the store's own backend (NEON-ZERO); the `prisma` proxy for a Postgres store
    const affiliate = await (
      await storeDb(storeId)
    ).affiliate.findFirst({
      where: { id, storeId },
      include: {
        _count: { select: { referrals: true, payouts: true } },
      },
    });

    if (!affiliate) {
      throw new AppError(404, 'NOT_FOUND', 'Affiliate not found');
    }

    return affiliate;
  }

  // ---- Update ----

  async update(storeId: string, id: string, data: UpdateAffiliateData) {
    await this.getById(storeId, id);

    const affiliate = await (
      await storeWriter(storeId)
    ).affiliate.update({
      where: { id, storeId },
      data: {
        ...(data.commissionRate !== undefined && { commissionRate: data.commissionRate }),
        ...(data.notes !== undefined && { notes: data.notes }),
      },
    });

    return affiliate;
  }

  // ---- Status Transitions ----

  async approve(storeId: string, id: string, userId: string) {
    const affiliate = await this.getById(storeId, id);

    if (affiliate.status !== 'pending') {
      throw new AppError(400, 'INVALID_STATUS', 'Only pending affiliates can be approved');
    }

    const updated = await (
      await storeWriter(storeId)
    ).affiliate.update({
      where: { id, storeId },
      data: { status: 'approved', approvedAt: new Date(), approvedBy: userId },
    });

    await recordAffiliateEvent({
      affiliateId: id,
      storeId,
      eventType: 'approve',
      fromStatus: affiliate.status,
      toStatus: 'approved',
      triggeredByUserId: userId,
    });

    return updated;
  }

  async reject(storeId: string, id: string, userId: string) {
    const affiliate = await this.getById(storeId, id);

    if (affiliate.status !== 'pending') {
      throw new AppError(400, 'INVALID_STATUS', 'Only pending affiliates can be rejected');
    }

    const updated = await (
      await storeWriter(storeId)
    ).affiliate.update({
      where: { id, storeId },
      data: { status: 'rejected', approvedBy: userId },
    });

    await recordAffiliateEvent({
      affiliateId: id,
      storeId,
      eventType: 'reject',
      fromStatus: affiliate.status,
      toStatus: 'rejected',
      triggeredByUserId: userId,
    });

    return updated;
  }

  async suspend(storeId: string, id: string, userId: string) {
    const affiliate = await this.getById(storeId, id);

    const updated = await (
      await storeWriter(storeId)
    ).affiliate.update({
      where: { id, storeId },
      data: { status: 'suspended', approvedBy: userId },
    });

    await recordAffiliateEvent({
      affiliateId: id,
      storeId,
      eventType: 'suspend',
      fromStatus: affiliate.status,
      toStatus: 'suspended',
      triggeredByUserId: userId,
    });

    return updated;
  }

  // ---- Delete ----

  async delete(storeId: string, id: string) {
    await this.getById(storeId, id);

    const w = await storeWriter(storeId);
    if (await storeWritesToDo(storeId)) {
      // A store on its Durable Object: the money check IS the delete (one conditional statement, `affiliateDeleteIfClean`):
      // an affiliate that ever earned, holds a balance or was paid is never deleted, so a commission landing between the
      // read above and this call cannot be cascaded away. Its clicks and events go with it (DO FK cascade).
      const deleted = Number(await w.$proc('affiliateDeleteIfClean', { id, storeId }));
      if (deleted === 0)
        throw new AppError(
          409,
          'AFFILIATE_HAS_PAYOUTS',
          'This affiliate has payouts or an earned balance and cannot be deleted; suspend it instead'
        );
      return;
    }
    await w.affiliate.delete({ where: { id, storeId } });
  }

  // ---- Click Tracking ----

  async registerClick(storeId: string, referralCode: string, sessionId: string) {
    const affiliate = await (
      await storeDb(storeId)
    ).affiliate.findUnique({
      where: { storeId_referralCode: { storeId, referralCode } },
    });

    if (!affiliate || affiliate.status !== 'approved') {
      throw new AppError(404, 'NOT_FOUND', 'Referral code not found or affiliate not active');
    }

    const config = await this.getConfig(storeId);
    const cookieDurationDays =
      'cookieDurationDays' in config
        ? config.cookieDurationDays
        : CONFIG_DEFAULTS.cookieDurationDays;

    const cookieExpiresAt = new Date();
    cookieExpiresAt.setDate(cookieExpiresAt.getDate() + cookieDurationDays);

    const referral = await (
      await storeWriter(storeId)
    ).affiliateReferral.create({
      data: {
        storeId,
        affiliateId: affiliate.id,
        referralCode,
        sessionId: affiliateSessionKey(storeId, sessionId),
        // `status` defaults to 'clicked' (the DO write path refuses a lifecycle column; Ruling NZ-FEAT-1)
        cookieExpiresAt,
      },
    });

    logger.info(
      { storeId, referralId: referral.id, affiliateId: affiliate.id },
      '[AffiliateService] Click registered'
    );

    return { referral, cookieExpiresAt };
  }

  // ---- Link Order to Referral ----

  /**
   * Link a placed order to the click of the shopper who placed it. Safe to repeat: an order is linked once, ever. Judged at the
   * moment the order was placed, so a later retry gives the same answer.
   * @param sessionKey `affiliateSessionKey` of the checkout: only a click of the SAME visitor counts, never another shopper's.
   */
  async linkOrderToReferral(
    storeId: string,
    orderId: string,
    referralCode: string,
    sessionKey: string
  ) {
    // The code must belong to THIS store's affiliate and that affiliate must still be approved: the click was checked, but a
    // suspension since then (or a code the client made up) must not link. Silent: a bad ref never fails a checkout.
    const affiliate = await (
      await storeDb(storeId)
    ).affiliate.findUnique({
      where: { storeId_referralCode: { storeId, referralCode } },
    });
    if (!affiliate || affiliate.status !== 'approved') {
      logger.info(
        { storeId, orderId, referralCode },
        '[AffiliateService] Referral code unknown or affiliate not active: order not linked'
      );
      return null;
    }
    const rdb = await storeDb(storeId);
    const already = await rdb.affiliateReferral.findFirst({ where: { storeId, orderId } });
    if (already) return already;
    const order = await rdb.order.findUnique({ where: { id: orderId, storeId } });
    // The order was placed, so "not found" is a failure, not an answer: the checkout hands it over (record + alert), the retry
    // job tries again, and the job layer alerts when its retries are spent.
    if (!order) throw new Error('affiliate link: the placed order was not found');
    if (await isOwnOrder(storeId, affiliate, order)) {
      logger.info(
        { storeId, orderId, affiliateId: affiliate.id },
        '[AffiliateService] The buyer is the affiliate: order not linked'
      );
      return null;
    }
    // The newest click of THIS visitor on this code that was live when the order was placed
    const referral = await rdb.affiliateReferral.findFirst({
      where: {
        storeId,
        affiliateId: affiliate.id,
        referralCode,
        sessionId: sessionKey,
        status: 'clicked',
        orderId: null,
        createdAt: { lte: order.createdAt },
        cookieExpiresAt: { gte: order.createdAt },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!referral) {
      logger.info(
        { storeId, orderId, referralCode },
        '[AffiliateService] No active referral found for code'
      );
      return null;
    }

    // Conditional on BOTH backends: only a still-clicked, still-unlinked referral is linked, so a concurrent link (or a referral
    // the money ops already moved on) is never re-pointed to another order. The DO twin is the `affiliateReferralLink` procedure.
    const convertedAt = new Date();
    const linked = (await storeWritesToDo(storeId))
      ? Number(
          await (
            await storeWriter(storeId)
          ).$proc('affiliateReferralLink', {
            id: referral.id,
            storeId,
            orderId,
            convertedAt: convertedAt.getTime(),
          })
        )
      : (
          await prisma.affiliateReferral.updateMany({
            where: {
              id: referral.id,
              storeId,
              status: 'clicked',
              orderId: null,
              // one referral per order, as on the Durable Object (a code has one affiliate, so its clicks are the candidates)
              affiliate: { referrals: { none: { storeId, orderId } } },
            },
            data: { orderId, status: 'converted', convertedAt },
          })
        ).count;
    if (linked === 0) {
      logger.info(
        { storeId, orderId, referralId: referral.id },
        '[AffiliateService] Referral was linked by another order first'
      );
      return null;
    }
    const updated = { ...referral, orderId, status: 'converted', convertedAt };

    logger.info(
      { storeId, orderId, referralId: referral.id },
      '[AffiliateService] Order linked to referral'
    );

    return updated;
  }

  /**
   * The checkout's call, after the order is placed: never throws and never holds the shopper longer than LINK_WAIT_MS. A link
   * that failed or took too long is recorded, our team is told, and the `affiliate-link-retry` job links it, once.
   */
  async linkPlacedOrder(
    storeId: string,
    orderId: string,
    referralCode: string,
    sessionId: string
  ): Promise<void> {
    const sessionKey = affiliateSessionKey(storeId, sessionId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.linkOrderToReferral(storeId, orderId, referralCode, sessionKey),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('affiliate link timed out')), LINK_WAIT_MS);
        }),
      ]);
    } catch (err) {
      logger.error({ err, storeId, orderId }, '[AffiliateService] Order link failed: handed over');
      cfWaitUntil(this.handOverLink({ storeId, orderId, referralCode, sessionKey }));
    } finally {
      clearTimeout(timer);
    }
  }

  private async handOverLink(data: AffiliateLinkRetry): Promise<void> {
    const queued = await inngest.send({ name: AFFILIATE_LINK_RETRY_EVENT, data: { ...data } }).then(
      () => true,
      err => {
        logger.error({ err, orderId: data.orderId }, '[AffiliateService] Link retry not queued');
        return false;
      }
    );
    await Promise.allSettled([
      auditLog({
        action: 'affiliate.order_link_failed',
        resourceType: 'order',
        resourceId: data.orderId,
        storeId: data.storeId,
        details: { referralCode: data.referralCode, queued },
      }),
      sendAlert({
        level: 'p1',
        source: 'affiliate.order_link',
        title: queued
          ? 'An order was not linked to its affiliate: a retry is queued'
          : 'An order was not linked to its affiliate and no retry is queued',
        context: { storeId: data.storeId, orderId: data.orderId },
      }),
    ]);
  }

  /** The body of `affiliate-link-retry`. Throws while the link fails, so the jobs queue tries again. */
  async retryLink(data: AffiliateLinkRetry): Promise<{ linked: boolean }> {
    const { storeId, orderId } = data;
    const referral = await this.linkOrderToReferral(
      storeId,
      orderId,
      data.referralCode,
      data.sessionKey
    );
    if (!referral) return { linked: false };
    // Delivered before the link was there: the delivery found nothing to pay, so it is paid now (claimed once, as always).
    // An order that came back completely in the meantime earns nothing; one that came back in part earns, as always.
    const order = await (
      await storeDb(storeId)
    ).order.findUnique({ where: { id: orderId, storeId }, select: { status: true } });
    if (order?.status === 'delivered' && !(await this.orderCameBack(storeId, orderId)))
      await this.processCommission(storeId, orderId);
    return { linked: true };
  }

  /**
   * Did the whole order come back: its money was given back in full, or its completed returns together cover every line? A
   * return paid in cash leaves the order `delivered` and `paid`, so the returns themselves must be counted.
   */
  async orderCameBack(storeId: string, orderId: string): Promise<boolean> {
    const db = await storeDb(storeId);
    const order = await db.order.findUnique({
      where: { id: orderId, storeId },
      select: { paymentStatus: true },
    });
    if (order?.paymentStatus === 'refunded') return true;
    const [lines, { prevQty }] = await Promise.all([
      db.orderItem.findMany({ where: { orderId }, select: { id: true, quantity: true } }),
      loadPriorReversedQty(db as never, { storeId, orderId }),
    ]);
    return lines.length > 0 && lines.every(l => (prevQty.get(l.id) ?? 0) >= l.quantity);
  }

  // ---- Process Commission ----

  async processCommission(storeId: string, orderId: string) {
    // A store on its Durable Object (Ruling CF-JOBS-4): reads follow the backend, the claim + balances + event are ONE section.
    const money = await storeMoney(storeId);
    const rdb = await storeDb(storeId);
    const referral = await rdb.affiliateReferral.findFirst({
      where: { storeId, orderId, status: 'converted', commissionAmount: null },
      include: { affiliate: true },
    });

    if (!referral) {
      logger.info(
        { storeId, orderId },
        '[AffiliateService] No unconverted referral found for commission'
      );
      return null;
    }

    const order = await rdb.order.findUnique({ where: { id: orderId, storeId } });
    if (!order) {
      logger.warn(
        { storeId, orderId },
        '[AffiliateService] Order not found for commission processing'
      );
      return null;
    }

    // Also here, not only at the link: an order linked before this rule existed, or whose contact was corrected since.
    if (await isOwnOrder(storeId, referral.affiliate, order)) {
      logger.info(
        { storeId, orderId, affiliateId: referral.affiliateId },
        '[AffiliateService] The buyer is the affiliate: no commission'
      );
      return null;
    }

    // Determine commission rate: affiliate-specific or config default
    const config = await this.getConfig(storeId);
    const defaultRate =
      'defaultCommissionRate' in config
        ? Number(config.defaultCommissionRate)
        : CONFIG_DEFAULTS.defaultCommissionRate;
    const rate = referral.affiliate.commissionRate
      ? Number(referral.affiliate.commissionRate)
      : defaultRate;

    // Ruling AFFILIATE-BASE-1: the base is the goods after discounts (subtotal - discount), never the order total (shipping,
    // COD fee and tax on top are not goods). The SAME shared helper the StoreDO's affiliateCommission op calls; on the DO
    // path the DO computes it from its own order row and its answer replaces this value.
    let commissionAmount = affiliateCommissionMinor(order, rate);

    // Claim-then-credit (#618). The findFirst above is only a fast path: two
    // duplicate `order/status-changed` deliveries can both pass it. The
    // conditional updateMany is the real guard — Postgres serialises the two
    // UPDATEs on the referral's row lock and re-checks the WHERE against the
    // winner's committed row, so the loser matches 0 rows and never reaches
    // the balance increment. Both writes share one transaction, so a failed
    // credit also un-claims the referral.
    const claimed = money
      ? await (async () => {
          const r = await money.affiliateCommission({ referralId: referral.id, rate });
          if (r.claimed) commissionAmount = r.commissionAmount;
          return r.claimed;
        })()
      : await inAffiliateMoneyTx(async db => {
          const claim = await db.affiliateReferral.updateMany({
            where: { id: referral.id, storeId, status: 'converted', commissionAmount: null },
            data: { commissionAmount, status: 'commission_paid' },
          });
          if (claim.count !== 1) return false;
          await db.affiliate.update({
            where: { id: referral.affiliateId, storeId },
            data: {
              totalEarned: { increment: commissionAmount },
              pendingBalance: { increment: commissionAmount },
            },
          });
          // The audit row rides the same transaction as the credit (#1590), and
          // only the claim winner writes it — a skipped duplicate moved no money.
          await affiliateEventCreate(
            {
              affiliateId: referral.affiliateId,
              storeId,
              eventType: 'commission_recorded',
              details: { orderId, commissionAmount, rate, referralId: referral.id },
            },
            db
          );
          return true;
        });

    if (!claimed) {
      logger.info(
        { storeId, orderId, referralId: referral.id },
        '[AffiliateService] Commission already processed by a concurrent run — skipped'
      );
      return null;
    }

    logger.info(
      { storeId, orderId, affiliateId: referral.affiliateId, commissionAmount, rate },
      '[AffiliateService] Commission processed'
    );

    return { commissionAmount, rate };
  }

  /**
   * Reverse a commission previously paid out for an order. Called when
   * the order is refunded or fully cancelled — the customer gets their
   * money back, so the affiliate doesn't get to keep the commission.
   *
   * Idempotent: if no commission_paid referral exists for this order
   * (e.g. the order was refunded before delivery, or this is a partial
   * refund where commission stays earned), returns null silently. The
   * referral row gets status='refunded' so finance can audit it; the
   * affiliate's totalEarned + pendingBalance get the commission
   * decremented (mirrors the increment in processCommission).
   */
  async reverseCommission(storeId: string, orderId: string) {
    const money = await storeMoney(storeId);
    if (money) {
      // one section on the Durable Object: referral -> refunded, balances back, event row
      const r = await money.affiliateReverse({ orderId });
      return r.amount === null ? null : { amount: r.amount };
    }
    const referral = await (
      await storeDb(storeId)
    ).affiliateReferral.findFirst({
      where: { storeId, orderId, status: 'commission_paid' },
    });

    if (!referral || !referral.commissionAmount) {
      return null;
    }

    const amount = referral.commissionAmount ?? 0;

    // Same claim-then-debit guard as processCommission (#618): a duplicate
    // refund delivery that also passed the findFirst matches 0 rows here and
    // cannot decrement the affiliate twice.
    const claimed = await inAffiliateMoneyTx(async db => {
      const claim = await db.affiliateReferral.updateMany({
        where: { id: referral.id, storeId, status: 'commission_paid' },
        data: { status: 'refunded' },
      });
      if (claim.count !== 1) return false;
      await db.affiliate.update({
        where: { id: referral.affiliateId, storeId },
        data: {
          totalEarned: { decrement: amount },
          pendingBalance: { decrement: amount },
        },
      });
      // Audit row in the same transaction as the debit (#1590).
      await affiliateEventCreate(
        {
          affiliateId: referral.affiliateId,
          storeId,
          eventType: 'commission_reversed',
          details: { orderId, amount, referralId: referral.id },
        },
        db
      );
      return true;
    });

    if (!claimed) {
      logger.info(
        { storeId, orderId, referralId: referral.id },
        '[AffiliateService] Commission already reversed by a concurrent run — skipped'
      );
      return null;
    }

    logger.info(
      { storeId, orderId, affiliateId: referral.affiliateId, amount },
      '[AffiliateService] Commission reversed (order refunded)'
    );

    return { amount };
  }

  // ---- Referrals ----

  async getReferrals(storeId: string, affiliateId: string, options: ListReferralsOptions = {}) {
    await this.getById(storeId, affiliateId);

    const page = Math.max(1, options.page || 1);
    const limit = Math.min(100, Math.max(1, options.limit || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.AffiliateReferralWhereInput = { storeId, affiliateId };

    const db = await storeDb(storeId);
    const [referrals, total] = await Promise.all([
      db.affiliateReferral.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      db.affiliateReferral.count({ where }),
    ]);

    return {
      referrals,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  // ---- Payouts ----

  async getPayouts(storeId: string, affiliateId: string, options: ListReferralsOptions = {}) {
    await this.getById(storeId, affiliateId);

    const page = Math.max(1, options.page || 1);
    const limit = Math.min(100, Math.max(1, options.limit || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.AffiliatePayoutWhereInput = { storeId, affiliateId };

    const db = await storeDb(storeId); // the store's own backend (NEON-ZERO); the `prisma` proxy for a Postgres store
    const [payouts, total] = await Promise.all([
      db.affiliatePayout.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      db.affiliatePayout.count({ where }),
    ]);

    return {
      payouts,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async createPayout(
    storeId: string,
    affiliateId: string,
    data: CreatePayoutData,
    /** The client's Idempotency-Key, already validated: same key -> the same payout, never a second (review M-6). */
    idempotencyKey?: string
  ) {
    // Ruling SUSPEND-OUT-1: money OUT is refused (423) for a store that is not `active`. Checked before the idempotent
    // replay on purpose: a replay of a pre-suspension payout is a no-op for the caller, but a NEW payout must not start.
    await assertStoreOperational(storeId);
    // A store on its Durable Object (NEON-ZERO): the affiliate row, the debit, the payout and its event are ONE section there;
    // the balance is re-checked inside it, so the refusals are the same (404 / INVALID_AMOUNT / INSUFFICIENT_BALANCE).
    const money = await storeMoney(storeId);
    if (money) {
      if (data.amount <= 0) {
        throw new AppError(400, 'INVALID_AMOUNT', 'Payout amount must be greater than zero');
      }
      // keyed: the DO mints the id inside the section (an id minted here would differ per retry and the replay would refuse
      // it as a reused key); unkeyed: the id is minted here, as on Postgres
      const { payout } = await money.affiliatePayout(
        {
          affiliateId,
          amount: data.amount,
          method: data.method ?? 'manual',
          notes: data.notes ?? null,
          ...(idempotencyKey ? {} : { payoutId: randomUUID() }),
        },
        // a keyed section replays its first answer (the first payout), whatever this call's body says
        idempotencyKey ? opKey(`payout:${storeId}:${affiliateId}`, idempotencyKey) : undefined
      );
      logger.info(
        { storeId, affiliateId, payoutId: payout.id, amount: data.amount },
        '[AffiliateService] Payout created'
      );
      return payout;
    }
    const affiliate = await this.getById(storeId, affiliateId);

    if (data.amount <= 0) {
      throw new AppError(400, 'INVALID_AMOUNT', 'Payout amount must be greater than zero');
    }

    const pending = affiliate.pendingBalance;
    if (data.amount > pending) {
      throw new AppError(400, 'INSUFFICIENT_BALANCE', 'Payout amount exceeds pending balance');
    }

    // On the request's tenant transaction (affiliate routes run under
    // tenantContext), not a second GUC-less `$transaction` — see
    // inAffiliateMoneyTx. The balance check above is a plain read, so the
    // debit re-checks it atomically: two concurrent payouts that each fit the
    // balance on their own cannot both be paid out of it.
    // Id minted here so the audit row in the same transaction names the payout.
    const payoutId = randomUUID();
    const method = data.method ?? 'manual';
    const payout = await inAffiliateMoneyTx(async db => {
      const debit = await db.affiliate.updateMany({
        where: { id: affiliateId, storeId, pendingBalance: { gte: data.amount } },
        data: {
          pendingBalance: { decrement: data.amount },
          totalPaid: { increment: data.amount },
        },
      });
      if (debit.count !== 1) {
        throw new AppError(400, 'INSUFFICIENT_BALANCE', 'Payout amount exceeds pending balance');
      }
      const created = await db.affiliatePayout.create({
        data: {
          id: payoutId,
          storeId,
          affiliateId,
          amount: data.amount,
          method,
          status: 'pending',
          notes: data.notes,
        },
      });
      // Audit row in the same transaction as the debit (#1590).
      await affiliateEventCreate(
        {
          affiliateId,
          storeId,
          eventType: 'payout_initiated',
          details: { payoutId, amount: data.amount, method },
        },
        db
      );
      return created;
    });

    logger.info(
      { storeId, affiliateId, payoutId: payout.id, amount: data.amount },
      '[AffiliateService] Payout created'
    );

    return payout;
  }

  // ---- Stats ----

  async getStats(storeId: string) {
    const db = await storeDb(storeId);
    const [totalAffiliates, activeAffiliates, totalReferrals, conversions, paidRows] =
      await Promise.all([
        db.affiliate.count({ where: { storeId } }),
        db.affiliate.count({ where: { storeId, status: 'approved' } }),
        db.affiliateReferral.count({ where: { storeId } }),
        db.affiliateReferral.count({
          where: { storeId, status: { in: ['converted', 'commission_paid'] } },
        }),
        // summed in JS: the read client has no aggregate (the affiliate list of one store is small)
        db.affiliate.findMany({ where: { storeId }, select: { totalPaid: true } }),
      ]);

    const commissionPaid = paidRows.reduce((sum, a) => sum + (a.totalPaid ?? 0), 0);

    return {
      totalAffiliates,
      activeAffiliates,
      totalReferrals,
      conversions,
      conversionRate: totalReferrals > 0 ? Math.round((conversions / totalReferrals) * 100) : 0,
      commissionPaid,
    };
  }
}

export const affiliateService = new AffiliateService();
