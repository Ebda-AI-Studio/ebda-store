/**
 * The shopper's "payment received" mail (PAID-MAIL-ONCE-1222): exactly once for every order whose money was taken, none while
 * it is not. Two jobs can send it, `order/created` (sent again by every path that records a payment) and the status fan-out at
 * Confirmed: they share ONE marker on the order, taken before the send and given back when the send fails.
 */
import { groupOrderLinesForDisplay, type OrderLineBase } from '@ebda/shared';
import { safeMessage } from '@ebda/shared/observe';
import { EmailService, type OrderEmailData } from '../services/email.service';
import { storeDb, storeMoney } from './repo-factory';
import { isPaidForReceipt } from './store-operational';
import { orderContact, orderMailLanguage } from './order-contact';
import { NonRetriableError } from './jobs/errors';
import logger from './logger';

/** The slice of a job's `step` used here; both fan-outs pass theirs. */
type MailStep = { run<T>(id: string, fn: () => Promise<T>): Promise<T> };

const PAID_MAIL_MARKER = 'paid_mail_sent';

/** `Order.paymentStatus` says 'paid'; `isPaidForReceipt` speaks the Payment enum: both are money taken. */
export const orderMoneyTaken = (paymentStatus: string | null | undefined): boolean =>
  paymentStatus === 'paid' || isPaidForReceipt(paymentStatus);

type MoneyClient = NonNullable<Awaited<ReturnType<typeof storeMoney>>>;
type MailCustomer = NonNullable<Parameters<typeof orderContact>[0]['customer']> &
  NonNullable<Parameters<typeof orderMailLanguage>[1]>;

/**
 * Three steps, as the refund notices do it (order-refunded): the claim is a step of its own, so a run stopped before the send
 * resumes with the claim it holds and still sends; the marker is given back only once the send's retries are spent, and the
 * job then fails so a replay of `order/created` can send. Left over: a stop between the claim and its saved result loses the
 * mail; between queueing and its saved result it goes twice.
 */
export async function sendPaidMailOnce(
  step: MailStep,
  sendStepId: string,
  money: MoneyClient,
  orderId: string,
  send: () => Promise<unknown>
): Promise<void> {
  const claimed = await step.run('claim-payment-mail', () =>
    money.markerClaim({ orderId, marker: PAID_MAIL_MARKER }).then(r => r.claimed)
  );
  if (!claimed) return;
  try {
    await step.run(sendStepId, async () => {
      await send();
    });
  } catch (err) {
    logger.error({ err, orderId }, '[paid-mail] not sent, the order is free for a replay');
    await step.run('release-payment-mail', async () => {
      await money.markerRelease({ orderId, marker: PAID_MAIL_MARKER });
    });
    throw new NonRetriableError(
      `"payment received" mail not sent for order ${orderId}: restart this order's order-created-fanout run only, do not send order/created again`
    );
  }
}

/**
 * The failed steps' own words, for the alert of a fan-out: the alert carries the job error's message only, cut at 300
 * characters, so the ones that say what to do (NonRetriableError) come first. Another service's error can carry a
 * shopper's address and Sentry does not mask it, so each message goes through safeMessage. The order id is held aside
 * for that pass: its digit runs can read as a phone.
 */
export function failedStepText(rejected: PromiseRejectedResult[], orderId: string): string {
  const rank = (e: unknown) => (e instanceof NonRetriableError ? 0 : 1);
  return rejected
    .map(r => r.reason as unknown)
    .sort((a, b) => rank(a) - rank(b))
    .map(e => (e instanceof Error ? e.message : String(e)))
    .map(m => safeMessage(m.replaceAll(orderId, 'ORDERID')).replaceAll('ORDERID', orderId))
    .join('; ');
}

