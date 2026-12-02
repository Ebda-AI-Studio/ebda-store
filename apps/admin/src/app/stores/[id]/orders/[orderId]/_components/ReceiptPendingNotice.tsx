'use client';

import { Receipt } from 'lucide-react';
import { Alert } from '@/components/Alert';
import { useT } from '@/i18n/useT';
import type { OrderDetail } from './types';

/**
 * Calm status line for a cash-on-delivery order whose receipt could not be issued yet (COD-RECEIPT-PENDING-MARKER-1).
 * The API derives `receiptPending` (paid COD order, no sale document); the order itself is paid and may be delivered, so the
 * line says plainly there is nothing for the merchant to redo. Anything but an explicit `true` renders nothing: an unknown
 * state (the API omits the field when it cannot read it) is never shown as pending or as issued. It has no button on
 * purpose: the receipt is retried automatically and no merchant money action exists for it.
 */
export function ReceiptPendingNotice({
  order,
}: {
  order: Pick<OrderDetail, 'status' | 'receiptPending'>;
}) {
  const t = useT('orders.detail.receiptPending');
  if (order.receiptPending !== true) return null;
  return (
    <div className="mb-5" data-testid="receipt-pending-notice">
      <Alert
        variant="info"
        icon={<Receipt className="h-5 w-5" aria-hidden="true" />}
        title={t('title')}
        description={order.status === 'delivered' ? t('bodyDelivered') : t('bodyPaid')}
      />
    </div>
  );
}
