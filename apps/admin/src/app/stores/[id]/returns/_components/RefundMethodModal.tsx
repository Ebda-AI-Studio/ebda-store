'use client';

import { useEffect, useRef, useState } from 'react';
import { Modal, SignedNumber } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { apiGet } from '../../../../../lib/api';

import { tryToMinor } from '@ebda/shared';
import { formatDateTime, formatPrice } from '@/lib/format';
import { FIELD_CLASSES } from '@/components/ui/tokens';
type RefundMethod = 'original' | 'store_credit' | 'cash' | 'bank_transfer' | 'manual';

// 'manual' ("Already refunded — record only") is offered ONLY when a refund for
// this return already went to the provider — see `visibleMethods` below.
// 'cash' is a record only, like 'bank_transfer': the server books both the same way, for the same amount.
const REFUND_METHODS: RefundMethod[] = [
  'original',
  'store_credit',
  'cash',
  'bank_transfer',
  'manual',
];

/** B2B Task 8b: one return item of a partial return on a tier-priced line (ReturnService.computeLineAdjustments). */
export interface TierAdjustmentLine {
  returnItemId: string;
  productName: string;
  quantity: number;
  keptQty: number;
  tierMinQty: number | null;
  standardRefund: number;
  adjustment: number;
  adjustedRefund: number;
  shortfall: number;
  /** Ruling B2B-20: a shortfall an earlier return of this product carried forward, collected first by this one. */
  carriedIn: number;
  keptUnitMinor: number;
  reason: 'none' | 'kept_below_tier' | 'released';
  overridden: boolean;
  overrideReason: string | null;
}
export type RefundOverrides = Record<string, { amountMinor: number; reason: string }>;
/** D8: on a refund of every line the merchant decides whether the delivery fee goes back or stays with the shop. */
export type DeliveryFeeChoice = 'returned' | 'kept';

/**
 * RETURN-FEE-PRESELECT-1216: the delivery fee choice a return's reason code starts from (the merchant can change it). The shop's
 * fault (defective, wrong item, not as described) gives the fee back, a change of mind keeps it, anything else preselects nothing.
 */
function feePreselectForReason(reason: string | undefined): DeliveryFeeChoice | null {
  if (reason === 'defective' || reason === 'wrong_item' || reason === 'not_as_described')
    return 'returned';
  if (reason === 'changed_mind') return 'kept';
  return null;
}
interface OverrideDraft {
  on: boolean;
  amount: string;
  reason: string;
}

/** `GET /returns/admin/:id/refund-preview` — ReturnService.refundPreview. */
interface RefundPreview {
  /** B2B Task 8b: per item standard refund, tier adjustment and adjusted refund (empty unless a line is tier-priced). */
  lines?: TierAdjustmentLine[];
  isFullReturn: boolean;
  /** What a non-gateway completion records, in piastres. */
  recordedAmount: number;
  /** What the customer wallet gets back first, on top of `recordedAmount`, in piastres. */
  walletBack?: number;
  /** The card was already sent money for this return: "record only" records exactly this. */
  sentToCard?: number;
  /** What that same step gives back to the customer's wallet, in piastres. */
  recordWallet?: number;
  /** The payment company has not answered: "record only" is offered from this moment. */
  recordFrom?: string;
  /** With the customer wallet on: what store credit puts in the customer's
   *  wallet, in piastres (complete() credits exactly this). Null = wallet off. */
  storeCreditToWallet?: number | null;
  /** D8: a delivery fee to give back or keep (piastres, VAT on it included); absent on an older API = nothing to choose. */
  deliveryFee?: { applicable: boolean; amountMinor: number };
  gateway: {
    available: boolean;
    /** What would be sent to the customer's original payment method, in piastres. */
    amount: number | null;
    /** On an order paid partly from the customer wallet, the part of this
     *  refund that goes back to the wallet instead, in piastres (#1956). */
    walletShare?: number;
    refundableRemaining: number | null;
    unavailableReason: string | null;
    /** Server-decided: the customer already has money back on the original method. */
    alreadyPaidToCustomer?: boolean;
  };
}

