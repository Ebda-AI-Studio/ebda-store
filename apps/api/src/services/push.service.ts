/**
 * Push Notification Service
 * Standards-based Web Push (W3C Push API / RFC 8030) via the `web-push` library.
 *
 * VAPID keys are platform-wide (not per-store) and configured via env vars
 * (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT).
 */

import { analyticsRead, analyticsWrite } from '../lib/analytics-backend';
import { loadWebPush } from '../lib/lazy-modules';
import { currentStoreId, prisma, withStore, runInTenantContext } from '@ebda/database';
import { pushBroadcastMessage, pushBroadcastTooLong } from '@ebda/shared';
import { AppError } from '../middleware/error-handler';
import logger from '../lib/logger';
import { config } from '../config';
import { assertStoreOperational } from '../lib/store-operational';
import { notificationConfigService } from './notification-config.service';
import { withStoreRw } from '../lib/jobs/store-db';

/**
 * Push audiences. A single store can fan out to two distinct device sets:
 *  - 'storefront' → shopper devices (the storefront subscribe flow)
 *  - 'orders_app' → staff/admin devices running the Orders PWA
 * The tag lives on `push_subscriptions.audience` (defaulted to 'storefront'
 * so every legacy row keeps working).
 */
export type PushAudience = 'storefront' | 'orders_app';

// ==========================================
// VAPID initialization (one-time: the check at module load, the `web-push` library on the first send)
// ==========================================

/**
 * What `web-push` would refuse in these VAPID details, or null. The same rules as its `setVapidDetails`, checked here so that a bad
 * key reads as not configured from the start without loading the library (a test compares the two). Never names a value.
 */
function vapidProblem(subject: string, publicKey: string, secretKey: string): string | null {
  const bytes = (key: string): number =>
    /^[A-Za-z0-9_-]+$/.test(key) ? Buffer.from(key, 'base64url').length : 0;
  if (bytes(publicKey) !== 65) return 'the public key is not 65 bytes of URL-safe base64';
  if (bytes(secretKey) !== 32) return 'the private key is not 32 bytes of URL-safe base64';
  const protocol = URL.canParse(subject) ? new URL(subject).protocol : '';
  if (protocol !== 'https:' && protocol !== 'mailto:')
    return 'the subject is not an https: or mailto: URL';
  return null;
}

const vapidKeysSet = Boolean(config.vapidPublicKey && config.vapidPrivateKey);
const vapidRefusal = vapidKeysSet
  ? vapidProblem(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey)
  : null;
const vapidConfigured = vapidKeysSet && vapidRefusal === null;
let vapidWarnLogged = false;

if (vapidRefusal) {
  logger.error({ reason: vapidRefusal }, '[PushService] Failed to set VAPID details');
  vapidWarnLogged = true;
} else if (!vapidKeysSet) {
  logger.warn(
    '[PushService] VAPID keys not configured — push notifications will be disabled. Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.'
  );
  vapidWarnLogged = true;
}

let sender: ReturnType<typeof loadWebPush> | undefined;

/**
 * The library with the platform's VAPID details set, or null when it refuses them. A failed load throws, so the send fails instead
 * of reading as "not configured"; it is not kept.
 */
async function webPush(): Promise<Awaited<ReturnType<typeof loadWebPush>> | null> {
  sender ??= loadWebPush().catch(err => {
    sender = undefined;
    throw err;
  });
  const wp = await sender;
  try {
    wp.setVapidDetails(config.vapidSubject, config.vapidPublicKey!, config.vapidPrivateKey!);
  } catch (err) {
    logger.error({ err }, '[PushService] Failed to set VAPID details');
    return null;
  }
  return wp;
}

// ==========================================
// Push Service
// ==========================================

interface PushSendResult {
  /** Why nothing was sent, when nothing was: platform keys missing, the store's push switch off, or no subscribers. */
  skipped?: 'not_configured' | 'channel_disabled' | 'no_subscribers';
  recipients: number;
  delivered: number;
  failed: number;
  /** The `notification_logs` row of this send, when one was written. */
  logId?: string;
}

interface PushSendOptions {
  /** NotificationLog event name (default `push_send`). */
  logEvent?: string;
  /** Only devices of this audience (default: every device of the store, as before). */
  audience?: PushAudience;
}

