'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { formatDateTime } from './_components/format';
import { isOrderId } from '@/lib/order-id';
import { notFound, useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useToast } from '@ebda/ui';
import { ErrorState } from '@/components/ErrorState';
import { AdminLayout } from '../../../../../components/AdminLayout';
import { OrderStatusBadge } from '../../../../../components/OrderStatusBadge';
import { apiGet, apiPut, apiPost } from '../../../../../lib/api';
import { useAuth } from '../../../../../lib/auth';
import { useT } from '@/i18n/useT';
import { useLocale } from 'next-intl';
import { ConfirmActionModal } from '../../../../../components/ConfirmActionModal';
import { DeliveryCard } from './_components/DeliveryCard';
import { PaymentCard } from './_components/PaymentCard';
import { SummaryCard } from './_components/SummaryCard';
import { ItemsCard } from './_components/ItemsCard';
import { WarehouseCard } from './_components/WarehouseCard';
import { PlatformCard } from './_components/PlatformCard';
import { CustomerCard } from './_components/CustomerCard';
import { NotesCard } from './_components/NotesCard';
import { ShipmentCard } from './_components/ShipmentCard';
import { ActionFooter } from './_components/ActionFooter';
import { OrderInstapayPanel } from './_components/OrderInstapayPanel';
import { OrderLifecycleTimeline } from '../../../../../components/order-timeline/OrderLifecycleTimeline';
import type { OrderDetail } from './_components/types';
import { manualRefundBody, type ManualRefundInput } from '../_components/manualRefundCopy';
import { ManualRefundModal } from '../../../../../components/ManualRefundModal';
import { OrderDocumentsCard } from './_components/OrderDocumentsCard';
import { BackorderPaybackCard } from './_components/BackorderPaybackCard';
import { OrderCodRiskCard } from './_components/OrderCodRiskCard';
import { OrderEtaCard } from './_components/OrderEtaCard';
import { ReceiptPendingNotice } from './_components/ReceiptPendingNotice';
import { useFeatures } from '@/hooks/useFeatures';
import { useConfirm } from '@/hooks/useConfirm';
import { ArrowStart } from '@/components/ArrowStart';

import { Button, buttonVariants } from '@/components/ui/Button';