/** Reasons the admin has copy for; anything else falls back to `default`. */
const KNOWN_GATEWAY_REASONS = new Set([
  'NO_COMPLETED_PAYMENT',
  'PAYMENT_FULLY_REFUNDED',
  'PARTIAL_REFUND_EXCEEDS_PAYMENT',
  'PARTIAL_REFUND_NOTHING_TO_REFUND',
  'EXCHANGE_CANNOT_REFUND_TO_GATEWAY',
  'REFUND_ALREADY_ISSUED',
  // Issue 2024: the caller can complete returns but not send a gateway refund.
  'REFUND_PERMISSION_REQUIRED',
]);

function formatCurrency(piastres: number) {
  return formatPrice(piastres);
}

interface RefundMethodModalProps {
  open: boolean;
  storeId: string;
  /** The return being completed; its refund preview is loaded on open. */
  returnId: string | null;
  onConfirm: (
    method: RefundMethod,
    overrides?: RefundOverrides,
    deliveryFee?: DeliveryFeeChoice,
    /** "record only" for a card refund already sent: the merchant saw it at the payment company */
    seenAtProvider?: boolean
  ) => void;
  onClose: () => void;
  isLoading?: boolean;
  /** The store has the customer wallet on: store credit lands in the
   *  customer's wallet balance instead of being settled off-platform. */
  walletEnabled?: boolean;
  /** A guest return (no account): store credit has no wallet to land in, so that option is disabled with the reason. */
  guestReturn?: boolean;
  /** The return's reason code: the delivery fee choice starts from it (see feePreselectForReason). */
  returnReason?: string;
}

/**
 * Completing a return, in two steps: choose how the customer is refunded, then
 * confirm the exact amount.
 *
 * "Original payment method" sends a real, irreversible refund through the
 * payment provider (#1485). It used to be preselected, with no amount anywhere
 * in the dialog, so the default click moved money the merchant never saw —
 * and on a cash-on-delivery order, where there is no provider payment, the
 * same default click failed (#1474). So: nothing is preselected, every option
 * shows what it would record or send, the gateway option is disabled (with
 * the reason) when the order cannot take it, and nothing is sent until the
 * merchant confirms the amount on a second screen.
 */
