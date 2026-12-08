import { withStore } from '@ebda/database';
import { config } from '../config';
import { EmailService } from '../services/email.service';
import { auditLogExists } from './definer';
import { getAccountState } from './identity-client';
import { resolveOrderInvoiceRecipient } from './order-notification-address';
import { storeDb } from './repo-factory';
import { storeOperational } from './store-operational';

/** The setting is written (true) only when a shop is created; a missing key is OFF, so existing shops are untouched. */
const EMAIL_ME_NEW_ORDERS_KEY = 'emailMeNewOrders';

/**
 * An order older than this is not news. `order/created` fires again when a cash order is marked paid, and the run id that keeps
 * it to one mail per order (functions/owner-new-order-mail.ts) is kept by Cloudflare for 30 days, so this must stay below that.
 */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface OwnerAccount {
  email: string | null;
  emailVerified: boolean;
  status: string;
}

/**
 * Who gets "a new order came in", or null. Only the OWNER's confirmed sign-up address, only when the shop's setting is
 * on (absent or false = off). Not when the shop's own invoice address is that same address: the invoice is the mail about
 * that order. An InstaPay order that waits for its transfer has no invoice yet, so there the owner is always told.
 */
// pq-allow(unused-export): test seam, the pure recipient rule is tested without a database
export function ownerNewOrderRecipient(
  settings: unknown,
  owner: OwnerAccount | null,
  awaitingPayment = false
): string | null {
  if (!settings || typeof settings !== 'object') return null;
  if ((settings as Record<string, unknown>)[EMAIL_ME_NEW_ORDERS_KEY] !== true) return null;
  if (!owner || owner.status !== 'active' || !owner.emailVerified) return null;
  const email = owner.email?.trim();
  if (!email) return null;
  const invoice = awaitingPayment ? null : resolveOrderInvoiceRecipient(settings);
  if (invoice && invoice.toLowerCase() === email.toLowerCase()) return null;
  return email;
}

/**
 * Puts the notice for ONE order of ONE shop in the mail queue. Everything is read here, at send time, and a read that fails
 * THROWS: the job runs the step again, so an outage is never taken for "this shop wants no mail".
 */
export async function sendOwnerNewOrderMail(args: {
  storeId: string;
  orderId: string;
}): Promise<{ sent: boolean }> {
  const { storeId, orderId } = args;
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({
      where: { id: storeId },
      select: { name: true, settings: true, ownerId: true },
    })
  );
  const settings = store?.settings as Record<string, unknown> | null | undefined;
  // Off (or never set): nothing else is read. A store that is not operational sends nothing, like the shopper's mail.
  if (!store || settings?.[EMAIL_ME_NEW_ORDERS_KEY] !== true) return { sent: false };
  if (!(await storeOperational(storeId))) return { sent: false };

  const order = await (
    await storeDb(storeId)
  ).order.findFirst({
    where: { id: orderId, storeId },
    select: { orderNumber: true, total: true, currency: true, status: true, createdAt: true },
  });
  if (!order) throw new Error(`Order ${orderId} not found`);
  if (order.status === 'cancelled') return { sent: false };
  const placedAt = new Date(order.createdAt).getTime();
  if (Date.now() - placedAt > MAX_AGE_MS) return { sent: false };
  // Only orders placed since the switch was turned on (clientSettingsPatch). No moment = on since the shop was made, so there is
  // no older order. Without this, switching on would mail the orders of the hours before (the hourly check, a late "paid").
  const since = settings.emailMeNewOrdersSince;
  if (typeof since === 'string' && placedAt < Date.parse(since)) return { sent: false };

  // An order typed in by the shop itself is no news, also when it is paid later (`order/created` fires then). This record is the
  // only mark such an order has. If it cannot be read the mail goes out: one too many is better than a shopper's order missed.
  if (await auditLogExists('order.admin_created', 'order', orderId).catch(() => false))
    return { sent: false };

  // The address lives only in the identity service. The store record's `owner` relation carries the name and the address but
  // not `status` / `emailVerified` on a Durable Object store, so the account itself is asked.
  const awaitingPayment = order.status === 'awaiting_payment_confirmation';
  const to = ownerNewOrderRecipient(
    settings,
    await getAccountState(store.ownerId),
    awaitingPayment
  );
  if (!to) return { sent: false };
  await EmailService.sendOwnerNewOrder(
    {
      to,
      orderNumber: order.orderNumber,
      total: order.total,
      currency: order.currency,
      storeName: store.name,
      orderUrl: `${(config.adminUrl ?? '').replace(/\/$/, '')}/stores/${storeId}/orders/${orderId}`,
      awaitingPayment,
    },
    // the shop's language, as every other mail to the owner; never the language the shopper used
    settings.defaultLanguage === 'en' ? 'en' : 'ar'
  );
  return { sent: true };
}
