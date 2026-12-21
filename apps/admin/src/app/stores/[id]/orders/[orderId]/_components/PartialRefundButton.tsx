'use client';

import { FIELD_CLASSES, TEXTAREA_CLASSES } from '@/components/ui/tokens';
import { useEffect, useMemo, useState } from 'react';
import { useToast } from '@ebda/ui';
import { PortalModal } from './PortalModal';
import { minorToDecimalString, readMinor } from '@ebda/shared';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { apiRequest } from '../../../../../../lib/api';
import { RefundLinesPicker } from '../../../../../../components/refund/RefundLinesPicker';
import {
  emptySelection,
  selectionItems,
  useOrderRefundQuote,
  type Selection,
} from '../../../../../../components/refund/useOrderRefundQuote';

interface PartialRefundButtonProps {
  storeId: string;
  orderId: string;
  orderNumber: string;
  currency: string;
  /** Re-fetch the order after a refund. */
  onRefunded?: () => void;
  disabled?: boolean;
}

/** Errors the merchant can act on, each with its own bilingual copy under `orders.detail.partialRefund.errors` (the API text is English-only). */
const KNOWN_ERRORS = new Set([
  'REFUND_EXCEEDS_ORDER',
  'REFUND_HELD_UNTIL_CONFIRMED',
  'NOTHING_REFUNDABLE',
  'INVALID_QUANTITY',
  'FULL_RETURN_RESTOCK_ALL',
  'RETURNS_FEATURE_REQUIRED_FOR_RESTOCK',
  'GUEST_ORDER_RETURN_UNSUPPORTED',
  'INVALID_ORDER',
  'PROVIDER_REFUND_INDETERMINATE',
  'PROVIDER_REFUND_FAILED',
  'IDEMPOTENCY_IN_PROGRESS',
  'SHIPPING_EXCEEDS_PAID',
  'GUEST_STORE_CREDIT',
  'STORE_CREDIT_OFF',
  'NO_REFUNDABLE_PAYMENT',
  'FORBIDDEN',
]);

/** One-handed merchant flow: every control of the dialog is at least 48 px tall (REFUND-LIKE-SHOPIFY-1221). */
const TOUCH = 'min-h-12';

/**
 * Refund PART of an order: choose lines and quantities, decide per line whether the goods go back on the shelf, pick how the
 * money goes back. The remaining refundable balance and the amount of this refund are shown before anything moves, and the
 * server enforces both again (never more than paid minus already refunded, one Idempotency-Key per dialog open).
 */