export function RefundMethodModal({
  open,
  storeId,
  returnId,
  onConfirm,
  onClose,
  isLoading = false,
  walletEnabled = false,
  guestReturn = false,
  returnReason,
}: RefundMethodModalProps) {
  const t = useT('returns.modal');
  const [method, setMethod] = useState<RefundMethod | null>(null);
  const [step, setStep] = useState<'choose' | 'confirm'>('choose');
  const [preview, setPreview] = useState<RefundPreview | null>(null);
  const [previewState, setPreviewState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [drafts, setDrafts] = useState<Record<string, OverrideDraft>>({});
  // D8: with a delivery fee to give back or keep, the merchant decides before continuing.
  const [deliveryFee, setDeliveryFee] = useState<DeliveryFeeChoice | null>(null);
  // the newest preview read: an older one that lands late is dropped
  const latestRead = useRef(0);

  // The page keeps this modal mounted (`open={refundOpen}`), so everything of one refund is dropped when it CLOSES: the choice, the
  // drafts, the preview and any read still in flight. Resetting only when it opens is too late: the opening commit still holds the
  // old choice, so the re-read effect would fire for it, supersede the first read, and be cancelled when the reset lands, leaving
  // the next refund on "loading" for good.
  useEffect(() => {
    if (open) return;
    latestRead.current++; // a read still in flight for the refund that was closed must not land
    setDeliveryFee(null);
    setMethod(null);
    setDrafts({});
    setPreview(null);
    setStep('choose');
  }, [open]);

  // Start every opening from nothing selected, and load what each method
  // would actually move for THIS return.
  useEffect(() => {
    if (!open) return;
    setMethod(null);
    setDeliveryFee(null);
    setStep('choose');
    setPreview(null);
    setDrafts({});
    if (!returnId) {
      setPreviewState('error');
      return;
    }
    setPreviewState('loading');
    // only the NEWEST read may land: a slow first load must never overwrite the figures of a later choice
    const ticket = ++latestRead.current;
    let cancelled = false;
    apiGet<{ preview: RefundPreview }>(
      `/api/v1/stores/${storeId}/returns/admin/${returnId}/refund-preview`
    )
      .then(({ data, error }) => {
        if (cancelled || ticket !== latestRead.current) return;
        if (error || !data?.preview) {
          setPreviewState('error');
          return;
        }
        setPreview(data.preview);
        setPreviewState('ready');
        // RETURN-FEE-PRESELECT-1216: start the delivery fee choice from the return's reason (the merchant can change it)
        if (data.preview.deliveryFee?.applicable)
          setDeliveryFee(feePreselectForReason(returnReason));
      })
      .catch(() => {
        if (!cancelled && ticket === latestRead.current) setPreviewState('error');
      });
    return () => {
      cancelled = true;
    };
    // returnReason is read once per opening (the return does not change while the dialog is open)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, storeId, returnId]);

  // A VALID override per item (amount within 0..standard, reason of 3+ chars); an incomplete draft is not sent.
  const overrides: RefundOverrides = {};
  const draftErrors: Record<string, 'amount' | 'reason'> = {};
  for (const l of preview?.lines ?? []) {
    const d = drafts[l.returnItemId];
    if (!d?.on) continue;
    const minor = d.amount.trim() === '' ? null : tryToMinor(d.amount);
    if (minor === null || minor < 0 || minor > l.standardRefund)
      draftErrors[l.returnItemId] = 'amount';
    else if (d.reason.trim().length < 3) draftErrors[l.returnItemId] = 'reason';
    else overrides[l.returnItemId] = { amountMinor: minor, reason: d.reason.trim() };
  }
  const overridesKey = JSON.stringify(overrides);
  const hasDraftErrors = Object.keys(draftErrors).length > 0;

  // Re-read the preview when the merchant's override or delivery fee choice changes, so every figure shown is the one complete() will use.
  useEffect(() => {
    if (!open || !returnId || (overridesKey === '{}' && !deliveryFee)) return;
    let cancelled = false;
    const ticket = ++latestRead.current;
    // the figure on screen is stale until this read lands: Continue stays disabled meanwhile (money figure on a confirm screen)
    setPreviewState('loading');
    const qs = [
      overridesKey === '{}' ? '' : `overrides=${encodeURIComponent(overridesKey)}`,
      deliveryFee ? `deliveryFee=${deliveryFee}` : '',
    ]
      .filter(Boolean)
      .join('&');
    apiGet<{ preview: RefundPreview }>(
      `/api/v1/stores/${storeId}/returns/admin/${returnId}/refund-preview?${qs}`
    )
      .then(({ data, error }) => {
        if (cancelled || ticket !== latestRead.current) return;
        if (error || !data?.preview) {
          setPreviewState('error'); // never confirm on a figure the server did not give for this choice
          return;
        }
        setPreview(data.preview);
        setPreviewState('ready');
      })
      .catch(() => {
        if (!cancelled && ticket === latestRead.current) setPreviewState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [open, storeId, returnId, overridesKey, deliveryFee]);

  const gateway = preview?.gateway;
  const adjustmentLines = (preview?.lines ?? []).filter(
    l => l.adjustment !== 0 || l.overridden || l.reason !== 'none'
  );
  // The server decides (issue 2003); the reason-code fallback covers an API
  // that predates the flag.
  const alreadyPaid =
    gateway?.alreadyPaidToCustomer ??
    (gateway?.unavailableReason === 'REFUND_ALREADY_ISSUED' ||
      gateway?.unavailableReason === 'PAYMENT_FULLY_REFUNDED');
  const visibleMethods = REFUND_METHODS.filter(m => m !== 'manual' || alreadyPaid);
  // Without a confirmed amount the gateway is never offered.
  const gatewayEnabled = previewState === 'ready' && gateway?.available === true;

  // The server's answer, not the prop: it is what complete() will credit.
  const storeCreditToWallet = preview?.storeCreditToWallet ?? null;

  const amountFor = (value: RefundMethod): number | null => {
    if (!preview) return null;
    if (value === 'original') return gateway?.amount ?? null;
    if (value === 'store_credit' && storeCreditToWallet != null) return storeCreditToWallet;
    if (value === 'manual' && preview.sentToCard != null) return preview.sentToCard;
    return preview.recordedAmount;
  };
  const gatewayReasonKey =
    gateway?.unavailableReason && KNOWN_GATEWAY_REASONS.has(gateway.unavailableReason)
      ? gateway.unavailableReason
      : 'default';

  // Null while no method is chosen or its amount is unknown: nothing can be confirmed without a figure on screen.
  const chosenAmount = method ? amountFor(method) : null;
  // D8: a refund of every line paid outside the provider has a delivery fee to give back or keep; the merchant decides.
  const feeChoice = preview?.deliveryFee;
  const feeApplies = feeChoice?.applicable === true && method !== null && method !== 'original';
  const feeMissing = feeApplies && deliveryFee === null;

  return (
    <Modal isOpen={open} onClose={onClose} title={t('refundMethodTitle')} size="md">
      {step === 'choose' ? (
        <>
          <fieldset className="space-y-3">
            <legend className="block text-sm font-medium text-foreground mb-2">
              {t('refundMethodLabel')}
            </legend>
            {previewState === 'loading' && (
              <p className="text-xs text-muted-foreground">{t('previewLoading')}</p>
            )}
            {previewState === 'error' && (
              <p className="text-xs text-destructive-ink">{t('previewError')}</p>
            )}
            {preview?.recordFrom && (
              <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive-ink">
                {t('recordWaitNotice', { date: formatDateTime(preview.recordFrom) })}
              </p>
            )}
            {alreadyPaid && (
              <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive-ink">
                {gateway?.unavailableReason === 'REFUND_ALREADY_ISSUED'
                  ? t('alreadyIssuedNotice')
                  : t('alreadyFullyRefundedNotice')}
              </p>
            )}
            {visibleMethods.map(value => {
              const noWallet = value === 'store_credit' && guestReturn;
              // a card refund sent for this return and not yet recorded: recording it is the only way
              const held =
                value !== 'manual' &&
                (preview?.sentToCard != null || preview?.recordFrom !== undefined);
              const disabled = (value === 'original' && !gatewayEnabled) || noWallet || held;
              const amount = amountFor(value);
              return (
                <label
                  key={value}
                  className={`flex w-full items-start gap-3 rounded-lg border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5 ${
                    disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-muted/50'
                  }`}
                >
                  <input
                    type="radio"
                    name="refundMethod"
                    value={value}
                    checked={method === value}
                    disabled={disabled}
                    onChange={() => setMethod(value)}
                    className="mt-1"
                  />
                  <span className="flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {t(`refundMethodOptions.${value}.label`)}
                      </span>
                      {amount != null && !disabled && (
                        <span className="text-sm font-semibold text-foreground tabular-nums">
                          {formatCurrency(amount)}
                        </span>
                      )}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {value === 'store_credit' && (walletEnabled || storeCreditToWallet != null)
                        ? t('refundMethodOptions.store_credit.descriptionWallet')
                        : t(`refundMethodOptions.${value}.description`)}
                    </span>
                    {noWallet && (
                      <span className="mt-1 block text-xs text-destructive-ink">
                        {t('storeCreditNeedsAccount')}
                      </span>
                    )}
                    {value === 'original' && disabled && previewState === 'ready' && (
                      <span className="mt-1 block text-xs text-destructive-ink">
                        {t(`gatewayUnavailable.${gatewayReasonKey}`)}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </fieldset>
          {feeChoice?.applicable === true && method === 'original' && (
            <p className="mt-4 text-sm text-foreground" data-testid="delivery-fee-card-returned">
              {t('deliveryFee.cardReturned', { amount: formatCurrency(feeChoice.amountMinor) })}
            </p>
          )}
          {feeApplies && (
            <fieldset className="mt-4 space-y-2" data-testid="delivery-fee-choice">
              <legend className="block text-sm font-medium text-foreground">
                {t('deliveryFee.legend', { amount: formatCurrency(feeChoice?.amountMinor ?? 0) })}
              </legend>
              <p className="text-sm text-muted-foreground">{t('deliveryFee.hint')}</p>
              {(['returned', 'kept'] as const).map(choice => (
                <label
                  key={choice}
                  className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5"
                >
                  <input
                    type="radio"
                    name="deliveryFee"
                    value={choice}
                    checked={deliveryFee === choice}
                    onChange={() => setDeliveryFee(choice)}
                  />
                  <span className="text-sm text-foreground">{t(`deliveryFee.${choice}`)}</span>
                </label>
              ))}
              {feeMissing && (
                <p className="text-sm text-muted-foreground">{t('deliveryFee.chooseFirst')}</p>
              )}
            </fieldset>
          )}
          <div className="mt-6 flex justify-end gap-3">
            <Button variant="outline" onClick={onClose} disabled={isLoading}>
              {t('cancel')}
            </Button>
            <Button
              variant="default"
              onClick={() => setStep('confirm')}
              disabled={isLoading || previewState !== 'ready' || chosenAmount == null || feeMissing}
            >
              {t('continue')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="space-y-3">
            {adjustmentLines.length > 0 && (
              <section
                aria-labelledby="tier-adjustment-title"
                data-testid="tier-adjustment"
                className="rounded-lg border border-border p-3"
              >
                <h3 id="tier-adjustment-title" className="text-sm font-semibold text-foreground">
                  {t('tierAdjustment.title')}
                </h3>
                <p className="mb-2 text-xs text-muted-foreground">{t('tierAdjustment.intro')}</p>
                <ul className="space-y-3">
                  {adjustmentLines.map(l => {
                    const d = drafts[l.returnItemId] ?? { on: false, amount: '', reason: '' };
                    const err = draftErrors[l.returnItemId];
                    return (
                      <li key={l.returnItemId} className="text-sm">
                        <p className="font-medium text-foreground">
                          {/* i18n-gate-allow: multiplication sign glyph, not copy */}
                          <bdi>{l.productName}</bdi> x {l.quantity}
                        </p>
                        <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-3 text-xs">
                          <dt className="text-muted-foreground">{t('tierAdjustment.standard')}</dt>
                          <dd className="tabular-nums">{formatCurrency(l.standardRefund)}</dd>
                          <dt className="text-muted-foreground">
                            {t('tierAdjustment.adjustment')}
                          </dt>
                          <dd className="tabular-nums">
                            <SignedNumber
                              value={-l.adjustment}
                              plus
                              format={abs => formatCurrency(abs)}
                            />
                          </dd>
                          <dt className="font-semibold text-foreground">
                            {t('tierAdjustment.adjusted')}
                          </dt>
                          <dd className="font-semibold tabular-nums">
                            {formatCurrency(l.adjustedRefund)}
                          </dd>
                        </dl>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {l.overridden
                            ? t('tierAdjustment.reason.overridden', {
                                reason: l.overrideReason ?? '',
                              })
                            : l.reason === 'kept_below_tier'
                              ? t('tierAdjustment.reason.kept_below_tier', {
                                  kept: l.keptQty,
                                  tier: l.tierMinQty ?? 0,
                                  price: formatCurrency(l.keptUnitMinor),
                                })
                              : t(`tierAdjustment.reason.${l.reason}`)}
                        </p>
                        {l.carriedIn > 0 && !l.overridden && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            {t('tierAdjustment.carried', { amount: formatCurrency(l.carriedIn) })}
                          </p>
                        )}
                        {l.shortfall > 0 && !l.overridden && (
                          <p className="mt-1 text-xs text-warning-ink">
                            {t('tierAdjustment.shortfall', { amount: formatCurrency(l.shortfall) })}
                          </p>
                        )}
                        <label className="mt-2 flex min-h-11 items-center gap-2 text-sm md:min-h-0">
                          <input
                            type="checkbox"
                            checked={d.on}
                            onChange={e =>
                              setDrafts({
                                ...drafts,
                                [l.returnItemId]: { ...d, on: e.target.checked },
                              })
                            }
                          />
                          {t('tierAdjustment.override')}
                        </label>
                        {d.on && (
                          <div className="mt-1 grid gap-2 sm:grid-cols-2">
                            <label className="block text-sm">
                              {t('tierAdjustment.overrideAmount')}
                              <input
                                inputMode="decimal"
                                dir="ltr"
                                value={d.amount}
                                onChange={e =>
                                  setDrafts({
                                    ...drafts,
                                    [l.returnItemId]: { ...d, amount: e.target.value },
                                  })
                                }
                                aria-invalid={err === 'amount'}
                                className={`${FIELD_CLASSES} mt-1`}
                              />
                            </label>
                            <label className="block text-sm">
                              {t('tierAdjustment.overrideReason')}
                              <input
                                value={d.reason}
                                maxLength={300}
                                onChange={e =>
                                  setDrafts({
                                    ...drafts,
                                    [l.returnItemId]: { ...d, reason: e.target.value },
                                  })
                                }
                                aria-invalid={err === 'reason'}
                                className={`${FIELD_CLASSES} mt-1`}
                              />
                            </label>
                            {err && (
                              <p
                                role="alert"
                                className="text-xs text-destructive-ink sm:col-span-2"
                              >
                                {t(`tierAdjustment.error.${err}`, {
                                  max: formatCurrency(l.standardRefund),
                                })}
                              </p>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            {method === 'original' ? (
              <>
                <p className="text-sm text-foreground">
                  {t('confirmOriginal', { amount: formatCurrency(chosenAmount ?? 0) })}
                </p>
                {(gateway?.walletShare ?? 0) > 0 && (
                  <p className="text-sm text-foreground">
                    {t('confirmOriginalWalletShare', {
                      amount: formatCurrency(gateway?.walletShare ?? 0),
                    })}
                  </p>
                )}
                <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive-ink">
                  {t('confirmIrreversible')}
                </p>
              </>
            ) : method === 'store_credit' && storeCreditToWallet != null ? (
              <p className="text-sm text-foreground">
                {t('confirmWallet', { amount: formatCurrency(storeCreditToWallet) })}
              </p>
            ) : method === 'manual' ? (
              <p className="text-sm text-foreground">
                {t(preview?.recordWallet ? 'confirmRecordOnlyWallet' : 'confirmRecordOnly', {
                  amount: chosenAmount != null ? formatCurrency(chosenAmount) : '—',
                  walletAmount: formatCurrency(preview?.recordWallet ?? 0),
                })}
              </p>
            ) : (
              <p className="text-sm text-foreground">
                {t('confirmManual', {
                  amount: chosenAmount != null ? formatCurrency(chosenAmount) : '—',
                  method: method ? t(`refundMethodOptions.${method}.label`) : '',
                })}
              </p>
            )}
            {method !== 'original' &&
              // recording a card refund already sent moves no wallet money
              !(method === 'manual' && preview?.sentToCard != null) &&
              !(method === 'store_credit' && storeCreditToWallet != null) &&
              (preview?.walletBack ?? 0) > 0 && (
                <p className="text-sm text-foreground">
                  {t('confirmOriginalWalletShare', {
                    amount: formatCurrency(preview?.walletBack ?? 0),
                  })}
                </p>
              )}
          </div>
          <div className="mt-6 flex justify-end gap-3">
            <Button variant="outline" onClick={() => setStep('choose')} disabled={isLoading}>
              {t('back')}
            </Button>
            <Button
              variant={method === 'original' ? 'destructive' : 'default'}
              onClick={() => {
                if (!method) return;
                const fee = feeApplies && deliveryFee ? deliveryFee : undefined;
                if (method === 'manual' && preview?.sentToCard != null)
                  onConfirm(method, undefined, undefined, true);
                else if (overridesKey === '{}' && !fee) onConfirm(method);
                else if (!fee) onConfirm(method, overrides);
                else onConfirm(method, overridesKey === '{}' ? undefined : overrides, fee);
              }}
              disabled={
                isLoading || previewState !== 'ready' || chosenAmount == null || hasDraftErrors
              }
              isLoading={isLoading}
            >
              {method === 'original'
                ? t('confirmSendRefund')
                : method === 'manual'
                  ? t('confirmRecordOnlyButton')
                  : t('refundMethodConfirm')}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}
