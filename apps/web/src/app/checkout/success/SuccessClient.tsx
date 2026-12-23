'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from '../../../components/StoreLink';
import { Button } from '@ebda/ui';
import { api, type Order } from '@/lib/api';
import { MinimalChrome } from '../../../components';
import { WaMeCodConfirmButton, useOrderQuestionHref } from '../../../templates/shared/WaMeButtons';
import { useDeliveryWindow } from '../../../components/commerce/DeliveryChip';
import { recallPendingOrder, forgetPendingOrder } from '../_lib/pendingOrder';
import { OrderAddressLine, OrderToPay } from '../_components/OrderToPay';
import { RetryPaymentButton } from '../_components/RetryPaymentButton';
import { InstapayCard } from './InstapayCard';
import { FawryReferenceCard } from './FawryReferenceCard';
import { WhatHappensNext } from './WhatHappensNext';
import { useStore, useStoreUrl } from '../../../contexts/StoreContext';
import { useOptionalAuth } from '../../../contexts/AuthContext';
import { useCart } from '../../../contexts/CartContext';
import { trackPurchase } from '../../../components/MarketingPixels';
import { firePurchasePixelOnce } from '../../../lib/purchase-pixel-guard';
import { useLanguage } from '../../../contexts/LanguageContext';
import { useLastListing } from '../../../hooks/useLastListing';
import { ReceiptPrinter, type PaymentState } from '../../../components/commerce/ReceiptPrinter';
import { catalogueItemId, fromMinor, REGION } from '@ebda/shared';

// Payment verification outcome that drives the truthful headline/icon.
//   verifying → we're asking the API to confirm with the gateway
//   paid      → provider confirmed PAID
//   pending   → provider hasn't reported a final status yet
//   failed    → provider reported failed/expired/cancelled
//   cod       → cash on delivery (no gateway to verify)
//   awaiting  → InstaPay: the customer transfers, the merchant confirms (no gateway)
//   unknown   → verify couldn't run (no orderId / network) — neutral copy
// (The type lives with ReceiptPrinter, whose status line renders it.)

