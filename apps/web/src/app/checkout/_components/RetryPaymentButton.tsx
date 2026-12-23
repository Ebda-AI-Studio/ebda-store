'use client';

import { useState } from 'react';
import { Button } from '@ebda/ui';
import { api } from '@/lib/api';
import Link from '../../../components/StoreLink';
import { useStore, useStoreUrl } from '../../../contexts/StoreContext';
import { useLanguage } from '../../../contexts/LanguageContext';
import { handlePaymentCreateResult, type PaymentCreateResult } from '../_lib/paymentResult';
import { rememberPendingOrder } from '../_lib/pendingOrder';
import { PAY_REFUSAL_WORDS } from '../../../lib/pay-refusal';

/** The methods `/payments/create` accepts; anything else is left out and the gateway's own page offers them. */
const METHODS = ['card', 'meeza', 'wallet', 'valu', 'payatfawry'];

type OrderPayment = { provider: string; method?: string | null; createdAt?: string };

/**
 * Opens payment again for an order that already exists. It never places a second order: the server keeps a declined order
 * open, and `/payments/create` takes its id.
 */
export function RetryPaymentButton({
  orderId,
  label,
  className,
  fallbackProvider,
  shownAbove,
}: {
  orderId: string;
  /** The refusal the page already shows above the button: it is not said twice. */
  shownAbove?: string;
  /** `provider` or `provider:method`, for an order that has no payment yet (its answer was lost). */
  fallbackProvider?: string;
  label?: string;
  className?: string;
}) {
  const { store } = useStore();
  const storeUrl = useStoreUrl();
  const { t } = useLanguage();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);

  async function retry() {
    setBusy(true);
    setMessage(null);
    const go = (path: string) => window.location.assign(storeUrl(path));
    const successPath = `/checkout/success?orderId=${orderId}`;
    try {
      const found = await api.getOrder(orderId);
      const order = found.success
        ? (found.data?.order as unknown as { payments?: OrderPayment[] } | undefined)
        : undefined;
      // Newest first. A guest's copy carries no dates: then the last one the server listed.
      const newest = [...(order?.payments ?? [])]
        .reverse()
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
      const [provider, method] = (fallbackProvider ?? '').split(':');
      const last = newest ?? (provider ? { provider, method } : undefined);
      if (!last) throw new Error('NO_PAYMENT');
      const result = (await api.post('/payments/create', {
        orderId,
        provider: last.provider,
        ...(last.method && METHODS.includes(last.method) ? { method: last.method } : {}),
        successUrl: storeUrl(successPath),
        errorUrl: storeUrl(`/checkout/error?orderId=${orderId}`),
      })) as PaymentCreateResult & { data?: { transactionId?: string } };
      handlePaymentCreateResult(result, {
        clearSavedCheckout: () => {},
        goToCodSuccess: () => go(`${successPath}&cod=1`),
        goToInstapay: () => go(`${successPath}&instapay=1`),
        goToReferenceCode: code => go(`${successPath}&ref=${encodeURIComponent(code)}`),
        goToGateway: paymentUrl => {
          const transaction = result.data?.transactionId;
          if (store?.id && transaction) rememberPendingOrder(store.id, orderId, transaction);
          window.location.assign(paymentUrl);
        },
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'ORDER_ALREADY_PAID') {
        go(successPath);
        return;
      }
      setClosed(code === 'ORDER_NOT_PAYABLE');
      setMessage(
        code === 'ORDER_NOT_PAYABLE'
          ? t(
              'This order was cancelled or refunded, so it cannot be paid. Please place a new order.',
              'الطلب ده اتلغى أو فلوسه رجعت، فمش هينفع يتدفع. اعمل طلب جديد.'
            )
          : PAY_REFUSAL_WORDS[code]
            ? code === shownAbove
              ? null
              : t(...PAY_REFUSAL_WORDS[code]!)
            : // Cash opens no payment page: what failed is the confirmation.
              fallbackProvider?.startsWith('cod')
              ? t(
                  "We couldn't confirm your order. Try again or contact the store.",
                  'معرفناش نأكد طلبك. جرّب تاني أو كلّم المتجر.'
                )
              : t(
                  "We couldn't open the payment page. Try again or contact the store.",
                  'معرفناش نفتح صفحة الدفع. جرّب تاني أو كلّم المتجر.'
                )
      );
      setBusy(false);
    }
  }

  return (
    <div className={className}>
      <Button size="lg" className="w-full" onClick={() => void retry()} isLoading={busy}>
        {label ?? t('Try payment again', 'إعادة محاولة الدفع')}
      </Button>
      {message && (
        <p role="alert" className="mt-2 text-sm text-muted-foreground">
          {message}
        </p>
      )}
      {/* The cart may be empty by now (the order took it): the shop is always somewhere to go. */}
      {closed && (
        <Link href={storeUrl('/products')} className="mt-2 inline-block underline">
          {t('Continue shopping', 'متابعة التسوق')}
        </Link>
      )}
    </div>
  );
}
