'use client';

import { adminSecurityUrl, isMfaEnrollmentRequired } from '@/lib/mfa-enrollment';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { apiGet, apiPost, apiPut } from '@/lib/api';
import { PAYMENT_CHANGED_MESSAGE, codVoidedArabic } from '@ebda/shared';
import { statusUpdateSchema, type OrderDetail } from '@/lib/orders';
import { useStore } from '@/contexts/StoreContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/contexts/ToastContext';
import { can } from '@/lib/permissions';
import { ManualRefundDialog, type ManualRefundInput } from './_components/ManualRefundDialog';
import { CancelOrderDialog } from './_components/CancelOrderDialog';
import { OrderDocuments } from './_components/OrderDocuments';
import { AlertsOffLine } from '@/components/AlertsOffLine';
import { StatusBadge } from '@/components/StatusBadge';
import { formatDateTime } from '@/lib/format';
import { DeliveryCard } from './_components/DeliveryCard';
import { PaymentCard } from './_components/PaymentCard';
import { CustomerCard } from './_components/CustomerCard';
import { ItemsCard } from './_components/ItemsCard';
import { SummaryCard } from './_components/SummaryCard';
import { NotesCard } from './_components/NotesCard';
import { OrderTimeline } from './_components/OrderTimeline';
import { ActionFooter } from './_components/ActionFooter';
import type { HandPaymentMethod } from './_components/MarkPaidChoice';

