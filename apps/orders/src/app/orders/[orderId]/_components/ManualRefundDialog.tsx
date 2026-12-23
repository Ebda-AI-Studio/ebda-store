'use client';

import { useEffect, useId, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { REGION } from '@ebda/shared';
import { apiRequest } from '@/lib/api';
import { fmt } from '@/lib/format';
import { RefundAmountField, readRefundAmount, refundMoney, useRefundable } from './RefundAmount';

export const MANUAL_REFUND_METHODS = [
  'cash',
  'instapay',
  'bank_transfer',
  'store_credit',
  'other',
] as const;
export type ManualRefundMethod = (typeof MANUAL_REFUND_METHODS)[number];

export interface ManualRefundInput {
  method: ManualRefundMethod;
  reference: string;
}

/**
 * The part-refund route's name for the same way of paying back (InstaPay lands in the bank). This window only RECORDS, and on that
 * route `store_credit` would credit the wallet, so it is recorded as `manual`, like `other`.
 */
const partRefundMethod = (method: ManualRefundMethod) =>
  method === 'instapay'
    ? 'bank_transfer'
    : method === 'other' || method === 'store_credit'
      ? 'manual'
      : method;

interface ManualRefundDialogProps {
  open: boolean;
  storeId: string;
  orderId: string;
  currency?: string;
  /** A cancelled order has nothing to record in part: no amount box. */
  cancelled?: boolean;
  /** A smaller amount was recorded (REFUND-FIXES-1222): re-read the order. */
  onPartRecorded?: () => void;
  /** Resolves to null on success (the dialog closes) or the message to show inside it. */
  onConfirm: (input: ManualRefundInput) => Promise<string | null>;
  onClose: () => void;
}

/**
 * "Refunded" status confirm. Records a refund the merchant has ALREADY paid out: asks how they
 * paid it (and an optional reference), says no money is sent, and shows the API's refusal inline.
 */
export function ManualRefundDialog({
  open,
  storeId,
  orderId,
  currency = REGION.currency,
  cancelled = false,
  onPartRecorded,
  onConfirm,
  onClose,
}: ManualRefundDialogProps) {
  const { t, locale } = useLanguage();
  const ta = t.detail.actions;
  const methodId = useId();
  const refId = useId();
  const [method, setMethod] = useState<ManualRefundMethod>('cash');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [amountText, setAmountText] = useState<string | null>(null);
  // one key per dialog open: a retry of this record answers the first result
  const [attemptKey, setAttemptKey] = useState(() => crypto.randomUUID());
  const { refundable } = useRefundable(storeId, orderId, open && !cancelled);
  const cap = refundable !== null && refundable > 0 ? refundable : null;
  const amount = cap === null ? null : readRefundAmount(amountText, cap);
  const part = amount?.lowered === true;
  // REFUND-AMOUNT-CONFIRM-1223: the tick is for this very figure and way of paying back
  const confirmFor = part ? `${amount!.minor}|${method}` : null;
  const [ticked, setTicked] = useState<string | null>(null);
  if (ticked !== null && ticked !== confirmFor) setTicked(null);
  const unconfirmed = confirmFor !== null && ticked !== confirmFor;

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

  if (!open) return null;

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
          reason: reference.trim() || ta.amountDefaultReason,
        }),
      }
    );
    if (apiError?.code === 'REFUND_ABOVE_CAP') return ta.amountAboveCap;
    if (apiError?.code === 'REFUND_AMOUNT_UNCONFIRMED') return ta.amountUnconfirmed;
    if (apiError || !data) return apiError?.message || ta.manualRefundFailed;
    onPartRecorded?.();
    // one key per window: a press after a lost answer gets the FIRST record back, whatever was typed since
    return data.refundAmount === minor
      ? null
      : fmt(ta.amountAlready, { amount: refundMoney(data.refundAmount, currency, locale) });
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
    'mt-1 h-11 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-refund-title"
    >
      <div className="w-full max-w-sm rounded-t-3xl border border-border bg-card p-5 shadow-xl sm:rounded-3xl">
        <p id="manual-refund-title" className="text-sm font-semibold text-foreground">
          {part ? ta.amountDefaultReason : ta.manualRefundTitle}
        </p>
        <p className="mt-2 text-xs text-muted-foreground">
          {part ? ta.amountLoweredHand : ta.manualRefundDesc}
        </p>

        {cap !== null && (
          <RefundAmountField
            cap={cap}
            currency={currency}
            text={amountText}
            onChange={setAmountText}
            disabled={submitting}
          />
        )}

        <label htmlFor={methodId} className="mt-4 block text-xs font-medium text-foreground">
          {ta.manualRefundMethodLabel}
        </label>
        <select
          id={methodId}
          value={method}
          disabled={submitting}
          onChange={e => setMethod(e.target.value as ManualRefundMethod)}
          className={field}
        >
          {MANUAL_REFUND_METHODS.map(m => (
            <option key={m} value={m}>
              {ta.manualRefundMethods[m]}
            </option>
          ))}
        </select>

        <label htmlFor={refId} className="mt-3 block text-xs font-medium text-foreground">
          {ta.manualRefundReferenceLabel}
        </label>
        <input
          id={refId}
          type="text"
          value={reference}
          maxLength={120}
          disabled={submitting}
          onChange={e => setReference(e.target.value)}
          placeholder={ta.manualRefundReferencePlaceholder}
          className={field}
        />

        {part && (
          <label className="mt-3 flex min-h-12 cursor-pointer items-center gap-3 text-sm font-medium text-foreground">
            <input
              type="checkbox"
              data-testid="refund-confirm"
              className="h-5 w-5 shrink-0"
              checked={!unconfirmed}
              onChange={e => setTicked(e.target.checked ? confirmFor : null)}
              disabled={submitting}
            />
            {fmt(ta.amountConfirm, { amount: refundMoney(amount!.minor, currency, locale) })}
          </label>
        )}

        {error && (
          <p role="alert" className="mt-3 text-xs text-destructive-ink">
            {error}
          </p>
        )}

        <div className="mt-4 flex gap-3">
          <button
            type="button"
            disabled={submitting || amount?.invalid === true || unconfirmed}
            onClick={submit}
            className="flex-1 inline-flex h-11 items-center justify-center rounded-xl bg-destructive text-sm font-semibold text-destructive-foreground disabled:opacity-50 active:opacity-80"
          >
            {submitting ? '…' : part ? ta.amountDefaultReason : ta.manualRefundConfirm}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="flex-1 inline-flex h-11 items-center justify-center rounded-xl border border-border bg-card text-sm font-semibold text-foreground disabled:opacity-50 active:bg-muted/60"
          >
            {ta.cancel}
          </button>
        </div>
      </div>
    </div>
  );
}