export function PartialRefundButton({
  storeId,
  orderId,
  orderNumber,
  currency,
  onRefunded,
  disabled = false,
}: PartialRefundButtonProps) {
  const t = useT('orders.detail.partialRefund');
  const tCommon = useT('common');
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState('');
  const [sel, setSel] = useState<Selection | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // REFUND-LIKE-SHOPIFY-1221: the amount the merchant typed (null = the figure worked out from the lines) and the delivery fee choice
  const [amountText, setAmountText] = useState<string | null>(null);
  const [shipMode, setShipMode] = useState<'none' | 'full' | 'amount'>('none');
  const [shipText, setShipText] = useState('');
  // one key per dialog open: a retry of THIS refund (double click, timeout) answers the first result, a new dialog is a new refund
  const [attemptKey, setAttemptKey] = useState(() => crypto.randomUUID());

  const { quote, loading, errorCode } = useOrderRefundQuote(storeId, open ? orderId : null, sel);

  useEffect(() => {
    if (quote && !sel) setSel(emptySelection(quote));
  }, [quote, sel]);

  const methods = useMemo(() => {
    if (!quote) return [] as string[];
    const online =
      quote.paymentProvider !== null &&
      quote.paymentProvider !== 'cod' &&
      quote.paymentProvider !== 'instapay' &&
      quote.canRefundToOriginal;
    return [
      ...(online ? ['original_payment'] : []),
      'cash',
      'bank_transfer',
      'store_credit',
      'manual',
    ];
  }, [quote]);
  const storeCreditOk = quote?.storeCreditAvailable === true;
  useEffect(() => {
    const usable = methods.filter(m => m !== 'store_credit' || storeCreditOk);
    if (usable.length && !usable.includes(method)) setMethod(usable[0]);
  }, [methods, method, storeCreditOk]);

  const items = quote && sel ? selectionItems(quote, sel) : [];
  const toOriginal = method === 'original_payment';
  const figure =
    quote?.figures?.[
      toOriginal ? 'original' : method === 'store_credit' ? 'storeCredit' : 'outside'
    ] ?? (quote?.estimate != null ? { outside: quote.estimate, wallet: 0 } : null);

  // the figures the merchant sees; the server recomputes and clamps every one of them again (integer piastres)
  const goodsMinor = items.length > 0 && figure ? figure.outside + figure.wallet : 0;
  const shipLeft = quote?.shippingRefundable ?? 0;
  const shipRead = shipMode === 'amount' ? readMinor(shipText) : null;
  const shipMinor =
    shipMode === 'none'
      ? 0
      : shipMode === 'full'
        ? shipLeft
        : Math.min(shipLeft, shipRead?.kind === 'ok' ? shipRead.value : 0);
  const autoMinor = goodsMinor + shipMinor;
  const amountRead = amountText === null ? null : readMinor(amountText);
  const amountInvalid = amountRead !== null && amountRead.kind !== 'ok';
  const typedMinor = amountRead?.kind === 'ok' ? amountRead.value : 0;
  const wantedMinor = amountText === null ? autoMinor : typedMinor;
  const capMinor = quote?.refundable ?? 0;
  const finalMinor = Math.min(wantedMinor, capMinor);
  const overCap = wantedMinor > capMinor;
  // a lowered amount, a delivery fee or no lines is booked by amount (no restock); the lines at full value keep the return path
  const bookedByAmount = amountText !== null || shipMinor > 0 || items.length === 0;
  const restockLost =
    bookedByAmount && items.some(i => i.restock !== false && i.restock !== undefined);
  const canSubmit =
    !!quote &&
    quote.returnable.ok &&
    quote.refundable > 0 &&
    finalMinor > 0 &&
    !amountInvalid &&
    reason.trim().length > 0 &&
    !!method &&
    !busy;

  const close = () => {
    if (busy) return;
    setOpen(false);
    setSel(null);
    setReason('');
    setFailure(null);
    setAmountText(null);
    setShipMode('none');
    setShipText('');
  };

  const submit = async () => {
    if (!quote || !canSubmit) return;
    setBusy(true);
    setFailure(null);
    try {
      const { data, error } = await apiRequest<{ refundAmount: number; walletAmount?: number }>(
        `/api/v1/stores/${storeId}/orders/${orderId}/partial-refund`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': attemptKey },
          body: JSON.stringify({
            items,
            reason: reason.trim(),
            refundMethod: method,
            // requests only: the server clamps both to what is refundable
            ...(amountText !== null ? { amount: typedMinor } : {}),
            ...(shipMode === 'full'
              ? { shipping: { mode: 'full' } }
              : shipMode === 'amount' && shipMinor > 0
                ? { shipping: { mode: 'amount', amount: shipMinor } }
                : {}),
          }),
        }
      );
      if (error || !data) {
        setFailure(error && KNOWN_ERRORS.has(error.code) ? error.code : 'UNKNOWN');
        return;
      }
      const wallet = data.walletAmount ?? 0;
      toast.success(
        t('toastSuccessTitle'),
        t(wallet > 0 && wallet < data.refundAmount ? 'toastSuccessSplit' : 'toastSuccessBody', {
          amount: minorToDecimalString(data.refundAmount),
          wallet: minorToDecimalString(wallet),
          outside: minorToDecimalString(data.refundAmount - wallet),
          currency,
        })
      );
      onRefunded?.();
      setOpen(false);
      setSel(null);
      setReason('');
      setAmountText(null);
      setShipMode('none');
      setShipText('');
    } finally {
      setBusy(false);
    }
  };

  const guestOrNotDelivered = quote && !quote.returnable.ok ? quote.returnable.reason : null;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          setAttemptKey(crypto.randomUUID());
          setOpen(true);
        }}
        className="w-full justify-center"
      >
        {t('button')}
      </Button>

      <PortalModal isOpen={open} onClose={close} title={t('title', { orderNumber })} size="md">
        {loading && !quote ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t('loading')}
          </p>
        ) : !quote ? (
          <p role="alert" className="text-sm text-destructive-ink">
            {t('loadFailed')}
            {errorCode ? ` (${errorCode})` : ''}
          </p>
        ) : (
          <div className="space-y-4">
            <dl className="grid grid-cols-3 gap-2 rounded-lg bg-muted p-3 text-center text-sm">
              <div>
                <dt className="text-muted-foreground">{t('paid')}</dt>
                <dd className="font-semibold text-foreground">
                  {minorToDecimalString(quote.paid)} {currency}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('alreadyRefunded')}</dt>
                <dd className="font-semibold text-foreground">
                  {minorToDecimalString(quote.refunded)} {currency}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('remaining')}</dt>
                <dd className="font-semibold text-foreground" data-testid="refund-remaining">
                  {minorToDecimalString(quote.refundable)} {currency}
                </dd>
              </div>
            </dl>
            {(quote.held ?? 0) > 0 && (
              <p role="status" className="text-sm text-foreground" data-testid="refund-held">
                {t('held', { amount: minorToDecimalString(quote.held ?? 0), currency })}
              </p>
            )}

            {guestOrNotDelivered ? (
              <p role="alert" className="text-sm text-destructive-ink">
                {t(`blocked.${guestOrNotDelivered}`)}
              </p>
            ) : quote.refundable <= 0 ? (
              <p role="status" className="text-sm text-foreground">
                {t('nothingLeft')}
              </p>
            ) : (
              <>
                {sel && (
                  <RefundLinesPicker
                    idPrefix="partial-refund"
                    quote={quote}
                    currency={currency}
                    value={sel}
                    onChange={setSel}
                    disabled={busy}
                  />
                )}

                <div>
                  <label
                    htmlFor="partial-refund-method"
                    className="mb-1 block text-sm font-medium text-foreground"
                  >
                    {t('methodLabel')}
                  </label>
                  <select
                    id="partial-refund-method"
                    value={method}
                    onChange={e => setMethod(e.target.value)}
                    disabled={busy}
                    className={`${FIELD_CLASSES} ${TOUCH}`}
                  >
                    {methods.map(m => (
                      <option key={m} value={m} disabled={m === 'store_credit' && !storeCreditOk}>
                        {t(`methods.${m}`)}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t(`methodHint.${method || 'manual'}`)}
                  </p>
                  {!storeCreditOk && (
                    <p
                      className="mt-1 text-sm text-muted-foreground"
                      data-testid="store-credit-unavailable"
                    >
                      {t(`storeCreditUnavailable.${quote.storeCreditUnavailableReason ?? 'guest'}`)}
                    </p>
                  )}
                </div>

                <fieldset className="space-y-2" data-testid="refund-shipping">
                  <legend className="mb-1 text-sm font-medium text-foreground">
                    {t('shippingLabel')}
                  </legend>
                  {shipLeft <= 0 ? (
                    <p className="text-sm text-muted-foreground">{t('shippingNoneLeft')}</p>
                  ) : (
                    <>
                      {(['none', 'full', 'amount'] as const).map(mode => (
                        <label
                          key={mode}
                          className={`flex ${TOUCH} cursor-pointer items-center gap-3 text-sm text-foreground`}
                        >
                          <input
                            type="radio"
                            name="partial-refund-shipping"
                            value={mode}
                            checked={shipMode === mode}
                            onChange={() => setShipMode(mode)}
                            disabled={busy}
                            className="h-5 w-5"
                          />
                          {mode === 'none'
                            ? t('shippingNone')
                            : mode === 'full'
                              ? t('shippingFull', {
                                  amount: minorToDecimalString(shipLeft),
                                  currency,
                                })
                              : t('shippingCustom')}
                        </label>
                      ))}
                      {shipMode === 'amount' && (
                        <div>
                          <label
                            htmlFor="partial-refund-shipping-amount"
                            className="mb-1 block text-sm text-foreground"
                          >
                            {t('shippingAmountLabel', {
                              currency,
                              max: minorToDecimalString(shipLeft),
                            })}
                          </label>
                          <input
                            id="partial-refund-shipping-amount"
                            inputMode="decimal"
                            value={shipText}
                            onChange={e => setShipText(e.target.value)}
                            disabled={busy}
                            className={`${FIELD_CLASSES} ${TOUCH}`}
                          />
                        </div>
                      )}
                    </>
                  )}
                </fieldset>

                <div>
                  <label
                    htmlFor="partial-refund-amount"
                    className="mb-1 block text-sm font-medium text-foreground"
                  >
                    {t('amountLabel', { currency })}
                  </label>
                  <input
                    id="partial-refund-amount"
                    data-testid="refund-amount-input"
                    inputMode="decimal"
                    value={amountText ?? (autoMinor > 0 ? minorToDecimalString(autoMinor) : '')}
                    onChange={e => setAmountText(e.target.value)}
                    disabled={busy}
                    className={`${FIELD_CLASSES} ${TOUCH}`}
                  />
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t('amountHint', { max: minorToDecimalString(capMinor), currency })}
                  </p>
                  {amountInvalid && (
                    <p role="alert" className="mt-1 text-sm text-destructive-ink">
                      {t('amountInvalid')}
                    </p>
                  )}
                  {overCap && !amountInvalid && (
                    <p role="status" className="mt-1 text-sm text-foreground">
                      {t('amountOverCap', { max: minorToDecimalString(capMinor), currency })}
                    </p>
                  )}
                  {amountText !== null && (
                    <button
                      type="button"
                      onClick={() => setAmountText(null)}
                      className={`${TOUCH} mt-1 text-sm font-medium text-primary underline`}
                    >
                      {t('amountReset')}
                    </button>
                  )}
                  {restockLost && (
                    <p
                      role="status"
                      className="mt-1 text-sm text-foreground"
                      data-testid="refund-restock-note"
                    >
                      {t('restockNote')}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="partial-refund-reason"
                    className="mb-1 block text-sm font-medium text-foreground"
                  >
                    {t('reasonLabel')}
                  </label>
                  <textarea
                    id="partial-refund-reason"
                    value={reason}
                    onChange={e => setReason(e.target.value)}
                    disabled={busy}
                    rows={2}
                    maxLength={500}
                    placeholder={t('reasonPlaceholder')}
                    className={TEXTAREA_CLASSES}
                  />
                </div>

                <p
                  role="status"
                  aria-live="polite"
                  className="rounded-lg border border-border p-3 text-sm text-foreground"
                  data-testid="refund-estimate"
                >
                  {items.length === 0
                    ? bookedByAmount && finalMinor > 0
                      ? t('footerAmount', { amount: minorToDecimalString(finalMinor), currency })
                      : t('pickLines')
                    : loading || !figure
                      ? t('estimating')
                      : t(toOriginal && quote.coversWholeOrder ? 'estimateAll' : 'estimate', {
                          amount: minorToDecimalString(figure.outside + figure.wallet),
                          currency,
                        })}
                  {items.length > 0 && !loading && figure && figure.wallet > 0 && (
                    <span className="mt-1 block">
                      {t('estimateSplit', {
                        wallet: minorToDecimalString(figure.wallet),
                        outside: minorToDecimalString(figure.outside),
                        currency,
                      })}
                    </span>
                  )}
                </p>
              </>
            )}

            {failure && (
              <p role="alert" className="text-sm text-destructive-ink">
                {t(`errors.${failure}`)}
              </p>
            )}

            {/* Pinned to the bottom of the dialog's scroll area: on a short screen "Refund now" stays in reach.
                The scroll area has 16 px padding below its content: `-bottom-4` pins the row over it and `!-mb-4` beats the
                parent's `space-y-4` (which would reset the negative margin), so no strip shows under the row. */}
            <div
              data-testid="partial-refund-actions"
              className="sticky -bottom-4 -mx-6 !-mb-4 mt-2 flex justify-end gap-3 border-t border-border bg-background px-6 py-3"
            >
              {/* The amount sits next to "Refund now", so it is in view on a short screen (register row 3310). */}
              {bookedByAmount && finalMinor > 0 && (
                <span
                  data-testid="refund-footer-total"
                  className="me-auto self-center text-sm font-semibold tabular-nums text-foreground"
                >
                  {t('footerAmount', { amount: minorToDecimalString(finalMinor), currency })}
                </span>
              )}
              {!bookedByAmount && items.length > 0 && !loading && figure && (
                <span
                  data-testid="refund-footer-amount"
                  className="me-auto self-center text-sm font-semibold tabular-nums text-foreground"
                >
                  {t('footerAmount', {
                    amount: minorToDecimalString(figure.outside + figure.wallet),
                    currency,
                  })}
                </span>
              )}
              <Button variant="outline" onClick={close} disabled={busy} className={TOUCH}>
                {tCommon('cancel')}
              </Button>
              <Button
                variant="destructive"
                onClick={submit}
                disabled={!canSubmit}
                isLoading={busy}
                className={TOUCH}
              >
                {busy ? t('refunding') : t('confirm')}
              </Button>
            </div>
          </div>
        )}
      </PortalModal>
    </>
  );
}