function SuccessContent() {
  const searchParams = useSearchParams();
  const urlOrderId = searchParams?.get('orderId');
  // The API's gateway callback: it knows the gateway's transaction number only, and `state=pending` while unanswered.
  const transaction = searchParams?.get('transaction');
  const isWaiting = searchParams?.get('state') === 'pending';
  const isCod = !isWaiting && searchParams?.get('cod') === '1';
  const isInstapay = !isWaiting && searchParams?.get('instapay') === '1';
  // A Fawry reference code (the customer pays it in cash at an outlet, hours later). A plain
  // code only: anything else in the URL is ignored.
  const rawRef = searchParams?.get('ref') ?? '';
  const fawryRef = /^[A-Za-z0-9-]{4,32}$/.test(rawRef) ? rawRef : null;
  // A gateway may append its payment id to the success URL on return; the
  // casing varies (`paymentId` vs `Id`). Forward it to the API for the
  // audit trail — authorization rides on the order UUID, not this value.
  const returnPaymentId = searchParams?.get('paymentId') || searchParams?.get('Id') || undefined;
  const storeUrl = useStoreUrl();
  const continueShoppingHref = useLastListing();
  const { store } = useStore();
  const auth = useOptionalAuth();
  const { clearCart } = useCart();
  const { t } = useLanguage();
  // A transaction number can be guessed, so it never names an order: only the browser that placed one knows which.
  // Kept for the life of the page: the stored copy is dropped once the answer is final.
  const recalled = useRef<string | null>(null);
  if (!urlOrderId && transaction && store?.id) {
    recalled.current ??= recallPendingOrder(store.id, transaction);
  }
  const orderId = urlOrderId ?? recalled.current;

  const [order, setOrder] = useState<Order | null>(null);
  // STORE-QA-41: a guest has no account page; the API hands a signed view-only status link for THEIR order.
  const [statusToken, setStatusToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // S-02: the receipt repeats the delivery window of the order's own shipping
  // zone (clock starts at the order's date; the longest made-to-order lead time
  // on the order; no window when the address matches no zone) and offers WhatsApp.
  const orderLead = order
    ? Math.max(0, ...order.items.map(i => i.product?.leadTimeDays ?? 0))
    : null;
  const deliveryWindow = useDeliveryWindow({
    from: order ? new Date(order.createdAt) : null,
    leadTimeDays: orderLead,
    // The ORDER's zone, never the fastest one (W1c review I4).
    address: order ? (order.shippingAddress ?? {}) : null,
  });
  const whatsappHref = useOrderQuestionHref(order?.orderNumber);
  const [paymentState, setPaymentState] = useState<PaymentState>(
    isCod ? 'cod' : isInstapay || fawryRef ? 'awaiting' : isWaiting ? 'pending' : 'verifying'
  );

  // Nothing more will be asked: the waiting ring stops turning.
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    if (store?.id && orderId && (paymentState === 'paid' || paymentState === 'failed')) {
      // With the stored copy gone, a reload of `state=pending` would say "not confirmed" about an answered payment:
      // leave the address every answered return has FIRST, then forget.
      if (isWaiting) {
        const answered = `${window.location.pathname}?orderId=${encodeURIComponent(orderId)}`;
        window.history.replaceState(window.history.state, '', answered);
      }
      forgetPendingOrder(store.id, orderId);
    }
  }, [store?.id, orderId, paymentState, isWaiting]);

  // The cart is emptied only for an order that is paid, cash on delivery, or waiting for a confirmation. A refused payment
  // (or a visit that names no order) keeps it.
  const keepsCart =
    paymentState === 'failed' || paymentState === 'unknown' || paymentState === 'verifying';
  useEffect(() => {
    if (!keepsCart) clearCart();
  }, [keepsCart, clearCart]);

  useEffect(() => {
    if (!orderId) {
      setIsLoading(false);
      setPaymentState(prev => (prev === 'cod' ? 'cod' : isWaiting ? 'pending' : 'unknown'));
      setStopped(true);
      return;
    }
    setStopped(false);

    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    // A payment still unanswered is asked about again, a few times, so the page can show the final state.
    function askAgain(delays: number[]) {
      const [wait, ...rest] = delays;
      if (cancelled) return;
      if (wait === undefined) return setStopped(true);
      retry = setTimeout(async () => {
        const verify = await api.verifyOrderPayment(orderId!, returnPaymentId).catch(() => null);
        if (cancelled) return;
        const s = verify?.success ? verify.data?.paymentStatus : undefined;
        if (s === 'paid' || s === 'failed') {
          setPaymentState(s);
          if (s === 'paid') void loadOrder();
        } else {
          askAgain(rest);
        }
      }, wait);
    }

    async function run() {
      // For online payments, verify-on-return FIRST so the page tells the
      // truth (paid vs pending vs failed) instead of always claiming
      // "confirmed". This is the reliable confirmation path — it also
      // triggers the same server-side fanout (email/push/accounting) the
      // missed webhook would have. Idempotent + safe to call on reload.
      let unanswered = false;
      if (!isCod && !isInstapay) {
        unanswered = true;
        try {
          const verify = await api.verifyOrderPayment(orderId!, returnPaymentId);
          if (!cancelled && verify.success && verify.data) {
            const s = verify.data.paymentStatus;
            unanswered = s !== 'paid' && s !== 'failed' && !fawryRef;
            // An unpaid Fawry reference code is not "being confirmed": it is waiting for the
            // customer to pay it at an outlet.
            setPaymentState(
              s === 'paid' ? 'paid' : s === 'failed' ? 'failed' : fawryRef ? 'awaiting' : 'pending'
            );
          } else if (!cancelled) {
            setPaymentState(fawryRef ? 'awaiting' : 'pending');
          }
        } catch {
          // Verification network error — show pending (truthful: we don't
          // know yet). The webhook backup + the customer's order page will
          // still reflect the real status once it settles.
          if (!cancelled) setPaymentState(fawryRef ? 'awaiting' : 'pending');
        }
      }

      await loadOrder();
      // A Fawry code is paid hours later at an outlet: nothing to poll for.
      if (unanswered && !fawryRef) askAgain([5_000, 10_000, 20_000, 40_000]);
    }

    async function loadOrder() {
      try {
        const result = await api.getOrder(orderId!);
        if (!cancelled && result.success && result.data) {
          const fetchedOrder = result.data.order;
          setOrder(fetchedOrder);
          setStatusToken(result.data.statusToken ?? null);

          // Only fire the Purchase pixel for a CONFIRMED sale — COD orders
          // (committed) or online orders the provider reported paid. Don't
          // attribute revenue for a pending/failed gateway return.
          const confirmed = isCod || fetchedOrder.paymentStatus === 'paid';
          // (An InstaPay order is not a sale until the merchant confirms the transfer: paymentStatus stays unpaid.)
          // Once per ORDER, not per mount: a refresh or a re-opened success
          // link must not report the sale again (#1346). The order is marked
          // only when a pixel library actually received it — before marketing
          // consent none is loaded, and the reload after "Accept" must still
          // report the sale.
          if (confirmed) {
            firePurchasePixelOnce(fetchedOrder.id, () =>
              trackPurchase({
                orderId: fetchedOrder.id,
                contentIds: fetchedOrder.items.map(item =>
                  catalogueItemId({ productId: item.productId, variantId: item.variantId })
                ),
                numItems: fetchedOrder.items.reduce((sum, item) => sum + item.quantity, 0),
                value: fromMinor(fetchedOrder.total),
                currency: REGION.currency,
              })
            );
          }
        }
      } catch {
        // Non-critical - page still works without order details
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    run();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  // Truthful headline + sub-copy per verified state.
  const heading =
    paymentState === 'awaiting' && fawryRef
      ? t('Waiting for your payment', 'بانتظار الدفع')
      : paymentState === 'awaiting'
        ? t('Waiting for your transfer', 'بانتظار التحويل')
        : paymentState === 'failed'
          ? t('Payment not completed', 'الدفع مكملش')
          : paymentState === 'pending'
            ? t('Payment not confirmed yet', 'الدفع لسه متأكدش')
            : t('Thank you for your order!', 'شكراً لطلبك!');

  const subCopy =
    paymentState === 'awaiting' && fawryRef
      ? t(
          'Your order is held for you. Pay the reference code below at any Fawry outlet.',
          'طلبك محجوز ليك. ادفع كود الدفع اللي تحت في أي منفذ فوري.'
        )
      : paymentState === 'awaiting'
        ? t(
            'Your order is held for you. Transfer the amount below and the store will confirm it.',
            'طلبك محجوز ليك. حوّل المبلغ اللي تحت والمتجر هيأكده.'
          )
        : paymentState === 'failed'
          ? t(
              'We could not confirm your payment. If you were charged, it will be reconciled shortly — otherwise please try again.',
              'معرفناش نأكد الدفع. لو المبلغ اتخصم هيتسوّى قريب، ولو لأ جرّب تاني.'
            )
          : paymentState === 'pending'
            ? t(
                "We are still waiting for the payment company. Please don't pay again for now. If this doesn't change, contact the store.",
                'لسه مستنيين رد شركة الدفع. متدفعش تاني دلوقتي. لو مفيش جديد، كلّم المتجر.'
              )
            : isCod
              ? t(
                  'Your order has been placed. Please have the payment ready when your order is delivered.',
                  'طلبك اتسجل. جهّز المبلغ لما الطلب يوصلك.'
                )
              : paymentState === 'paid'
                ? t(
                    'Your payment is confirmed and the store has your order.',
                    'دفعتك اتأكدت وطلبك عند المتجر.'
                  )
                : paymentState === 'verifying'
                  ? t('We are checking your payment now.', 'بنراجع دفعتك دلوقتي.')
                  : // `unknown`: nothing was checked, so nothing is claimed about the money.
                    auth?.isAuthenticated
                    ? t(
                        'You can check the status of your order and payment from your account.',
                        'تقدر تتابع حالة طلبك ودفعتك من حسابك.'
                      )
                    : t(
                        'To check your order and payment, contact the store.',
                        'عشان تطمّن على طلبك ودفعتك، كلّم المتجر.'
                      );

  // The receipt printer owns the confirmation moment (Task 10 ruling): while
  // it renders (loading or loaded) the hero icon and the COD banner step aside,
  // since its status line says the same thing. If the order could not be
  // loaded there is no receipt to carry the message, so they come back.
  const showReceipt = order !== null || isLoading;
  // `/account/orders` asks a guest to sign in and there is no order lookup, so a guest gets this link only with their order's own.
  const orderStatusHref = statusToken
    ? `/o/${encodeURIComponent(statusToken)}`
    : auth?.isAuthenticated
      ? '/account/orders'
      : null;

  return (
    <MinimalChrome>
      <div className="mx-auto max-w-2xl px-4 py-16 sm:px-6 lg:px-8" data-transactional>
        <div className="text-center">
          {/* Status icon \u2014 reflects the VERIFIED payment state, not an
              unconditional checkmark. */}
          {showReceipt ? null : paymentState === 'verifying' ||
            paymentState === 'pending' ||
            paymentState === 'awaiting' ? (
            <div
              data-testid="success-hero-icon"
              className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-warning/15"
            >
              {stopped && paymentState === 'pending' ? (
                // A ring standing still reads as a frozen page: once nothing more is asked, a clock.
                <svg
                  data-testid="success-waiting-clock"
                  aria-hidden="true"
                  className="h-10 w-10 text-warning-ink"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 7v5l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
              ) : (
                <div className="h-9 w-9 animate-spin rounded-full border-4 border-warning border-t-transparent" />
              )}
            </div>
          ) : paymentState === 'failed' ? (
            <div
              data-testid="success-hero-icon"
              className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-[hsl(var(--destructive,0_84%_60%))]/15"
            >
              <svg
                className="h-10 w-10 text-[hsl(var(--destructive,0_84%_60%))]"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </div>
          ) : (
            <div
              data-testid="success-hero-icon"
              className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-success/20"
            >
              <svg
                className="h-10 w-10 text-success-ink"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M5 13l4 4L19 7"
                />
              </svg>
            </div>
          )}

          <h1 className={`${showReceipt ? '' : 'mt-6 '}text-3xl font-bold text-foreground`}>
            {heading}
          </h1>
          <p className="mt-2 text-lg text-muted-foreground">{subCopy}</p>

          {isCod && !showReceipt && (
            <div
              data-testid="success-cod-banner"
              className="mt-4 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3"
            >
              <p className="text-sm font-medium text-warning-ink">
                {t(
                  'Cash on delivery — pay when your order arrives',
                  'الدفع عند الاستلام — ادفع لما طلبك يوصلك'
                )}
              </p>
            </div>
          )}

          {isInstapay && orderId && (
            <InstapayCard
              orderId={orderId}
              onStatus={s =>
                setPaymentState(s === 'awaiting' ? 'awaiting' : s === 'paid' ? 'paid' : 'failed')
              }
            />
          )}

          {fawryRef && <FawryReferenceCard code={fawryRef} />}

          {isCod && order && (
            <WaMeCodConfirmButton order={order} className="mx-auto mt-6 max-w-md" />
          )}

          {showReceipt ? (
            <ReceiptPrinter
              order={order}
              paymentState={paymentState}
              store={store}
              loading={isLoading}
              deliveryWindow={deliveryWindow}
              whatsappHref={whatsappHref}
            />
          ) : paymentState === 'failed' || !orderId ? null : (
            // With no order named (another browser, or a bare address) we do not know that one was received.
            <p className="mt-8 text-sm text-muted-foreground">
              {auth?.isAuthenticated
                ? t(
                    'Your order has been received. You can track its status anytime from your account.',
                    'طلبك وصلنا. تقدر تتابع حالته في أي وقت من حسابك.'
                  )
                : t(
                    'Your order has been received. If you have a question about it, contact the store.',
                    'طلبك وصلنا. لو عندك سؤال عنه، كلّم المتجر.'
                  )}
            </p>
          )}

          {/* The receipt shows the goods and the total; before paying again the shopper also sees where it goes. */}
          {paymentState === 'failed' && order && (
            <div className="mt-4">
              <OrderAddressLine order={order} />
            </div>
          )}
          {/* The order could not be read: no amount on screen, so no pay button until it is. */}
          {paymentState === 'failed' && orderId && !order && !isLoading && (
            <div className="mt-6">
              <OrderToPay orderId={orderId}>
                <RetryPaymentButton orderId={orderId} />
              </OrderToPay>
            </div>
          )}

          <div
            data-success-actions
            className="mt-8 flex flex-col items-center gap-4 sm:flex-row sm:justify-center"
          >
            {paymentState === 'failed' && orderId ? (
              order && <RetryPaymentButton orderId={orderId} className="w-full sm:w-64" />
            ) : (
              <Link href={continueShoppingHref} className="w-full sm:w-64">
                <Button size="lg" className="w-full">
                  {t(
                    'Continue shopping',
                    '\u0645\u062a\u0627\u0628\u0639\u0629 \u0627\u0644\u062a\u0633\u0648\u0642'
                  )}
                </Button>
              </Link>
            )}
            {orderStatusHref && (
              <Link href={storeUrl(orderStatusHref)} className="w-full sm:w-64">
                <Button size="lg" variant="outline" className="w-full">
                  {t(
                    'View order status',
                    '\u0639\u0631\u0636 \u062d\u0627\u0644\u0629 \u0627\u0644\u0637\u0644\u0628'
                  )}
                </Button>
              </Link>
            )}
          </div>

          {/* after the order answered: it brings the order link, and the receipt above has its height */}
          {!isLoading && <WhatHappensNext paymentState={paymentState} statusToken={statusToken} />}

          <p className="mt-8 text-sm text-muted-foreground">
            {t('Questions about your order?', 'عندك سؤال عن طلبك؟')}{' '}
            <Link
              href={storeUrl('/contact')}
              className="relative text-primary underline underline-offset-4 before:absolute before:-inset-y-4 before:inset-x-0 before:content-['']"
            >
              {t(
                'Contact support',
                '\u062a\u0648\u0627\u0635\u0644 \u0645\u0639 \u0627\u0644\u062f\u0639\u0645'
              )}
            </Link>
          </p>
        </div>
      </div>
    </MinimalChrome>
  );
}

export default function SuccessClient() {
  return (
    <Suspense
      fallback={
        <MinimalChrome>
          <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center">
            <div className="h-12 w-12 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          </div>
        </MinimalChrome>
      }
    >
      <SuccessContent />
    </Suspense>
  );
}