interface PushBroadcastSummary {
  id: string;
  title: string;
  recipients: number;
  delivered: number;
  failed: number;
  sentAt: number;
}

class PushService {
  /** True when the platform Web Push (VAPID) keys are set on this deployment. */
  isConfigured(): boolean {
    return vapidConfigured;
  }

  /**
   * Send a web-push notification to ONE shopper's own storefront devices (Ruling PUSH-AUDIENCE-1).
   * Cleans up expired (410 Gone / 404) subscriptions automatically.
   * Logs the result to NotificationLog.
   */
  async sendToStore(
    storeId: string,
    title: string,
    body: string,
    data: Record<string, unknown> | undefined,
    /** Ruling PUSH-AUDIENCE-1: the ONE shopper this message is for. Required; without it nothing is sent. */
    recipient: { customerId: string }
  ): Promise<PushSendResult> {
    // Fail closed: a shopper message with no addressee is never a store-wide broadcast.
    if (!recipient?.customerId) {
      logger.warn({ storeId }, '[PushService] sendToStore refused: no recipient customerId');
      return { recipients: 0, delivered: 0, failed: 0 };
    }
    return this.deliver(
      storeId,
      title,
      body,
      data,
      { customerId: recipient.customerId },
      { audience: 'storefront' }
    );
  }

  /**
   * The one delivery path. `filter.customerId` set = that shopper's devices only (transactional push); absent = every
   * device of the audience (ONLY the merchant broadcast passes no customer: `broadcastToStore`, which every shopper
   * opted into by subscribing). Callers never reach this without choosing one of the two.
   */
  private async deliver(
    storeId: string,
    title: string,
    body: string,
    data: Record<string, unknown> | undefined,
    filter: { customerId?: string },
    options: PushSendOptions = {}
  ): Promise<PushSendResult> {
    // 1. VAPID must be configured platform-wide
    if (!vapidConfigured) {
      if (!vapidWarnLogged) {
        logger.warn('[PushService] VAPID keys not configured, skipping push send');
        vapidWarnLogged = true;
      }
      return { skipped: 'not_configured', recipients: 0, delivered: 0, failed: 0 };
    }

    // 2. Check the store's push channel is enabled (ignore credentials — VAPID is platform-wide)
    const channelConfig = await notificationConfigService.getConfig(storeId, 'push');
    if (!channelConfig || !channelConfig.enabled) {
      logger.debug(
        { storeId },
        '[PushService] Push channel not found or disabled, skipping sendToStore'
      );
      return { skipped: 'channel_disabled', recipients: 0, delivered: 0, failed: 0 };
    }

    // 3. Get all push subscriptions for this store.
    // push_subscriptions is under FORCE ROW LEVEL SECURITY. sendToStore is
    // called from background fan-out (order-created / abandoned-cart Inngest
    // jobs) with NO tenant GUC, where the policy would return 0 rows → "no
    // subscriptions, skipping" → storefront order push silently broken. Trusted
    // internal read already scoped by `where: { storeId }`, so it enters the store scope with withStore.
    // Only the DB read is wrapped — the webpush network sends below stay OUTSIDE
    // any transaction so we never hold a Neon connection open across HTTP I/O.
    // `withStoreRw`: a store on its Durable Object reads (and deletes, below) `push_subscriptions` from its DO; the `prisma`
    // proxy threw PostgresRemovedError there on the Worker, so every dispatched push failed (Ruling NZ-D23).
    const subscriptions = await withStoreRw(storeId, tx =>
      tx.pushSubscription.findMany({
        where: {
          storeId,
          ...(filter.customerId ? { customerId: filter.customerId } : {}),
          ...(options.audience ? { audience: options.audience } : {}),
        },
        select: { id: true, endpoint: true, p256dh: true, auth: true },
      })
    );

    if (subscriptions.length === 0) {
      logger.debug({ storeId }, '[PushService] No push subscriptions for store, skipping');
      // the merchant's own send stays in "recent broadcasts" with its zero; an order push with no device is not an event
      const logId =
        options.logEvent === 'push_broadcast'
          ? await this.writeLog(storeId, {
              storeId,
              channel: 'push',
              event: options.logEvent,
              status: 'failed',
              error: 'no_subscribers',
              metadata: { title, tokenCount: 0, successCount: 0, failureCount: 0 },
            })
          : undefined;
      return {
        skipped: 'no_subscribers',
        recipients: 0,
        delivered: 0,
        failed: 0,
        ...(logId ? { logId } : {}),
      };
    }

    // 4. Build payload
    const payload = JSON.stringify({ title, body, data: data ?? {} });
    const wp = await webPush();
    if (!wp) return { skipped: 'not_configured', recipients: 0, delivered: 0, failed: 0 };

    // 5. Send in parallel via Promise.allSettled
    const results = await Promise.allSettled(
      subscriptions.map(sub =>
        wp.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload
        )
      )
    );