/** A shipment in one of these is over: nothing is left with the courier to cancel. */
const PARCEL_FINISHED = ['cancelled', 'creation_failed', 'delivered', 'returned'];
export default function OrderDetailPage() {
  const params = useParams();
  const router = useRouter();
  // `router` is read through a ref: a fresh object per render must not re-create fetchOrder (refetch loop).
  const routerRef = useRef(router);
  routerRef.current = router;
  const storeId = params?.id as string;
  const orderId = params?.orderId as string;
  // STORE-QA-33: a guessed sub-path is not an order id.
  if (!isOrderId(orderId)) notFound();
  const { isEnabled, isLoading: featuresLoading } = useFeatures();
  const t = useT('orders.detail');
  const tList = useT('orders.list');
  const locale = useLocale();
  const { success: toastSuccess, error: toastError } = useToast();
  const { user } = useAuth();
  const askConfirm = useConfirm();

  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [confirmMarkPaidOpen, setConfirmMarkPaidOpen] = useState(false);
  // only asked for an order with no payment row; never preselected
  const [handMethod, setHandMethod] = useState<'cash' | 'instapay' | 'bank_transfer' | null>(null);
  const askHowPaid = !order?.payments?.length;
  const [confirmRefundOpen, setConfirmRefundOpen] = useState(false);
  const [confirmInstapayOpen, setConfirmInstapayOpen] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const fetchOrder = useCallback(async () => {
    if (!storeId || !orderId) return;
    setIsLoading(true);
    setError(null);
    setRefreshError(null);
    try {
      const { data, error: apiError } = await apiGet<{ order: OrderDetail }>(
        `/api/v1/stores/${storeId}/orders/${orderId}`
      );
      if (apiError) {
        setError(apiError.message || t('errors.fetchFailed'));
      } else if (data?.order) {
        setOrder(data.order);
        // Opened by order NUMBER (the printed one): swap the URL to the canonical id so every later
        // action (status, refund, invoice) addresses the order by id.
        if (data.order.id && data.order.id !== orderId && data.order.orderNumber === orderId) {
          routerRef.current.replace(`/stores/${storeId}/orders/${data.order.id}`);
        }
      }
    } catch {
      setError(t('errors.fetchFailed'));
    } finally {
      setIsLoading(false);
    }
  }, [storeId, orderId, t]);

  useEffect(() => {
    fetchOrder();
  }, [fetchOrder]);

  // Re-read the order without the full-page loading state. A status write has server-side effects the
  // client cannot guess (cash on delivery becomes paid on delivery, stock, refund fields), so every
  // status write re-syncs the whole order instead of patching `status` locally.
  const refreshOrder = useCallback(async () => {
    if (!storeId || !orderId) return;
    try {
      const { data, error: rereadFailed } = await apiGet<{ order: OrderDetail }>(
        `/api/v1/stores/${storeId}/orders/${orderId}`
      );
      setRefreshError(rereadFailed ? rereadFailed.message : null);
      if (data?.order) setOrder(data.order);
    } catch {
      /* keep the optimistic row; the merchant can reload */
    }
  }, [storeId, orderId]);

  // Choosing "Refunded" only RECORDS a refund: no money moves (that is
  // "Refund via provider"). Confirm first, the same as the order list (#762) —
  // the footer offers it as the primary action on a paid, cancelled order.
  // refunds are the store's own owner's (not staff, not a platform super-admin: the API answers FORBIDDEN)
  const canRefund = !!user && user.role !== 'staff' && user.role !== 'super_admin';
  const requestStatusChange = (newStatus: string) => {
    if (newStatus === 'refunded') {
      if (canRefund) setConfirmRefundOpen(true);
    } else if (newStatus === 'cancelled') {
      // Cancel sat one tap from the primary with no question asked (UX:O-3): name the order, then act.
      void (async () => {
        // A parcel that is booked and not finished is still with the courier: say so before the merchant confirms.
        const { data: ship, error: shipError } = await apiGet<{
          shipment: { status: string; carrier: string; carrierName: string | null } | null;
        }>(`/api/v1/stores/${storeId}/orders/${orderId}/shipment`);
        const live =
          ship?.shipment && !PARCEL_FINISHED.includes(ship.shipment.status) ? ship.shipment : null;
        // not being able to look is never read as "no parcel"
        const unchecked = !ship || !!shipError;
        const ok = await askConfirm({
          object: t('cancelDialog.object', { number: order?.orderNumber ?? '' }),
          consequence: live
            ? `${t('cancelDialog.consequence')} ${t('cancelDialog.parcelStillOut', {
                carrier: live.carrierName || live.carrier,
              })}`
            : unchecked
              ? `${t('cancelDialog.consequence')} ${t('cancelDialog.parcelUnchecked')}`
              : t('cancelDialog.consequence'),
          confirmLabel: t('cancelDialog.confirmLabel'),
          cancelLabel: t('cancelDialog.keepLabel'),
        });
        if (ok) await handleStatusChange(newStatus);
      })();
    } else void handleStatusChange(newStatus);
  };

  const handleStatusChange = async (newStatus: string) => {
    if (!order) return;
    setIsUpdating(true);
    try {
      const { error: apiError } = await apiPut(
        `/api/v1/stores/${storeId}/orders/${order.id}/status`,
        { status: newStatus }
      );
      if (apiError) {
        toastError(t('errors.statusUpdateFailed'), apiError.message ?? '');
      } else {
        setOrder(o => (o ? { ...o, status: newStatus } : o));
        await refreshOrder();
        // QA-D6: name the new status (same toast the orders list shows) so the change is unmistakable.
        toastSuccess(
          tList('toast.statusUpdatedTitle'),
          tList('toast.statusUpdatedDescription', { status: tList(`status.${newStatus}`) })
        );
      }
    } catch {
      toastError(t('errors.statusUpdateFailed'));
    } finally {
      setIsUpdating(false);
    }
  };

  // Records a refund the merchant has already paid out. Resolves to null on success, or the API's
  // message (403 for staff, 409 REFUND_NOT_RECORDED) for the dialog to show.
  const handleManualRefund = async (input: ManualRefundInput) => {
    if (!order) return null;
    setIsUpdating(true);
    try {
      const { error: apiError } = await apiPut(
        `/api/v1/stores/${storeId}/orders/${order.id}/status`,
        manualRefundBody(input)
      );
      if (apiError) return apiError.message || t('errors.statusUpdateFailed');
      toastSuccess(t('toast.statusUpdated'));
      await fetchOrder();
      return null;
    } catch {
      return t('errors.statusUpdateFailed');
    } finally {
      setIsUpdating(false);
    }
  };

  const handleMarkPaid = async () => {
    if (!order) return;
    setIsUpdating(true);
    try {
      const { error: apiError } = await apiPost(
        `/api/v1/stores/${storeId}/orders/${order.id}/mark-paid`,
        askHowPaid ? { paymentMethod: handMethod } : {}
      );
      if (apiError) {
        toastError(
          tList('errors.markPaid'),
          apiError.code === 'COD_NO_PENDING_PAYMENT'
            ? tList('errors.markPaidNoPendingCod')
            : (apiError.message ?? '')
        );
      } else {
        toastSuccess(tList('toast.markedPaidTitle'));
        // The mark-paid endpoint also advances `status` (pending →
        // confirmed) when the order was unpaid. If we just patched
        // paymentStatus locally and left `status` stale, the next
        // "Processed" tap re-sent status: pending and the API errored
        // with "Cannot transition from confirmed to confirmed". Refetch
        // so local state matches the server's transitioned status too.
        await fetchOrder();
      }
    } catch {
      toastError(tList('errors.markPaid'));
    } finally {
      setIsUpdating(false);
      setConfirmMarkPaidOpen(false);
      setHandMethod(null);
    }
  };

  // InstaPay: the merchant saw the transfer. The endpoint is idempotent (a second
  // tap answers changed:false) and refuses an order whose window expired.
  const handleConfirmInstapay = async () => {
    if (!order) return;
    setIsUpdating(true);
    try {
      const { data, error: apiError } = await apiPost<{ changed: boolean }>(
        `/api/v1/stores/${storeId}/orders/${order.id}/confirm-instapay`,
        {}
      );
      if (apiError) {
        toastError(tList('errors.confirmInstapay'), apiError.message ?? '');
      } else {
        toastSuccess(
          data?.changed === false
            ? tList('toast.instapayAlready')
            : tList('toast.instapayConfirmed')
        );
      }
      await fetchOrder();
    } catch {
      toastError(tList('errors.confirmInstapay'));
    } finally {
      setIsUpdating(false);
      setConfirmInstapayOpen(false);
    }
  };

  const openInvoice = () => {
    router.push(`/stores/${storeId}/orders/${orderId}/invoice`);
  };

  return (
    <AdminLayout
      mode="store_admin"
      storeId={storeId}
      title={order?.orderNumber ?? (error ? t('loadErrorTitle') : t('loading'))}
      subtitle={tList('title')}
    >
      <div className="mx-auto page-full px-4 pb-24 pt-4 sm:px-6 sm:pb-6">
        {refreshError !== null && (
          <ErrorState compact message={refreshError} onRetry={() => void refreshOrder()} />
        )}
        {/* Header strip */}
        <div className="flex items-center justify-between mb-5">
          <Link
            href={`/stores/${storeId}/orders`}
            className={buttonVariants({
              variant: 'secondary',
              size: 'icon',
              className: 'justify-center',
            })}
            aria-label={t('back')}
          >
            <ArrowStart className="h-5 w-5" />
          </Link>
          <h1 className="text-lg font-bold text-foreground">{order?.orderNumber ?? '…'}</h1>
          {/* Invoice lives in the "..." menu at the bottom (one place per action). */}
          <span className="h-11 w-11" aria-hidden="true" />
        </div>

        {isLoading && (
          <div className="rounded-lg border border-border bg-card p-8 text-center text-sm text-muted-foreground">
            {t('loading')}
          </div>
        )}

        {error && !isLoading && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-6 text-center">
            <p className="text-sm text-destructive-ink">{error}</p>
            <Button
              type="button"
              onClick={fetchOrder}
              variant="outline"
              className="mt-3 justify-center text-destructive-ink"
            >
              {tList('errors.retry')}
            </Button>
          </div>
        )}

        {order && !isLoading && (
          <>
            {/* Status pill row */}
            <div className="mb-5 flex items-center justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <OrderStatusBadge status={order.status} />
                {order.nothingLeftToRefund && !['refunded', 'cancelled'].includes(order.status) && (
                  <OrderStatusBadge
                    status="returned_in_full"
                    family="orderReturn"
                    label={t('returnedInFull')}
                  />
                )}
                {order.source === 'agent' && (
                  // Reuses OrderStatusBadge's colorMap override (same
                  // pattern the returns/shipments/notifications surfaces
                  // use) rather than inventing a new chip style —
                  // every-data-needs-a-UI surface for Order.source.
                  <OrderStatusBadge status="agent" label={t('agent')} family="orderSource" />
                )}
              </div>
              <span className="text-xs text-muted-foreground">
                {formatDateTime(order.createdAt, locale)}
              </span>
            </div>

            <ReceiptPendingNotice storeId={storeId} order={order} />

            {/* Reading order (UX:O-3): status + next action (above and in the footer), items + totals, who and
                where to, then payment, shipment, notes, documents. Two columns on desktop keep that order
                when stacked on a phone. */}
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
              <div className="min-w-0 space-y-4">
                <ItemsCard order={order} previewLimit={5} />
                <WarehouseCard order={order} />
                <SummaryCard order={order} />
                <CustomerCard order={order} />
                <DeliveryCard order={order} locale={locale} />
              </div>
              <div className="min-w-0 space-y-4">
                <PaymentCard order={order} userRole={user?.role} />
                {/* The server keeps super_admin out of a store's order workflow: asking would only ever be refused. */}
                {user && user.role !== 'super_admin' && (
                  <BackorderPaybackCard
                    storeId={storeId}
                    orderId={order.id}
                    currency={order.currency}
                    canRefund={canRefund}
                    onRecorded={fetchOrder}
                    refreshKey={`${order.status}:${order.paymentStatus}`}
                  />
                )}
                <OrderInstapayPanel
                  order={order}
                  storeId={storeId}
                  userRole={user?.role}
                  isUpdating={isUpdating}
                  onApprove={() => setConfirmInstapayOpen(true)}
                  onChanged={fetchOrder}
                />
                <ShipmentCard
                  storeId={storeId}
                  orderId={orderId}
                  onChanged={fetchOrder}
                  courierHints={!featuresLoading && isEnabled('customer_intelligence')}
                />
                <NotesCard order={order} />
                <OrderDocumentsCard storeId={storeId} orderId={orderId} />
                {!featuresLoading && isEnabled('customer_intelligence') ? (
                  <OrderCodRiskCard storeId={storeId} orderId={orderId} />
                ) : null}
                {!featuresLoading && isEnabled('eta_ereceipt') ? (
                  <OrderEtaCard storeId={storeId} orderId={orderId} />
                ) : null}
                <PlatformCard order={order} />
              </div>
            </div>

            <OrderLifecycleTimeline storeId={storeId} orderId={orderId} />

            <ActionFooter
              order={order}
              storeId={storeId}
              isUpdating={isUpdating}
              canRefund={canRefund}
              onStatusChange={requestStatusChange}
              onMarkPaid={() => setConfirmMarkPaidOpen(true)}
              onConfirmInstapay={() => setConfirmInstapayOpen(true)}
              onPrintInvoice={openInvoice}
              onPaymentRefreshed={fetchOrder}
              userRole={user?.role}
            />
          </>
        )}

        <ConfirmActionModal
          open={confirmMarkPaidOpen}
          title={tList('confirm.markPaidTitle')}
          description={tList(
            askHowPaid ? 'confirm.howPaidDescription' : 'confirm.markPaidDescription'
          )}
          confirmLabel={tList('confirm.markPaidLabel')}
          cancelLabel={tList('confirm.cancel')}
          confirmDisabled={askHowPaid && !handMethod}
          onConfirm={handleMarkPaid}
          onClose={() => {
            setConfirmMarkPaidOpen(false);
            setHandMethod(null);
          }}
        >
          {askHowPaid && (
            <fieldset className="mt-4">
              <legend className="text-sm font-semibold">{tList('confirm.howPaid')}</legend>
              {(
                [
                  ['cash', 'confirm.paidCash'],
                  ['instapay', 'confirm.paidInstapay'],
                  ['bank_transfer', 'confirm.paidBankTransfer'],
                ] as const
              ).map(([value, key]) => (
                <label key={value} className="flex min-h-11 items-center gap-3 text-sm">
                  <input
                    type="radio"
                    name="hand-payment-method"
                    value={value}
                    checked={handMethod === value}
                    onChange={() => setHandMethod(value)}
                  />
                  {tList(key)}
                </label>
              ))}
            </fieldset>
          )}
        </ConfirmActionModal>

        <ConfirmActionModal
          open={confirmInstapayOpen}
          title={tList('confirm.instapayTitle')}
          description={tList('confirm.instapayDescription')}
          confirmLabel={tList('confirm.instapayLabel')}
          cancelLabel={tList('confirm.cancel')}
          isLoading={isUpdating}
          onConfirm={handleConfirmInstapay}
          onClose={() => setConfirmInstapayOpen(false)}
        />

        <ManualRefundModal
          open={confirmRefundOpen}
          orderStatus={order?.status}
          storeId={storeId}
          orderId={order?.id ?? null}
          currency={order?.currency ?? ''}
          onPartRecorded={() => void fetchOrder()}
          onConfirm={handleManualRefund}
          onClose={() => setConfirmRefundOpen(false)}
        />
      </div>
    </AdminLayout>
  );
}
