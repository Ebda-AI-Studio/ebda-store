'use client';

import { Badge } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { OrderStatusBadge } from '../../../../../components/OrderStatusBadge';
import type { ListMeta, ReturnRecord } from './types';
import { returnReason } from './returnReason';

import { formatDate } from '@/lib/format';

import { formatPrice } from '@/lib/format';
import { useCustomerName } from '@/lib/people';
import { formatPhoneDisplay, normalizePhone } from '@ebda/shared/contact-enquiry';
function formatCurrency(amount: number) {
  return formatPrice(amount);
}

interface ReturnsTableProps {
  returns: ReturnRecord[];
  meta: ListMeta;
  isLoading: boolean;
  onSelect: (ret: ReturnRecord) => void;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  onMarkReceived: (id: string) => void;
  onComplete: (id: string) => void;
  onPageChange: (page: number) => void;
}

/**
 * Paginated list of return requests with inline action buttons keyed off the
 * return's current status. Row click opens the details drawer via `onSelect`.
 */
/** "+201012345683" -> "+20 101 234 5683" (the site's phone format); anything that is not a recognisable number is shown as typed. */
const displayPhone = (raw: string): string => {
  const e164 = normalizePhone(raw);
  return e164 ? formatPhoneDisplay(e164) : raw;
};

export function ReturnsTable({
  returns,
  meta,
  isLoading,
  onSelect,
  onApprove,
  onReject,
  onMarkReceived,
  onComplete,
  onPageChange,
}: ReturnsTableProps) {
  const t = useT('returns.list');
  const tDetails = useT('returns.details');
  const tType = useT('returns.type');
  const tReason = useT('returns.reasons');
  const customerName = useCustomerName();

  return (
    <div className="rounded-md border bg-card shadow-sm">
      {isLoading ? (
        <div className="p-8 text-center text-muted-foreground">{t('loading')}</div>
      ) : returns.length === 0 ? (
        <div className="p-8 text-center text-muted-foreground">{t('empty')}</div>
      ) : (
        <div className="divide-y">
          {returns.map(ret => (
            <div
              key={ret.id}
              className="p-6 hover:bg-muted cursor-pointer"
              onClick={() => onSelect(ret)}
            >
              <div className="flex flex-col items-start justify-between gap-4 sm:flex-row">
                <div className="flex-1">
                  <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <span className="font-semibold text-foreground">#{ret.returnNumber}</span>
                    <OrderStatusBadge status={ret.status} family="return" />
                    <Badge variant="outline">{tType(ret.type)}</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground mb-2">
                    <span className="font-medium">{t('orderLabel')}:</span> #{ret.order.orderNumber}{' '}
                    |<span className="font-medium ms-2">{t('customerLabel')}:</span>{' '}
                    {ret.customer ? customerName(ret.customer) : '-'}
                    {ret.customer?.phone ? (
                      <>
                        {' · '}
                        <bdi dir="ltr" className="whitespace-nowrap">
                          {displayPhone(ret.customer.phone)}
                        </bdi>
                      </>
                    ) : null}
                  </p>
                  {ret.reason ? (
                    <p className="text-sm text-muted-foreground">
                      <span className="font-medium">{t('reasonLabel')}:</span>{' '}
                      {returnReason(tReason, ret.reason)}
                    </p>
                  ) : null}
                  <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                    <span>{formatDate(ret.createdAt)}</span>
                    <span>{t('itemCount', { count: ret.items.length })}</span>
                    <span className="font-medium text-foreground">
                      {ret.refund ? formatCurrency(ret.refund.outside + ret.refund.wallet) : '-'}
                    </span>
                  </div>
                  {ret.refund && ret.refund.wallet > 0 && ret.refund.outside > 0 && (
                    <p className="mt-1 text-sm text-muted-foreground">
                      {tDetails('refundSplit', {
                        wallet: formatCurrency(ret.refund.wallet),
                        outside: formatCurrency(ret.refund.outside),
                      })}
                    </p>
                  )}
                </div>
                <div className="flex gap-2">
                  {ret.status === 'pending' && (
                    <>
                      <Button
                        size="sm"
                        onClick={e => {
                          e.stopPropagation();
                          onApprove(ret.id);
                        }}
                      >
                        {t('actions.approve')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={e => {
                          e.stopPropagation();
                          onReject(ret.id);
                        }}
                      >
                        {t('actions.reject')}
                      </Button>
                    </>
                  )}
                  {ret.status === 'approved' && (
                    <Button
                      size="sm"
                      onClick={e => {
                        e.stopPropagation();
                        onMarkReceived(ret.id);
                      }}
                    >
                      {t('actions.markReceived')}
                    </Button>
                  )}
                  {(ret.status === 'received' || ret.status === 'inspecting') && (
                    <Button
                      size="sm"
                      onClick={e => {
                        e.stopPropagation();
                        onComplete(ret.id);
                      }}
                    >
                      {t('actions.completeRefund')}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {meta.totalPages > 1 && (
        <div className="flex items-center justify-between border-t px-6 py-3">
          <p className="text-sm text-muted-foreground">
            {t('pagination', {
              from: (meta.page - 1) * meta.limit + 1,
              to: Math.min(meta.page * meta.limit, meta.total),
              total: meta.total,
            })}
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={meta.page === 1}
              onClick={() => onPageChange(meta.page - 1)}
            >
              {t('previous')}
            </Button>
            <Button
              variant="outline"
              disabled={meta.page === meta.totalPages}
              onClick={() => onPageChange(meta.page + 1)}
            >
              {t('next')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
