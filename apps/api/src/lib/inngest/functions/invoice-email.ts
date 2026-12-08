import { isPaidForReceipt, storeOperational } from '../../store-operational';
import type { JobDef } from '../../jobs/types';
import { storeDb } from '../../repo-factory';
import { runInStoreCtx } from '../../jobs/store-db';
import { resolveOrderMailLanguage } from '../../order-mail-language';
import { InvoiceService } from '../../../services/invoice.service';
import { EmailService } from '../../../services/email.service';
import { sendUnlessSuppressed } from '../../../services/mail-transport';
import logger from '../../logger';
import { maskEmail } from '../../pii-mask';
import { inngest } from '../client';

/**
 * Renders the order invoice and emails it to the customer. Lives on
 * Inngest so the admin click returns instantly and a slow SMTP host
 * can't block the request — the email goes through the queue's retry
 * machinery instead.
 */
export const invoiceEmail: JobDef = inngest.createFunction(
  {
    id: 'invoice-email',
    name: 'Email order invoice to customer',
    concurrency: { key: 'event.data.storeId', limit: 5 },
    retries: 3,
    triggers: [{ event: 'order/invoice.email-requested' }],
  },
  async ({ event, step }) => {
    const { orderId, storeId, to, toMerchant } = event.data;

    if (!orderId || !storeId || !to) {
      logger.warn({ event: event.name }, 'invoice email-requested fired without ids — skipping');
      return;
    }

    const order = await step.run('load-order-number', () =>
      runInStoreCtx(storeId, async () => {
        const row = await (
          await storeDb(storeId)
        ).order.findUnique({
          where: { id: orderId, storeId },
          select: { orderNumber: true, locale: true, paymentStatus: true, customerId: true },
        });
        if (!row) throw new Error(`Order ${orderId} not found`);
        return row;
      })
    );

    // Ruling SUSPEND-OUT-1: an invoice to a CUSTOMER for an order NOT yet paid is not sent for a store that is not `active`.
    // Ruling SUSPEND-OUT-1b: the invoice of a PAID order is a receipt and still sends; so does the owner copy (`toMerchant`).
    if (
      !toMerchant &&
      !isPaidForReceipt(order.paymentStatus) &&
      !(await step.run('check-store-active', () => storeOperational(storeId)))
    ) {
      logger.info(
        { storeId, orderId },
        '[invoice-email] store not active; unpaid-order invoice not sent'
      );
      return;
    }

    // One language for the subject, the body and the frame around it.
    const language = await step.run('mail-language', () =>
      runInStoreCtx(storeId, () => resolveOrderMailLanguage(storeId, order))
    );

    // InvoiceService.generateInvoiceEmail reads the order through the store's backend (its Durable Object, or Postgres).
    // runInStoreCtx opens the tenant scope a Postgres store needs for FORCE RLS (Inngest has no HTTP middleware context).
    const html = await step.run('render-invoice', () =>
      runInStoreCtx(storeId, () => InvoiceService.generateInvoiceEmail(storeId, orderId, language))
    );

    await step.run('send-email', async () => {
      try {
        await sendUnlessSuppressed(
          () =>
            EmailService.sendInvoice(
              storeId,
              { to, orderNumber: order.orderNumber, html },
              language
            ),
          { job: 'invoice-email', storeId, orderId }
        );
      } catch (err) {
        logger.error({ err, orderId, to: maskEmail(to) }, 'Invoice email send failed');
        throw err;
      }
    });
  }
);
