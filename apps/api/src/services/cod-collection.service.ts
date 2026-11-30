import { withStore } from '@ebda/database';
import { FiscalDocumentService, type CodReceiptOutcome } from './fiscal-document.service';

/** The COD orders a bulk request resolved: only the fields the collection step reads. */
interface CodBulkOrder {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  payments: Array<{ id: string; status: string }>;
}

interface CodBulkResult {
  /** Orders whose cash this call recorded: the payment row flipped and the order marked paid. */
  flipped: Array<{ orderId: string; paymentId: string; fromStatus: string }>;
  /** The receipt outcome of every order flipped now AND of every already-paid order that still lacked one. */
  receipts: CodReceiptOutcome[];
}

/**
 * COD-RECEIPT-ATOMIC-1, Postgres backend: bulk "mark COD orders paid". Every flip and every receipt runs in ONE transaction:
 * the request's tenant transaction when one is open for this store, else a single one opened here (`withStore`), never a
 * second connection (the old `$transaction([...])` batch committed on its own connection, so a later failure left cash marked
 * paid with no receipt). The flip of an order is conditional (`paymentStatus != paid`), so two admins submitting at once flip
 * it once and the loser neither flips nor numbers it again. Each receipt runs in its own savepoint: one failing order is
 * reported `pending` and never blocks the others or the flips. An order that is ALREADY paid but holds no receipt (an earlier
 * pending one) is completed by a re-run without a second flip. Orders that are cancelled or refunded are never flipped.
 * (A Durable Object store does the same inside `codMarkPaidOp`, one section.)
 */
export async function bulkCollectCodPostgres(
  storeId: string,
  orders: CodBulkOrder[]
): Promise<CodBulkResult> {
  return withStore(storeId, async tx => {
    const payable = orders.filter(o => o.status !== 'cancelled' && o.status !== 'refunded');
    const docs = await tx.fiscalDocument.findMany({
      where: {
        storeId,
        orderId: { in: payable.map(o => o.id) },
        docType: { in: ['tax_invoice', 'receipt'] },
      },
      select: { orderId: true },
    });
    const numbered = new Set(docs.map(d => d.orderId));
    const flipped: CodBulkResult['flipped'] = [];
    const receipts: CodReceiptOutcome[] = [];
    for (const o of payable) {
      // 'failed' too: a gateway attempt on a payment link failed while the COD row stays cod_pending, the cash is still due
      if (
        (o.paymentStatus === 'unpaid' || o.paymentStatus === 'failed') &&
        o.payments[0].status === 'cod_pending'
      ) {
        const won = await tx.order.updateMany({
          where: { id: o.id, storeId, paymentStatus: { in: ['unpaid', 'failed'] } },
          data: {
            paymentStatus: 'paid',
            ...(o.status === 'pending' ? { status: 'confirmed' } : {}),
          },
        });
        if (won.count === 0) continue; // another request collected it first: it owns the flip and the receipt
        await tx.payment.update({
          where: { id: o.payments[0].id },
          data: { status: 'completed', paidAt: new Date() },
        });
        flipped.push({
          orderId: o.id,
          paymentId: o.payments[0].id,
          fromStatus: o.payments[0].status,
        });
        receipts.push(
          await FiscalDocumentService.issueOnCodPaymentTolerant(storeId, o.id, o.orderNumber)
        );
      } else if (o.paymentStatus === 'paid' && !numbered.has(o.id)) {
        receipts.push(
          await FiscalDocumentService.issueOnCodPaymentTolerant(storeId, o.id, o.orderNumber)
        );
      }
    }
    return { flipped, receipts };
  });
}
