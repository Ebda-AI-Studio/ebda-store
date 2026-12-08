import { withStore } from '@ebda/database';
import { config } from '../config';
import { EmailService } from '../services/email.service';
import { resolveOrderInvoiceRecipient } from './order-notification-address';

/** The setting is written (true) only when a shop is created; a missing key is OFF, so existing shops are untouched. */
// pq-allow(unused-export): test seam, the key name is read in tests/unit/owner-new-order-mail.test.ts
export const EMAIL_ME_NEW_ORDERS_KEY = 'emailMeNewOrders';

interface OwnerRow {
  email: string | null;
  emailVerified: boolean;
  status: string;
}

/**
 * Who gets "a new order came in", or null. Only the OWNER's confirmed sign-up address, only when the shop's setting is
 * on (absent or false = off), and not when the shop's own invoice address is that same address: that one already gets
 * a mail per order, so there is one email per order, never two.
 */
// pq-allow(unused-export): test seam, the pure recipient rule is tested without a database
export function ownerNewOrderRecipient(settings: unknown, owner: OwnerRow | null): string | null {
  if (!settings || typeof settings !== 'object') return null;
  if ((settings as Record<string, unknown>)[EMAIL_ME_NEW_ORDERS_KEY] !== true) return null;
  if (!owner || owner.status !== 'active' || !owner.emailVerified) return null;
  const email = owner.email?.trim();
  if (!email) return null;
  const invoice = resolveOrderInvoiceRecipient(settings);
  if (invoice && invoice.toLowerCase() === email.toLowerCase()) return null;
  return email;
}

/** Sends the notice for ONE order of ONE shop; the owner is read from that shop, so another shop's owner is unreachable. */
export async function sendOwnerNewOrderMail(args: {
  storeId: string;
  storeName: string;
  settings: unknown;
  order: { id: string; orderNumber: string; total: number; currency: string };
  lang: 'ar' | 'en';
}): Promise<{ sent: boolean }> {
  const { storeId, order } = args;
  // Off (or never set): no owner read at all, so a shop that never had the setting costs no query per order.
  if ((args.settings as Record<string, unknown> | null)?.[EMAIL_ME_NEW_ORDERS_KEY] !== true) {
    return { sent: false };
  }
  const row = await withStore(storeId, tx =>
    tx.store.findUnique({
      where: { id: storeId },
      select: { owner: { select: { email: true, emailVerified: true, status: true } } },
    })
  );
  const to = ownerNewOrderRecipient(args.settings, row?.owner ?? null);
  if (!to) return { sent: false };
  await EmailService.sendOwnerNewOrder(
    {
      to,
      orderNumber: order.orderNumber,
      total: order.total,
      currency: order.currency,
      storeName: args.storeName,
      orderUrl: `${(config.adminUrl ?? '').replace(/\/$/, '')}/stores/${storeId}/orders/${order.id}`,
    },
    args.lang
  );
  return { sent: true };
}
