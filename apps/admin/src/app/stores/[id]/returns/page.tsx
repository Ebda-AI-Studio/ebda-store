'use client';

import { useCallback, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { useT } from '@/i18n/useT';
import { AdminLayout } from '../../../../components/AdminLayout';
import {
  RefundMethodModal,
  type DeliveryFeeChoice,
  type RefundOverrides,
} from './_components/RefundMethodModal';

/** The method alone, or the method plus the merchant's per-item refund overrides (B2B 8b) and/or delivery fee choice (D8). */
type RefundChoice =
  | string
  | {
      refundMethod: string;
      refundOverrides?: RefundOverrides;
      deliveryFee?: DeliveryFeeChoice;
      seenAtProvider?: boolean;
    };
import { RejectReasonModal } from './_components/RejectReasonModal';
import { NewReturnModal } from './_components/NewReturnModal';
import { ReturnDetailsDrawer } from './_components/ReturnDetailsDrawer';
import { ReturnStatusFilter } from './_components/ReturnStatusFilter';
import { ReturnsTable } from './_components/ReturnsTable';
import { StatsGrid } from './_components/StatsGrid';
import type { ReturnRecord } from './_components/types';
import { useReturns } from './_hooks/useReturns';
import { Button } from '@/components/ui/Button';
import { useRequireFeature } from '../../../../hooks/useRequireFeature';
import { useFeatures } from '../../../../hooks/useFeatures';
import { ErrorState } from '../../../../components/ErrorState';

type StringResolver = (value: string | null) => void;

export default function ReturnsPage() {
  const { gate } = useRequireFeature('returns');
  // Customer wallet (D1): with it on, "Store credit" lands in the customer's
  // wallet — say so in the picker. Off (every store at launch): unchanged copy.
  const { isEnabled: isFeatureEnabled, isLoading: featuresLoading } = useFeatures();
  const walletEnabled = !featuresLoading && isFeatureEnabled('customer_wallet');

  const params = useParams();
  const storeId = params?.id as string;

  const tPage = useT('returns.page');

  const [selectedReturn, setSelectedReturn] = useState<ReturnRecord | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reasonKind, setReasonKind] = useState<'reject' | 'cancel'>('reject');
  const [refundOpen, setRefundOpen] = useState(false);
  const [newReturnOpen, setNewReturnOpen] = useState(false);
  const [refundReturnId, setRefundReturnId] = useState<string | null>(null);

  // Promise resolvers held in refs so the modal flow can be modeled as an
  // async function in the hook. When the user confirms or cancels, we resolve
  // the pending promise; the hook then proceeds with (or aborts) the API call.
  const rejectResolverRef = useRef<StringResolver | null>(null);
  const refundResolverRef = useRef<((choice: RefundChoice | null) => void) | null>(null);

  const requestRejectReason = useCallback((kind: 'reject' | 'cancel' = 'reject') => {
    setReasonKind(kind);
    setRejectOpen(true);
    // A question this one replaces is answered "no", so its return is not left waiting.
    rejectResolverRef.current?.(null);
    return new Promise<string | null>(resolve => {
      rejectResolverRef.current = resolve;
    });
  }, []);

  const requestRefundMethod = useCallback((returnId: string) => {
    setRefundReturnId(returnId);
    setRefundOpen(true);
    refundResolverRef.current?.(null);
    return new Promise<RefundChoice | null>(resolve => {
      refundResolverRef.current = resolve;
    });
  }, []);

  const handleRejectConfirm = (reason: string) => {
    setRejectOpen(false);
    rejectResolverRef.current?.(reason);
    rejectResolverRef.current = null;
  };

  const handleRejectCancel = () => {
    setRejectOpen(false);
    rejectResolverRef.current?.(null);
    rejectResolverRef.current = null;
  };

  const handleRefundConfirm = (
    method: string,
    refundOverrides?: RefundOverrides,
    deliveryFee?: DeliveryFeeChoice,
    seenAtProvider?: boolean
  ) => {
    setRefundOpen(false);
    refundResolverRef.current?.(
      refundOverrides || deliveryFee || seenAtProvider
        ? {
            refundMethod: method,
            ...(refundOverrides ? { refundOverrides } : {}),
            ...(deliveryFee ? { deliveryFee } : {}),
            ...(seenAtProvider ? { seenAtProvider } : {}),
          }
        : method
    );
    refundResolverRef.current = null;
  };

  const handleRefundCancel = () => {
    setRefundOpen(false);
    refundResolverRef.current?.(null);
    refundResolverRef.current = null;
  };

  const {
    returns,
    stats,
    statsError,
    fetchStats,
    isLoading,
    loadError,
    filter,
    meta,
    approve,
    reject,
    cancel,
    markReceived,
    complete,
    changeFilter,
    setPage,
    refresh,
  } = useReturns({
    storeId,
    requestRejectReason,
    requestRefundMethod,
  });

  const closeDetails = () => setShowDetails(false);

  const handleApprove = async (id: string) => {
    const ok = await approve(id);
    if (ok) closeDetails();
  };

  const handleReject = async (id: string) => {
    const ok = await reject(id);
    if (ok) closeDetails();
  };

  const handleCancel = async (id: string) => {
    const ok = await cancel(id);
    if (ok) closeDetails();
  };

  const handleMarkReceived = async (id: string) => {
    const ok = await markReceived(id);
    if (ok) closeDetails();
  };

  const handleComplete = async (id: string) => {
    const ok = await complete(id);
    if (ok) closeDetails();
  };

  if (gate) return gate;

  return (
    <AdminLayout title={tPage('title')} subtitle={tPage('subtitle')}>
      <div className="mb-4 flex justify-end">
        <Button type="button" onClick={() => setNewReturnOpen(true)}>
          {tPage('newReturn')}
        </Button>
      </div>

      {/* When the list failed too, its error below says it, and its retry reads the figures again. */}
      {statsError !== null && loadError === null && (
        <ErrorState compact message={statsError} onRetry={() => void fetchStats()} />
      )}
      <StatsGrid stats={stats} />

      <ReturnStatusFilter value={filter} onChange={changeFilter} />

      {loadError !== null ? (
        <ErrorState message={loadError} onRetry={refresh} />
      ) : (
        <ReturnsTable
          returns={returns}
          meta={meta}
          isLoading={isLoading}
          onSelect={ret => {
            setSelectedReturn(ret);
            setShowDetails(true);
          }}
          onApprove={handleApprove}
          onReject={handleReject}
          onMarkReceived={handleMarkReceived}
          onComplete={handleComplete}
          onPageChange={setPage}
        />
      )}

      <ReturnDetailsDrawer
        record={selectedReturn}
        open={showDetails}
        storeId={storeId}
        onClose={closeDetails}
        onApprove={handleApprove}
        onReject={handleReject}
        onCancel={handleCancel}
        onMarkReceived={handleMarkReceived}
        onComplete={handleComplete}
      />

      <NewReturnModal
        open={newReturnOpen}
        storeId={storeId}
        onClose={() => setNewReturnOpen(false)}
        onCreated={refresh}
      />

      <RejectReasonModal
        open={rejectOpen}
        kind={reasonKind}
        onConfirm={handleRejectConfirm}
        onClose={handleRejectCancel}
      />

      <RefundMethodModal
        open={refundOpen}
        storeId={storeId}
        returnId={refundReturnId}
        onConfirm={handleRefundConfirm}
        onClose={handleRefundCancel}
        walletEnabled={walletEnabled}
        guestReturn={returns.find(r => r.id === refundReturnId)?.customer?.isGuest === true}
        returnReason={returns.find(r => r.id === refundReturnId)?.reason}
      />
    </AdminLayout>
  );
}