    // 6. Tally results and collect expired endpoints (410 Gone / 404 Not Found)
    let successCount = 0;
    let failureCount = 0;
    const expiredEndpoints: string[] = [];

    results.forEach((result, idx) => {
      const sub = subscriptions[idx];
      if (result.status === 'fulfilled') {
        successCount += 1;
        return;
      }

      failureCount += 1;
      const err = result.reason as { statusCode?: number; body?: string; message?: string };
      const statusCode = err?.statusCode;

      if (statusCode === 410 || statusCode === 404) {
        expiredEndpoints.push(sub.endpoint);
      } else {
        logger.warn(
          { storeId, statusCode, endpoint: sub.endpoint, err: err?.message ?? err },
          '[PushService] Web push delivery failed'
        );
      }
    });

    // 7. Clean up expired subscriptions (RLS-bypass: same FORCE-RLS table, called
    // from non-tenant-context fan-out — without bypass the delete would match 0 rows).
    if (expiredEndpoints.length > 0) {
      await withStoreRw(storeId, tx =>
        tx.pushSubscription.deleteMany({
          where: { storeId, endpoint: { in: expiredEndpoints } },
        })
      ).catch(err =>
        logger.warn({ err, storeId }, '[PushService] Failed to clean up expired push subscriptions')
      );

      logger.info(
        { storeId, count: expiredEndpoints.length },
        '[PushService] Cleaned up expired push subscriptions'
      );
    }

    // 8. Log result — shape matches previous FCM implementation so the admin notifications page still works
    const status = successCount > 0 ? 'sent' : 'failed';

    const logId = await this.writeLog(storeId, {
      storeId,
      channel: 'push',
      event: options.logEvent ?? 'push_send',
      status,
      metadata: { title, tokenCount: subscriptions.length, successCount, failureCount },
    });

