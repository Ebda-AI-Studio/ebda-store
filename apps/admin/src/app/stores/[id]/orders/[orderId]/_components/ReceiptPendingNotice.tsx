'use client';

import Link from 'next/link';
import { Receipt } from 'lucide-react';
import { Alert } from '@/components/Alert';
import { buttonVariants } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import type { OrderDetail } from './types';

/**
 * Calm status line for a paid order whose receipt could not be issued yet (COD-RECEIPT-PENDING-MARKER-1).
 * The API derives `receiptPending` (paid COD order, no sale document); the order itself is paid and may be delivered.
 * Anything but an explicit `true` renders nothing: an unknown state (the API omits the field when it cannot read it) is never
 * shown as pending or as issued. It has no retry button of its own: the retry is store-wide, so it lives on the orders page
 * (`MissingReceipts`), which also says when an order is too old for it.
 */
export function ReceiptPendingNotice({
  storeId,
  order,
}: {
  storeId: string;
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
        description={
          <>
            <p>{order.status === 'delivered' ? t('bodyDelivered') : t('bodyPaid')}</p>
            <Link
              href={`/stores/${storeId}/orders`}
              className={buttonVariants({ variant: 'link', className: 'text-info-ink underline' })}
            >
              {t('openList')}
            </Link>
          </>
        }
      />
    </div>
  );
}
