'use client';

import { useState, useEffect } from 'react';
import Link from '../../../components/StoreLink';
import { useRouter } from 'next/navigation';
import { Button } from '@ebda/ui';
import { api } from '@/lib/api';
import { MinimalChrome } from '../../../components';
import { useStoreUrl } from '../../../contexts/StoreContext';
import { useLanguage } from '../../../contexts/LanguageContext';
import { OrderToPay } from '../_components/OrderToPay';
import { RetryPaymentButton } from '../_components/RetryPaymentButton';

export default function ErrorClient() {
  const router = useRouter();
  const storeUrl = useStoreUrl();
  const { t } = useLanguage();
  const [isRetrying, setIsRetrying] = useState(false);
  const [orderId, setOrderId] = useState<string | null>(null);
  // With an order, pay is offered ONLY once the payment company said it failed. A gateway can send the shopper here on
  // a 3DS timeout or a slow capture, and "not answered yet" followed by a second payment takes the money twice.
  const [answer, setAnswer] = useState<'asking' | 'failed' | 'unanswered'>('failed');

  // Read URL params + verify the original payment before rendering anything.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const oid = params.get('orderId');
    const pid = params.get('paymentId');
    setOrderId(oid);

    if (!oid) return; // no order to verify — show the generic error state

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setAnswer('asking');
    const ask = async ([wait, ...rest]: number[]) => {
      let status: string | undefined;
      try {
        const verify = await api.verifyOrderPayment(oid, pid ?? undefined);
        if (verify.success) status = verify.data?.paymentStatus;
      } catch {
        // No answer is not a refusal: ask again.
      }
      if (cancelled) return;
      if (status === 'paid') {
        // The payment actually captured: the success page shows the order. Stay "asking" so no error UI flashes.
        const q = new URLSearchParams({ orderId: oid });
        if (pid) q.set('paymentId', pid);
        router.replace(storeUrl(`/checkout/success?${q.toString()}`));
      } else if (status === 'failed') setAnswer('failed');
      else {
        setAnswer('unanswered');
        if (wait !== undefined) timer = setTimeout(() => void ask(rest), wait);
      }
    };
    void ask([5_000, 10_000, 20_000, 40_000]);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [router, storeUrl]);

  function handleRetryPayment() {
    setIsRetrying(true);
    router.push(storeUrl('/checkout'));
  }

  if (answer === 'unanswered') {
    return (
      <MinimalChrome>
        <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center bg-background px-4 py-12">
          <div className="w-full max-w-md rounded-xl border bg-card p-8 text-center shadow-sm">
            <h1 className="text-2xl font-bold text-foreground">
              {t('Payment not confirmed yet', 'الدفع لسه متأكدش')}
            </h1>
            <p role="status" className="mt-2 text-muted-foreground">
              {t(
                "We are still waiting for the payment company. Please don't pay again for now. If this doesn't change, contact the store.",
                'لسه مستنيين رد شركة الدفع. متدفعش تاني دلوقتي. لو مفيش جديد، كلّم المتجر.'
              )}
            </p>
            <Link href={storeUrl('/products')} className="mt-6 block">
              <Button className="w-full" size="lg" variant="outline">
                {t('Continue shopping', 'متابعة التسوق')}
              </Button>
            </Link>
          </div>
        </div>
      </MinimalChrome>
    );
  }

  if (answer === 'asking') {
    return (
      <MinimalChrome>
        <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center bg-background px-4 py-12">
          <div className="w-full max-w-md text-center">
            <div className="rounded-xl border bg-card p-8 shadow-sm">
              <div className="mx-auto h-10 w-10 animate-spin rounded-full border-2 border-muted border-t-primary" />
              <p className="mt-6 text-muted-foreground">
                {t('Confirming your payment…', 'بنأكد الدفع…')}
              </p>
            </div>
          </div>
        </div>
      </MinimalChrome>
    );
  }

  return (
    <MinimalChrome>
      <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center bg-background px-4 py-12">
        <div className="w-full max-w-md text-center">
          <div className="rounded-xl border bg-card p-8 shadow-sm">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-destructive/20">
              <svg
                className="h-8 w-8 text-destructive-ink"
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

            <h1 className="mt-6 text-2xl font-bold text-foreground">
              {t('Payment could not be processed', 'تعذرت معالجة الدفع')}
            </h1>
            <p className="mt-2 text-muted-foreground">
              {t(
                'Something went wrong during checkout. Please try again or contact support if the problem persists.',
                'حصل خطأ في الدفع. جرّب تاني أو كلّم الدعم لو المشكلة فضلت.'
              )}
            </p>

            <div className="mt-8 flex flex-col gap-3">
              {/* With an order: pay THAT order again. Without one there is nothing to resume: back to checkout. */}
              {orderId ? (
                <OrderToPay orderId={orderId}>
                  <RetryPaymentButton
                    orderId={orderId}
                    label={t('Retry Payment', 'إعادة محاولة الدفع')}
                  />
                </OrderToPay>
              ) : (
                <Button
                  className="w-full"
                  size="lg"
                  onClick={handleRetryPayment}
                  isLoading={isRetrying}
                >
                  {t('Retry Payment', 'إعادة محاولة الدفع')}
                </Button>
              )}

              <Link href={storeUrl('/cart')} className="inline-block">
                <Button className="w-full" size="lg" variant="outline">
                  {t('Return to Cart', 'العودة إلى السلة')}
                </Button>
              </Link>
            </div>
          </div>
        </div>
      </div>
    </MinimalChrome>
  );
}
