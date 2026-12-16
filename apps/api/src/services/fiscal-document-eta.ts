import { EtaReceiptService } from './eta-receipt.service';
import { latestRefundDocIds, pickEtaReceipt } from './fiscal-document-list';
import type { RenderableEta } from './fiscal-document-render';
import logger from '../lib/logger';

/**
 * The ETA e-receipt state of a fiscal document, read LIVE at render time (submission to ETA happens after the
 * document is issued, so it can never be part of the immutable payload). Null = proven none (the read succeeded and no
 * matching receipt exists); undefined = unknown (the read failed), so the document prints no ETA statement.
 */
export async function etaForDocument(
  storeId: string,
  doc: { id?: string; orderId: string | null; docType: string; refundRef?: string | null }
): Promise<RenderableEta | null | undefined> {
  if (!doc.orderId) return null;
  try {
    const receipts = await EtaReceiptService.listForOrder(storeId, doc.orderId);
    // a return of every unit has ONE `full` receipt, which belongs to the order's last refund document (see pickEtaReceipt)
    const latestRefundDoc =
      !!doc.id && (await latestRefundDocIds(storeId, [doc.orderId])).get(doc.orderId) === doc.id;
    const r = pickEtaReceipt(doc, receipts, { latestRefundDoc });
    if (!r) return null;
    return {
      status: r.status,
      uuid: r.uuid ?? null,
      longId: r.longId ?? null,
      receiptNumber: r.receiptNumber ?? null,
      environment: r.environment,
      qr: r.qr,
      qrSvg: r.qrSvg,
    };
  } catch (err) {
    logger.warn({ err, storeId }, '[FISCAL] ETA state unavailable for document render');
    return undefined;
  }
}
