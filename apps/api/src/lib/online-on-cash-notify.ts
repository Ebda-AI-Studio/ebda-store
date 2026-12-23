/**
 * Tells the MERCHANT that online money arrived on an order they were going to collect in cash (PAY-CHECK-BEFORE-RETRY-1222):
 * the admin bell, plus one email per order and event, because the bell is lost while the admin is closed. The platform
 * alert does not reach them. Never throws: the money is already recorded and the order's payment timeline shows it.
 */
import { withStore } from '@ebda/database';
import { resolveDefaultLanguage } from '@ebda/shared';
import logger from './logger';
import { socketService } from '../services/socket.service';
import { redis } from '../services/redis.service';
import { EmailService } from '../services/email.service';
import {
  onlineOnCashMessage,
  onlineOnCashNotice,
  type OnlineOnCashKind,
} from '../services/email-templates/online-on-cash';

const MAILED_SECONDS = 30 * 86_400;

type Told = {
  kind: string;
  orderId: string;
  context?: { orderNumber?: unknown; reference?: unknown };
};

/** False only when this order's bell or mail for this event already went. A store that cannot be asked means: send. */
async function firstTime(key: string): Promise<boolean> {
  try {
    const client = redis.getClient();
    if (!client || !redis.isAvailable()) return true;
    return (await client.set(key, '1', 'EX', MAILED_SECONDS, 'NX')) !== null;
  } catch (err) {
    logger.warn({ err }, '[online-on-cash] marker unreadable');
    return true;
  }
}

export async function tellMerchantOfOnlineOnCash(storeId: string, alerts: Told[]): Promise<void> {
  const mine = alerts.filter(
    (a): a is Told & { kind: OnlineOnCashKind } => a.kind in onlineOnCashNotice
  );
  if (mine.length === 0) return;
  let store: { name: string; settings: unknown; owner: { email: string | null } | null } | null =
    null;
  try {
    store = await withStore(storeId, tx =>
      tx.store.findUnique({
        where: { id: storeId },
        select: { name: true, settings: true, owner: { select: { email: true } } },
      })
    );
  } catch (err) {
    // the bell still goes out, in the default language
    logger.warn({ err, storeId }, '[online-on-cash] store unreadable');
  }
  const language = resolveDefaultLanguage(
    (store?.settings as { defaultLanguage?: string } | null)?.defaultLanguage
  );
  for (const a of mine) {
    const orderNumber = String(a.context?.orderNumber ?? '');
    const reference = String(a.context?.reference ?? '');
    try {
      // its own marker: a mail that has to be tried again must not ring the bell again
      if (await firstTime(`online-on-cash-bell:${storeId}:${a.orderId}:${a.kind}`))
        socketService.notifyStore(storeId, {
          type: a.kind,
          title: onlineOnCashNotice[a.kind].title[language],
          message: onlineOnCashMessage(a.kind, language, orderNumber, reference),
          data: { storeId, orderId: a.orderId, url: `/stores/${storeId}/orders/${a.orderId}` },
          createdAt: new Date(),
        });
    } catch (err) {
      logger.warn({ err, storeId }, '[online-on-cash] bell failed');
    }
    try {
      const to = store?.owner?.email;
      if (!to) {
        logger.warn({ storeId, orderId: a.orderId }, '[online-on-cash] no owner email');
        continue;
      }
      const marker = `online-on-cash-mail:${storeId}:${a.orderId}:${a.kind}`;
      if (!(await firstTime(marker))) continue;
      try {
        await EmailService.sendOnlineOnCash(storeId, {
          to,
          kind: a.kind,
          storeName: store!.name,
          orderNumber,
          orderId: a.orderId,
          language,
          ...(reference && { reference }),
        });
      } catch (err) {
        // nothing was queued: a repeat of the event must still be able to mail
        await redis
          .getClient()
          ?.del(marker)
          .catch(() => undefined);
        throw err;
      }
    } catch (err) {
      logger.warn({ err, storeId, orderId: a.orderId }, '[online-on-cash] owner email failed');
    }
  }
}
