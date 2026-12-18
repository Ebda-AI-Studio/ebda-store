/**
 * "Needs attention" aggregate for one store (GET /stores/:storeId/attention).
 *
 * STALENESS CLASS (cache rule): NEVER-stale. These are account-status / payment / billing signals, so
 * there is deliberately NO cache of any kind (no Redis, no in-memory, no edge): every request reads
 * the live rows, and a fix shows up on the next request. The admin refetches on route change, window
 * focus and after any successful write, so no badge outlives the issue. Cost: ~8 indexed reads per
 * request; the route is rate-limited by the API-wide limiter.
 *
 * Must run inside the store's tenant context (the routes mount it behind `tenantContext`).
 */
import { withStore } from '@ebda/database';
import type { AttentionResponse } from '@ebda/shared';
import { countActionItems } from '@ebda/shared';
import { storeDb, storeMoney } from '../lib/repo-factory';
import logger from '../lib/logger';
import { AppError } from '../middleware/error-handler';
import { receiptHolds, receiptReview } from './billing/receipt-hold';
import { featureService } from './feature.service';
import { countPendingInvites } from './staff-invite.service';
import { computeAttention, type GatewayFact } from './attention.rules';

function testOk(connectionTest: unknown): boolean | null {
  const ok = (connectionTest as { ok?: unknown } | null)?.ok;
  return typeof ok === 'boolean' ? ok : null;
}

function currentMonthStartUtc(): Date {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1));
}

/** Open requests from the merchant's assistant (best effort: an unavailable journal is no signal, never an error on the dashboard). */
async function countPendingAgentRequests(storeId: string): Promise<number> {
  try {
    // Loaded on first use, not at Worker startup (store#1434 startup budget).
    const { PENDING_TTL_MS, listRequests } = await import('../mcp/agent-change/journal.js');
    return (await listRequests(storeId, Date.now() - PENDING_TTL_MS, 'open', 100)).length;
  } catch {
    return 0;
  }
}

/**
 * Money given back and paid, but not in the books yet (BOOKS 759), asked of the store's own Durable Object. Only when the store
 * keeps books (accounting on). A failed read must not take the whole list down: it is logged and counts as 0; the daily
 * reconcile and the hourly repair still alert the team.
 */
async function countRefundsNotBooked(storeId: string): Promise<number> {
  try {
    const money = await storeMoney(storeId);
    if (!money) return 0;
    return (await money.booksRefundNotBooked()).returns;
  } catch (err) {
    logger.warn({ err, storeId }, '[attention] refund-bookkeeping count unavailable');
    return 0;
  }
}

export class AttentionService {
  static async get(storeId: string): Promise<AttentionResponse> {
    const db = await storeDb(storeId);
    const store = await db.store.findUnique({
      where: { id: storeId },
      select: {
        pendingDomain: true,
        domainStatus: true,
        emailDomainId: true,
        emailDomainVerifiedAt: true,
        taxEnabled: true,
        accountingEnabled: true,
      },
    });
    if (!store) throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found');

    const [
      configs,
      products,
      zones,
      areaRates,
      subscription,
      pendingClaims,
      taxProfile,
      chatLink,
      invites,
      awaitingInstapayOrders,
      failedPaymentOrders,
      tax,
      whatsapp,
      staffAccounts,
    ] = await Promise.all([
      db.paymentConfig.findMany({
        where: { storeId, isEnabled: true },
        select: { provider: true, settings: true, healthStatus: true, connectionTest: true },
      }),
      db.product.count({ where: { storeId, deletedAt: null } }),
      db.shippingZone.count({ where: { storeId, isActive: true } }),
      db.shippingAreaRate.count({ where: { storeId, isActive: true } }),
      withStore(storeId, tx =>
        tx.storeSubscription.findUnique({
          where: { storeId },
          select: {
            status: true,
            billingMethod: true,
            ordersOverLimitMonth: true,
            currentPeriodEnd: true,
          },
        })
      ),
      withStore(storeId, tx =>
        tx.manualPaymentClaim.count({ where: { storeId, status: 'pending' } })
      ),
      db.storeTaxProfile.findUnique({ where: { storeId }, select: { status: true } }),
      db.storeWhatsAppLink.findUnique({ where: { storeId }, select: { linked: true } }),
      countPendingInvites(storeId),
      db.order.count({ where: { storeId, status: 'awaiting_payment_confirmation' } }),
      db.order.count({
        where: {
          storeId,
          paymentStatus: 'failed',
          status: { in: ['pending', 'confirmed'] },
          createdAt: { gte: new Date(Date.now() - 14 * 24 * 3600 * 1000) },
        },
      }),
      featureService.isFeatureEnabled(storeId, 'tax'),
      featureService.isFeatureEnabled(storeId, 'whatsapp'),
      featureService.isFeatureEnabled(storeId, 'staff_accounts'),
    ]);

    const receiptKeepsOpen =
      subscription?.status === 'past_due' &&
      receiptHolds(subscription, await receiptReview(storeId, subscription.currentPeriodEnd));
    const gateways: GatewayFact[] = configs
      .filter(c => c.provider !== 'cod' && c.provider !== 'instapay')
      .map(c => ({
        provider: c.provider,
        healthStatus: c.healthStatus ?? null,
        testOk: testOk(c.connectionTest),
      }));
    const instapay = configs.find(c => c.provider === 'instapay');
    const ip = (instapay?.settings ?? {}) as { handle?: unknown; phone?: unknown };

    const items = computeAttention({
      features: { tax, whatsapp, staffAccounts },
      domain: { pendingDomain: store.pendingDomain, domainStatus: store.domainStatus },
      emailDomain: { id: store.emailDomainId, verifiedAt: store.emailDomainVerifiedAt },
      gateways,
      instapayHasDestination: instapay ? Boolean(ip.handle || ip.phone) : null,
      products,
      deliveryZones: zones,
      deliveryAreaRates: areaRates,
      subscription: subscription
        ? {
            status: subscription.status,
            receiptKeepsOpen,
            overLimitThisMonth:
              !!subscription.ordersOverLimitMonth &&
              subscription.ordersOverLimitMonth >= currentMonthStartUtc(),
          }
        : null,
      pendingBillingClaims: pendingClaims,
      tax: { enabled: store.taxEnabled, profileStatus: taxProfile?.status ?? null },
      chatLinked: chatLink?.linked === true,
      pendingStaffInvites: invites,
      awaitingInstapayOrders,
      failedPaymentOrders,
      pendingAgentRequests: await countPendingAgentRequests(storeId),
      // Asked only when the store keeps books AND its plan has them: on a plan without `accounting.basic` the refund job and the
      // repair both refuse (feature_disabled / plan_gate), so the flag could never resolve.
      refundsNotBooked:
        store.accountingEnabled &&
        (await featureService.isFeatureEnabled(storeId, 'accounting.basic'))
          ? await countRefundsNotBooked(storeId)
          : 0,
    });

    return { items, actionCount: countActionItems(items) };
  }
}