    logger.info(
      { storeId, successCount, failureCount, title },
      '[PushService] Web push notification sent'
    );
    return {
      recipients: subscriptions.length,
      delivered: successCount,
      failed: failureCount,
      ...(logId ? { logId } : {}),
    };
  }

  /** One send's row in `notification_logs`; its id, or undefined when the write failed (logged, never thrown). */
  private async writeLog(
    storeId: string,
    data: {
      storeId: string;
      channel: string;
      event: string;
      status: string;
      error?: string;
      metadata: { title: string; tokenCount: number; successCount: number; failureCount: number };
    }
  ): Promise<string | undefined> {
    try {
      // under FORCE-RLS: the store scope is entered here, so the write also succeeds from non-tenant-context fan-out
      const row = await analyticsWrite(
        storeId,
        w => w.notificationLog.create({ data }),
        () => withStore(storeId, tx => tx.notificationLog.create({ data }))
      );
      return (row as { id?: string } | undefined)?.id;
    } catch (err) {
      logger.error({ err }, '[PushService] Failed to write NotificationLog');
      return undefined;
    }
  }

  /**
   * Subscribe a device to push notifications for a store.
   * Upserts on (storeId, endpoint) — idempotent.
   */
  async subscribe(
    storeId: string,
    subscription: {
      endpoint: string;
      p256dh: string;
      auth: string;
      deviceInfo?: string;
    },
    customerId?: string,
    audience: PushAudience = 'storefront'
  ): Promise<void> {
    // `withStoreRw`: a store on its Durable Object keeps `push_subscriptions` there; a bare `prisma` call has no Postgres on the
    // Worker (POSTGRES_REMOVED).
    await withStoreRw(storeId, tx =>
      tx.pushSubscription.upsert({
        where: { storeId_endpoint: { storeId, endpoint: subscription.endpoint } },
        create: {
          storeId,
          endpoint: subscription.endpoint,
          p256dh: subscription.p256dh,
          auth: subscription.auth,
          deviceInfo: subscription.deviceInfo,
          customerId: customerId ?? null,
          audience,
        },
        update: {
          p256dh: subscription.p256dh,
          auth: subscription.auth,
          deviceInfo: subscription.deviceInfo,
          customerId: customerId ?? null,
          // Re-tag on re-subscribe so a device that switched apps lands in the
          // right audience (the unique key is (storeId, endpoint), shared across
          // surfaces — but in practice each surface registers a distinct endpoint).
          audience,
        },
      })
    );

    logger.info({ storeId, customerId, audience }, '[PushService] Push subscription upserted');
  }

  /**
   * Send a web-push notification to the Orders-PWA staff devices of a store.
   *
   * Differs from `sendToStore` in three ways:
   *  1. Targets ONLY `audience = 'orders_app'` subscriptions — staff devices
   *     that subscribed through the role-gated Orders-PWA route. Never touches
   *     shopper (`storefront`) subscriptions, so it can't double-send with the
   *     storefront push.
   *  2. Runs the subscription read inside `withStoreRw` (the DO, or a tenant-scoped Postgres read) because callers
   *     are Inngest jobs that run OUTSIDE the HTTP tenant-context middleware —
   *     `push_subscriptions` is FORCE-RLS, so without the GUC the read returns
   *     0 rows and the push silently no-ops.
   *  3. Gates on the store's `order_confirmed` push EVENT opt-in (per-store)
   *     rather than the channel-credentials check — VAPID is platform-wide and
   *     needs no per-store credentials.
   *
   * Idempotency: the SAME `data.tag` is used for a given order, so if the
   * Inngest step retries, the OS/browser collapses duplicate notifications for
   * the same tag rather than stacking N copies.
   */
  async sendToOrdersAppStaff(
    storeId: string,
    title: string,
    body: string,
    data?: Record<string, unknown>
  ): Promise<void> {
    if (!vapidConfigured) {
      if (!vapidWarnLogged) {
        logger.warn('[PushService] VAPID keys not configured, skipping orders-app push send');
        vapidWarnLogged = true;
      }
      return;
    }

    // Per-store opt-in: only fan out when the merchant has the push channel
    // enabled AND the order_confirmed event has push turned on. Absent config
    // = default ON for the orders-app (staff want new-order pings by default),
    // mirroring how the in-app NewOrderWatcher always alerts.
    const [channelConfig, eventConfigs] = await Promise.all([
      notificationConfigService.getConfig(storeId, 'push'),
      notificationConfigService.getEventConfigs(storeId),
    ]);
    if (channelConfig && channelConfig.enabled === false) {
      logger.debug({ storeId }, '[PushService] Push channel disabled, skipping orders-app push');
      return;
    }
    const eventOptIn = eventConfigs['order_confirmed'];
    if (eventOptIn && eventOptIn.push === false) {
      logger.debug(
        { storeId },
        '[PushService] order_confirmed push opted out, skipping orders-app push'
      );
      return;
    }

    // FORCE-RLS read — set the tenant GUC explicitly (Inngest has no middleware).
    // `withStoreRw`: the store's DO on the Worker (no Postgres), the tenant-scoped Postgres read otherwise (same as send()).
    const subscriptions = await withStoreRw(storeId, tx =>
      tx.pushSubscription.findMany({
        where: { storeId, audience: 'orders_app' },
        select: { id: true, endpoint: true, p256dh: true, auth: true },
      })
    );

    if (subscriptions.length === 0) {
      logger.debug({ storeId }, '[PushService] No orders-app push subscriptions, skipping');
      return;
    }

    const payload = JSON.stringify({ title, body, data: data ?? {} });

    const wp = await webPush();
    if (!wp) return;

    const results = await Promise.allSettled(
      subscriptions.map(sub =>
        wp.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload
        )
      )
    );

    let successCount = 0;
    let failureCount = 0;
    const expiredEndpoints: string[] = [];

    results.forEach((result, idx) => {
      const sub = subscriptions[idx];
      if (result.status === 'fulfilled') {
        successCount += 1;
        return;
      }
      failureCount += 1;
      const err = result.reason as { statusCode?: number; message?: string };
      if (err?.statusCode === 410 || err?.statusCode === 404) {
        expiredEndpoints.push(sub.endpoint);
      } else {
        logger.warn(
          { storeId, statusCode: err?.statusCode, err: err?.message ?? err },
          '[PushService] Orders-app web push delivery failed'
        );
      }
    });

    if (expiredEndpoints.length > 0) {
      await withStoreRw(storeId, tx =>
        tx.pushSubscription.deleteMany({
          where: { storeId, endpoint: { in: expiredEndpoints } },
        })
      ).catch(err =>
        logger.warn(
          { err, storeId },
          '[PushService] Failed to clean up expired orders-app subscriptions'
        )
      );
    }

    const status = successCount > 0 ? 'sent' : 'failed';
    const ordersLog = {
      storeId,
      channel: 'push',
      event: 'orders_app_new_order',
      status,
      metadata: { title, tokenCount: subscriptions.length, successCount, failureCount },
    };
    await analyticsWrite(
      storeId,
      w => w.notificationLog.create({ data: ordersLog }),
      () => runInTenantContext(storeId, () => prisma.notificationLog.create({ data: ordersLog }))
    ).catch(err =>
      logger.error({ err }, '[PushService] Failed to write orders-app NotificationLog')
    );

    logger.info(
      { storeId, successCount, failureCount },
      '[PushService] Orders-app web push notification sent'
    );
  }

  /**
   * Unsubscribe a device by its endpoint.
   */
  async unsubscribe(endpoint: string): Promise<void> {
    const storeId = currentStoreId();
    await withStoreRw(storeId, tx =>
      tx.pushSubscription.deleteMany({ where: { endpoint, storeId } })
    );
    logger.info({ endpoint }, '[PushService] Push subscription removed');
  }

  /**
   * Merchant broadcast: one push to every storefront device subscribed for THIS store. The ar + en copy rides in
   * `data.i18n`; the storefront worker shows the one matching the shopper's browser language (Arabic is the default).
   */
  async broadcastToStore(
    storeId: string,
    input: { titleEn: string; titleAr: string; bodyEn: string; bodyAr: string; url?: string }
  ): Promise<PushSendResult> {
    // Ruling SUSPEND-OUT-1: a marketing push to a store's shoppers is refused (423) for a store that is not `active`.
    await assertStoreOperational(storeId);
    // Over the push services' limit every device refuses it, so refuse it here, before anyone is sent anything.
    if (pushBroadcastTooLong(input)) {
      throw new AppError(
        422,
        'PUSH_TOO_LONG',
        'This notification is too long for phones and browsers to accept. Shorten the text and send again.'
      );
    }
    const message = pushBroadcastMessage(input);
    // The merchant broadcast is the ONE store-wide push: every storefront device that subscribed (the shopper's own consent).
    // It does NOT go through `sendToStore`, whose single-customer addressing (PUSH-AUDIENCE-1) is for transactional push.
    return this.deliver(
      storeId,
      message.title,
      message.body,
      message.data,
      {},
      { logEvent: 'push_broadcast', audience: 'storefront' }
    );
  }

  /** The last `limit` broadcasts of a store (delivered / failed per send), newest first. */
  async listRecentBroadcasts(storeId: string, limit: number): Promise<PushBroadcastSummary[]> {
    const args = {
      where: { storeId, channel: 'push', event: 'push_broadcast' },
      orderBy: { createdAt: 'desc' as const },
      take: limit,
      select: { id: true, metadata: true, createdAt: true },
    };
    const rows = await analyticsRead(
      storeId,
      r => r.notificationLog.findMany(args),
      () => withStore(storeId, tx => tx.notificationLog.findMany(args))
    );
    return rows.map(row => {
      const m = (row.metadata ?? {}) as {
        title?: string;
        tokenCount?: number;
        successCount?: number;
        failureCount?: number;
      };
      return {
        id: row.id,
        title: m.title ?? '',
        recipients: m.tokenCount ?? 0,
        delivered: m.successCount ?? 0,
        failed: m.failureCount ?? 0,
        sentAt: new Date(row.createdAt).getTime(),
      };
    });
  }

  /**
   * Count active push subscriptions for a store.
   */
  async getSubscriberCount(storeId: string): Promise<number> {
    return withStoreRw(storeId, tx => tx.pushSubscription.count({ where: { storeId } }));
  }
}

// Singleton instance
export const pushService = new PushService();