/** The fields of an order row the mail is made from, as either fan-out loads it. */
type PaidMailOrder = Pick<
  OrderEmailData,
  | 'orderNumber'
  | 'subtotal'
  | 'tax'
  | 'taxIncludedInPrice'
  | 'sellerTaxRegistrationNumber'
  | 'sellerTaxLegalName'
  | 'taxRateBps'
  | 'shipping'
  | 'codFee'
  | 'taxableAmount'
  | 'total'
  | 'currency'
> & {
  items: Array<OrderLineBase & { productName: string; quantity: number; price: number }>;
};

export function paidMailData(
  order: PaidMailOrder,
  contact: { name: string; email: string },
  shippingAddress: OrderEmailData['shippingAddress']
): OrderEmailData {
  return {
    orderNumber: order.orderNumber,
    customerName: contact.name,
    customerEmail: contact.email,
    // Bundle boxes collapse to ONE row each (see groupOrderLinesForDisplay): the mail must show "Ramadan Box · 12.000 EGP",
    // never the per-component allocated shares that fund that one price.
    items: groupOrderLinesForDisplay(order.items).map(row =>
      row.kind === 'bundle'
        ? { name: row.name, nameAr: row.nameAr, quantity: row.quantity, price: row.total }
        : { name: row.item.productName, quantity: row.item.quantity, price: row.item.price }
    ),
    subtotal: order.subtotal,
    tax: order.tax,
    taxIncludedInPrice: order.taxIncludedInPrice,
    // Tax-invoice identity frozen at sale (ruling TAX-2); null = no VAT wording.
    sellerTaxRegistrationNumber: order.sellerTaxRegistrationNumber,
    sellerTaxLegalName: order.sellerTaxLegalName,
    taxRateBps: order.taxRateBps,
    shipping: order.shipping,
    codFee: order.codFee,
    taxableAmount: order.taxableAmount,
    total: order.total,
    currency: order.currency,
    shippingAddress,
  };
}

/**
 * The `order/created` half. A step of its own, NOT behind the once-only notification claim: an order announced unpaid (cash,
 * a WhatsApp order) is announced again when its money is recorded. Sent for a suspended store too (SUSPEND-OUT-1b: a
 * receipt). Every store is on its Durable Object; without its money client there is no marker, so nothing is sent from here.
 */
export async function mailPaidOrder(
  step: MailStep,
  args: PaidOrderArgs & { money: MoneyClient | null }
): Promise<void> {
  const { money, orderId } = args;
  if (!money) return;
  const mail = await step.run('load-payment-mail', () => paidOrderMail(args));
  if (!mail) return;
  await sendPaidMailOnce(step, 'send-payment-received', money, orderId, () =>
    EmailService.sendPaymentSuccess(args.storeId, mail.data, mail.language)
  );
}

type PaidOrderArgs = {
  storeId: string;
  orderId: string;
  locale?: string | null;
  customerOf: (storeId: string, id: string) => Promise<MailCustomer | null>;
};

/** What to mail for this order now, or null when no money was taken or nobody can be written to. */
async function paidOrderMail(args: PaidOrderArgs) {
  const { storeId, orderId } = args;
  const row = (await (
    await storeDb(storeId)
  ).order.findUnique({
    where: { id: orderId, storeId },
    include: { items: true },
  })) as unknown as
    | (PaidMailOrder & {
        status: string;
        paymentStatus: string;
        customerId: string | null;
        locale: string | null;
        shippingAddress: OrderEmailData['shippingAddress'] | null;
      })
    | null;
  if (!row || !orderMoneyTaken(row.paymentStatus)) return null;
  if (row.status === 'cancelled' || row.status === 'refunded') return null;
  const address = row.shippingAddress;
  if (!address) return null;
  const customer = row.customerId ? await args.customerOf(storeId, row.customerId) : null;
  const contact = orderContact({ ...row, customer });
  if (!contact.email) {
    logger.warn({ orderId, storeId }, '[paid-mail] skipped, the order has no email address');
    return null;
  }
  return {
    data: paidMailData(row, contact, address),
    language: orderMailLanguage({ locale: args.locale ?? row.locale }, customer),
  };
}
