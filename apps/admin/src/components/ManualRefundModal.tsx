'use client';

import { useEffect, useId, useState } from 'react';
import { Modal } from '@ebda/ui';
import { minorToDecimalString } from '@ebda/shared';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { useInlineFormGuard } from '@/hooks/useInlineFormGuard';
import { apiRequest } from '../lib/api';
import { useOrderRefundQuote } from './refund/useOrderRefundQuote';
import { RefundConfirmTick } from './refund/RefundConfirmTick';
import { RefundAmountField, readRefundAmount } from './refund/RefundAmountField';
import { currencyLabel } from '@/lib/format';
import {
  MANUAL_REFUND_METHODS,
  manualRefundDescriptionKey,
  partRefundMethod,
  type ManualRefundInput,
  type ManualRefundMethod,
} from '../app/stores/[id]/orders/_components/manualRefundCopy';

interface ManualRefundModalProps {
  open: boolean;
  /** The order's current status — picks the description copy (issue 2140). */
  orderStatus: string | null | undefined;
  storeId: string;
  orderId: string | null;
  currency: string;
  /**
   * Records the whole refund. Resolves to null on success (the modal closes) or to the message to
   * show inside the dialog (a 403 for staff, a 409 REFUND_NOT_RECORDED, ...).
   */
  onConfirm: (input: ManualRefundInput) => Promise<string | null>;
  /** A smaller amount was recorded (REFUND-FIXES-1222): re-read the order. */
  onPartRecorded?: () => void;
  onClose: () => void;
}

/**
 * "Refunded" status confirm. It records a refund the merchant has ALREADY paid out, so it asks
 * how they paid it (and an optional reference) and says plainly that no money is sent.
 */
export function ManualRefundModal({
  open,
  orderStatus,
  storeId,
  orderId,
  currency,
  onConfirm,
  onPartRecorded,
  onClose,
}: ManualRefundModalProps) {
  const t = useT('orders.list.confirm');
  const tAmount = useT('orders.detail.refundAmount');
  const methodId = useId();
  const refId = useId();
  const [method, setMethod] = useState<ManualRefundMethod>('cash');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [amountText, setAmountText] = useState<string | null>(null);
  // one key per dialog open: a retry of this record answers the first result
  const [attemptKey, setAttemptKey] = useState(() => crypto.randomUUID());
  // a cancelled order has nothing to record in part: its own money and stock were already reversed
  const { quote } = useOrderRefundQuote(
    storeId,
    open && orderStatus !== 'cancelled' ? orderId : null,
    null
  );
  const cap = quote && quote.refundable > 0 ? quote.refundable : null;
  const amount = cap === null ? null : readRefundAmount(amountText, cap);
  const part = amount?.lowered === true;
  // REFUND-AMOUNT-CONFIRM-1223: the tick is for this very figure and way of paying back
  const confirmFor = part ? `${amount!.minor}|${method}` : null;
  const [ticked, setTicked] = useState<string | null>(null);
  if (ticked !== null && ticked !== confirmFor) setTicked(null);
  const unconfirmed = confirmFor !== null && ticked !== confirmFor;

  // typed text is not lost to a stray link or Back; a new opening starts a new comparison
  useInlineFormGuard(open, { method, reference, amountText }, attemptKey);

  useEffect(() => {
    if (open) {
      setMethod('cash');
      setReference('');
      setError(null);
      setAmountText(null);
      setTicked(null);
      setAttemptKey(crypto.randomUUID());
    }
  }, [open]);

  const recordPart = async (minor: number) => {
    const { data, error: apiError } = await apiRequest<{ refundAmount: number }>(
      `/api/v1/stores/${storeId}/orders/${orderId}/partial-refund`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': attemptKey },
        body: JSON.stringify({
          items: [],
          amount: minor,
          confirmAmount: minor,
          refundMethod: partRefundMethod(method),
          reason: reference.trim() || tAmount('defaultReason'),
        }),
      }
    );
    if (apiError || !data) return apiError?.message || t('refundFailed');
    onPartRecorded?.();
    // one key per window: a press after a lost answer gets the FIRST record back, whatever was typed since
    return data.refundAmount === minor
      ? null
      : tAmount('already', {
          amount: minorToDecimalString(data.refundAmount),
          currency: currencyLabel(currency),
        });
  };

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const message = part
        ? await recordPart(amount!.minor)
        : await onConfirm({ method, reference });
      if (message) setError(message);
      else onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const field =
    'mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground';

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title={part ? tAmount('defaultReason') : t('manualRefundTitle')}
      size="sm"
    >
      <p className="text-sm text-muted-foreground">
        {part ? tAmount('loweredHand') : t(manualRefundDescriptionKey(orderStatus))}
      </p>
      {/* a partial / per-line refund (with restock, and for guest orders too) lives in the order page's menu, not here */}
      <p className="mt-2 text-sm text-muted-foreground">{t('manualRefundPartialHint')}</p>

      {cap !== null && (
        <RefundAmountField
          cap={cap}
          currency={currency}
          text={amountText}
          onChange={setAmountText}
          disabled={submitting}
        />
      )}

      <div className="mt-4 space-y-3">
        <div>
          <label htmlFor={methodId} className="text-sm font-medium text-foreground">
            {t('refundMethodLabel')}
          </label>
          <select
            id={methodId}
            value={method}
            onChange={e => setMethod(e.target.value as ManualRefundMethod)}
            disabled={submitting}
            className={field}
          >
            {MANUAL_REFUND_METHODS.map(m => (
              <option key={m} value={m}>
                {t(`refundMethods.${m}`)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={refId} className="text-sm font-medium text-foreground">
            {t('refundReferenceLabel')}
          </label>
          <input
            id={refId}
            type="text"
            value={reference}
            maxLength={120}
            onChange={e => setReference(e.target.value)}
            placeholder={t('refundReferencePlaceholder')}
            disabled={submitting}
            className={field}
          />
        </div>
      </div>

      {part && (
        <RefundConfirmTick
          label={tAmount('confirmFigure', {
            amount: minorToDecimalString(amount!.minor),
            currency: currencyLabel(currency),
          })}
          checked={!unconfirmed}
          onChange={on => setTicked(on ? confirmFor : null)}
          disabled={submitting}
        />
      )}

      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive-ink">
          {error}
        </p>
      )}

      <div className="mt-6 flex justify-end gap-3">
        <Button variant="outline" onClick={onClose} disabled={submitting}>
          {t('cancel')}
        </Button>
        <Button
          variant="destructive"
          onClick={submit}
          disabled={submitting || amount?.invalid === true || unconfirmed}
          isLoading={submitting}
        >
          {t('confirm')}
        </Button>
      </div>
    </Modal>
  );
}
