'use client';

import { useState } from 'react';
import { apiPost } from '@/lib/api';
import { useToast } from '@/contexts/ToastContext';
import { useLanguage } from '@/contexts/LanguageContext';

interface RefreshPaymentButtonProps {
  storeId: string;
  orderId: string;
  onRefreshed?: () => void;
  disabled?: boolean;
}

/**
 * Manual re-sync of payment status with the provider — ported from the admin
 * RefreshPaymentButton. Use when a webhook didn't fire but the customer says
 * they paid; the endpoint mirrors the webhook's state-transition + fanout.
 */
export function RefreshPaymentButton({
  storeId,
  orderId,
  onRefreshed,
  disabled = false,
}: RefreshPaymentButtonProps) {
  const { t } = useLanguage();
  const ta = t.detail.actions;
  const { notify } = useToast();
  const [busy, setBusy] = useState(false);

  const handleRefresh = async () => {
    setBusy(true);
    try {
      const { data, error } = await apiPost<{
        providerStatus: string;
        paymentStatus: string;
        /** The ORDER's own state after reconciliation (an older API does not send it). */
        orderPaymentStatus?: string;
        /** The provider says paid but less than is due arrived: the order is held unpaid. */
        paymentHeld?: boolean;
        statusChanged: boolean;
      }>(`/api/v1/stores/${storeId}/orders/${orderId}/refresh-payment-status`, {});
      if (error || !data) {
        notify(error?.message || ta.refreshFailed, 'error');
        return;
      }
      // the order's own state, never the provider's word for it (an older API answers only the provider's)
      const orderStatus = data.orderPaymentStatus ?? data.paymentStatus;
      if (data.statusChanged) {
        // no stored code in the sentence (the order page shows the new state)
        notify(ta.paymentUpdatedTo, 'success');
        onRefreshed?.();
      } else if (data.paymentHeld) {
        notify(ta.paymentNoChange.underpaid, 'error');
      } else if (orderStatus === 'paid') {
        notify(ta.paymentNoChange.paid, 'info');
      } else if (orderStatus === 'failed') {
        const ended = data.providerStatus === 'expired' || data.providerStatus === 'cancelled';
        notify(ended ? ta.paymentNoChange.ended : ta.paymentNoChange.failed, 'info');
      } else {
        notify(ta.paymentNoChange.pending, 'info');
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : ta.refreshFailed, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleRefresh}
      disabled={disabled || busy}
      className="inline-flex h-11 min-w-0 flex-1 basis-[8rem] items-center justify-center gap-2 rounded-xl border-2 border-warning bg-warning/5 px-3 text-center text-xs font-semibold leading-tight text-warning-ink active:bg-warning/10 disabled:opacity-60"
    >
      <svg
        className={`h-4 w-4 shrink-0 ${busy ? 'animate-spin' : ''}`}
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        aria-hidden
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
        />
      </svg>
      <span className="min-w-0">{busy ? ta.refreshChecking : ta.refreshPayment}</span>
    </button>
  );
}