export default function OrderDetailPage() {
  const params = useParams();
  const search = useSearchParams();
  const orderId = params?.orderId as string;
  // Store id comes from the ?store= query param set by the list links; fall
  // back to the currently selected store.
  const { selectedStoreId } = useStore();
  const storeId = search?.get('store') || selectedStoreId || '';
  const { t, locale } = useLanguage();
  const { user } = useAuth();
  const { notify } = useToast();

  const canManage = can(user, 'orders:manage');
  const canRefund = can(user, 'orders:refund');

  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [confirmRefundOpen, setConfirmRefundOpen] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);

  const fetchOrder = useCallback(async () => {
    if (!storeId || !orderId) return;
    setIsLoading(true);
    setError(null);
    setMfaRequired(false);
    try {
      const { data, error: apiError } = await apiGet<{ order: OrderDetail }>(
        `/api/v1/stores/${storeId}/orders/${orderId}`
      );
      if (apiError) {
        // An unenrolled staff member is refused 403 MFA_ENROLLMENT_REQUIRED: say so (ar+en, with the enrol link), never "not found".
        const mfa = isMfaEnrollmentRequired(apiError);
        setMfaRequired(mfa);
        setError(mfa ? t.orders.mfaRequired : apiError.message || t.detail.notFound);
      } else if (data?.order) {
        setOrder(data.order);
      } else {
        setError(t.detail.notFound);
      }
    } catch {
      setError(t.detail.notFound);
    } finally {
      setIsLoading(false);
    }
  }, [storeId, orderId, t.detail.notFound, t.orders.mfaRequired]);

  useEffect(() => {
    fetchOrder();
  }, [fetchOrder]);

  // Choosing "Refunded" only RECORDS a refund: no money moves (that is
  // "Refund via provider"). Confirm first — the footer offers it as the
  // primary action on a paid, cancelled order (#1936).
  const requestStatusChange = (newStatus: string) => {
    if (newStatus === 'refunded') {
      if (canRefund) setConfirmRefundOpen(true);
    } else if (newStatus === 'cancelled') {
      // a cancelled order cannot be brought back: ask first
      setConfirmCancelOpen(true);
    } else void handleStatusChange(newStatus);
  };

  const handleStatusChange = async (newStatus: string) => {
    if (!order) return;
    // Defence in depth — the API Zod-validates server-side regardless.
    const parsed = statusUpdateSchema.safeParse({ status: newStatus });
    if (!parsed.success) return;

    setIsUpdating(true);
    try {
      const { error: apiError } = await apiPut(
        `/api/v1/stores/${storeId}/orders/${order.id}/status`,
        parsed.data
      );
      if (apiError) {
        notify(
          isMfaEnrollmentRequired(apiError)
            ? t.orders.mfaRequired
            : apiError.message || t.orders.error,
          'error'
        );
      } else {
        notify(t.detail.statusUpdated, 'success');
        await fetchOrder();
      }
    } catch {
      notify(t.orders.error, 'error');
    } finally {
      setIsUpdating(false);
    }
  };

  // Records a refund the merchant already paid out. Resolves to null on success, or the API's
  // message (403 for staff, 409 REFUND_NOT_RECORDED) for the dialog to show.
  const handleManualRefund = async (input: ManualRefundInput): Promise<string | null> => {
    if (!order) return null;
    const parsed = statusUpdateSchema.safeParse({
      status: 'refunded',
      refundRecorded: true,
      refundMethod: input.method,
      ...(input.reference.trim() ? { refundReference: input.reference.trim() } : {}),
    });
    if (!parsed.success) return t.detail.actions.manualRefundFailed;
    setIsUpdating(true);
    try {
      const { error: apiError } = await apiPut(
        `/api/v1/stores/${storeId}/orders/${order.id}/status`,
        parsed.data
      );
      if (apiError)
        return isMfaEnrollmentRequired(apiError)
          ? t.orders.mfaRequired
          : apiError.message || t.detail.actions.manualRefundFailed;
      notify(t.detail.statusUpdated, 'success');
      await fetchOrder();
      return null;
    } catch {
      return t.detail.actions.manualRefundFailed;
    } finally {
      setIsUpdating(false);
    }
  };

  const handleMarkPaid = async (paymentMethod?: HandPaymentMethod) => {
    if (!order) return;
    setIsUpdating(true);
    try {
      const { error: apiError } = await apiPost(
        `/api/v1/stores/${storeId}/orders/${order.id}/mark-paid`,
        paymentMethod ? { paymentMethod } : {}
      );
      if (apiError) {
        notify(
          isMfaEnrollmentRequired(apiError)
            ? t.orders.mfaRequired
            : apiError.code === 'COD_ORDER_VOIDED' && locale === 'ar'
              ? codVoidedArabic(apiError.message)
              : apiError.code === 'PAYMENT_CHANGED' && locale === 'ar'
                ? PAYMENT_CHANGED_MESSAGE.messageAr
                : apiError.message || t.orders.error,
          'error'
        );
      } else {
        notify(t.detail.paidMarked, 'success');
        // mark-paid also advances status (pending → confirmed); refetch so
        // local state matches the server's transitioned status.
        await fetchOrder();
      }
    } catch {
      notify(t.orders.error, 'error');
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <div className="min-h-dvh pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)]">
      <header
        className="sticky top-0 z-30 border-b border-border bg-background/90 backdrop-blur"
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
      >
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 pb-2 pt-2">
          <Link
            href="/orders"
            aria-label={t.detail.back}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-muted text-foreground active:bg-muted/60"
          >
            <span className={locale === 'ar' ? 'inline-block rotate-180' : 'inline-block'}>‹</span>
          </Link>
          <h1 className="truncate text-base font-bold text-foreground">
            {order?.orderNumber ?? '…'}
          </h1>
        </div>
      </header>
      <AlertsOffLine />

      <main className="mx-auto max-w-2xl space-y-4 px-4 pt-4">
        {isLoading && (
          <div className="space-y-3">
            {[0, 1, 2].map(i => (
              <div
                key={i}
                className="h-32 animate-pulse rounded-2xl border border-border bg-card"
              />
            ))}
          </div>
        )}

        {error && !isLoading && (
          <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-6 text-center text-sm text-destructive-ink">
            <p>{error}</p>
            {mfaRequired ? (
              <a
                href={adminSecurityUrl()}
                className="mt-4 inline-flex h-11 min-w-[44px] items-center rounded-full border border-destructive/30 px-5 text-sm font-semibold text-destructive-ink active:bg-destructive/10"
              >
                {t.orders.mfaAction}
              </a>
            ) : (
              <button
                type="button"
                onClick={fetchOrder}
                className="mt-4 inline-flex h-11 min-w-[44px] items-center rounded-full border border-destructive/30 px-5 text-sm font-semibold text-destructive-ink active:bg-destructive/10"
              >
                {t.orders.retry}
              </button>
            )}
          </div>
        )}

        {order && !isLoading && (
          <>
            <div className="flex items-center justify-between">
              <StatusBadge status={order.status} />
              <span className="text-xs text-muted-foreground">
                {formatDateTime(order.createdAt, locale)}
              </span>
            </div>

            {/* Same sections the admin shows — single-column for the mobile PWA. */}
            <DeliveryCard order={order} />
            <PaymentCard order={order} />
            <CustomerCard order={order} />
            <ItemsCard order={order} previewLimit={5} />
            <SummaryCard order={order} />
            <NotesCard order={order} />
            <OrderDocuments storeId={storeId} orderId={orderId} />
            <OrderTimeline storeId={storeId} orderId={orderId} />

            {canManage ? (
              <ActionFooter
                order={order}
                storeId={storeId}
                isUpdating={isUpdating}
                canRefund={canRefund}
                hideMarkPaid={user?.role === 'super_admin'}
                onStatusChange={requestStatusChange}
                onMarkPaid={handleMarkPaid}
                onRefetch={fetchOrder}
              />
            ) : (
              <p className="py-2 text-center text-xs text-muted-foreground">{t.detail.readOnly}</p>
            )}
          </>
        )}
      </main>

      <CancelOrderDialog
        open={confirmCancelOpen}
        number={order?.orderNumber ?? ''}
        onConfirm={() => {
          setConfirmCancelOpen(false);
          void handleStatusChange('cancelled');
        }}
        onClose={() => setConfirmCancelOpen(false)}
      />
      <ManualRefundDialog
        open={confirmRefundOpen}
        storeId={storeId}
        orderId={orderId}
        currency={order?.currency}
        cancelled={order?.status === 'cancelled'}
        onPartRecorded={() => {
          notify(t.detail.statusUpdated, 'success');
          void fetchOrder();
        }}
        onConfirm={handleManualRefund}
        onClose={() => setConfirmRefundOpen(false)}
      />
    </div>
  );
}
