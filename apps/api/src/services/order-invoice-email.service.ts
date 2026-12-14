import { assertStoreOperational, isPaidForReceipt } from '../lib/store-operational';
/**
 * Queue the invoice e-mail of an order, shared by `POST /stores/:storeId/orders/:orderId/invoice/email` (routes/order.routes.ts) and the
 * assistant tool `order_invoice_email`. The send itself runs on the Inngest queue (lib/inngest/functions/invoice-email.ts).
 */
import { inngest } from '../lib/inngest/client';
import { orderContact } from '../lib/order-contact';
import { resolveOrderMailLanguage } from '../lib/order-mail-language';
import { invoiceEmailSubject } from '../lib/invoice-email-subject';
import { OrderService } from './order.service';

/**
 * Who the invoice would go to (the customer's e-mail, else the one on the shipping address; null when the order has none) and the
 * subject it will carry.
 */
export async function invoiceRecipient(
  storeId: string,
  orderId: string
): Promise<{ to: string | null; orderNumber: string; subject: string }> {
  const order = await OrderService.getById(storeId, orderId);
  // Ruling SUSPEND-OUT-1: an invoice mailed to the CUSTOMER of an unpaid order is refused (423) for a store that is not
  // `active`. Ruling SUSPEND-OUT-1b: the invoice of a PAID order is a receipt and is still sent. Here, not in the route:
  // the admin route and the assistant tool both resolve the recipient through this function before queueing.
  if (!isPaidForReceipt(order.paymentStatus)) await assertStoreOperational(storeId);
  // the contact typed at checkout wins over the account (orderContact)
  const to = orderContact(order).email || null;
  const language = await resolveOrderMailLanguage(storeId, order);
  return {
    to,
    orderNumber: order.orderNumber,
    subject: invoiceEmailSubject(order.orderNumber, language),
  };
}

export async function queueInvoiceEmail(storeId: string, orderId: string, to: string) {
  await inngest.send({ name: 'order/invoice.email-requested', data: { orderId, storeId, to } });
}
