'use client';

import { useRef, useState } from 'react';
import { Button } from '@ebda/ui';
import Link from '../../../components/StoreLink';
import { useLanguage } from '../../../contexts/LanguageContext';
import { useStoreUrl } from '../../../contexts/StoreContext';
import type { PaymentState } from '../../../components/commerce/ReceiptPrinter';
import { OpenOrdersNextSteps } from '../_components/OpenOrdersHelp';

/**
 * After ordering (audit change 5): what the shop does now, how to come back to the order without an account or an email, and how to
 * reach the shop. It names no day, call or message: the shop set none of them. Contact links appear only for details the shop has.
 */
export function WhatHappensNext({
  paymentState,
  statusToken,
}: {
  paymentState: PaymentState;
  statusToken: string | null;
}) {
  const { t } = useLanguage();
  const storeUrl = useStoreUrl();
  const root = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no');

  // A payment that failed, or was never checked, has no "next" we could promise.
  if (paymentState === 'failed' || paymentState === 'unknown') return null;
  const waitsForPayment = paymentState !== 'cod' && paymentState !== 'paid';

  const copy = async () => {
    // The rendered link: the right host and language on a shop address, a custom domain and a forwarded one alike.
    const href = root.current?.querySelector<HTMLAnchorElement>('a[href*="/o/"]')?.href;
    try {
      if (!href) throw new Error('no order link');
      await navigator.clipboard.writeText(href);
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  };

  return (
    <section
      ref={root}
      data-testid="what-happens-next"
      className="mx-auto mt-10 max-w-md border-t border-border pt-6 text-start"
    >
      <h2 className="text-lg font-semibold text-foreground">
        {t('What happens next', 'إيه اللي هيحصل دلوقتي')}
      </h2>
      <ol className="mt-3 list-decimal space-y-2 ps-5 text-foreground">
        {waitsForPayment && (
          <li>{t('First, your payment has to be confirmed.', 'الأول لازم دفعتك تتأكد.')}</li>
        )}
        <li>{t('The store reviews and confirms your order.', 'المتجر يراجع طلبك ويأكده.')}</li>
        <li>
          {t('Then the store prepares and ships it.', 'بعد التأكيد، المتجر يجهّز الطلب ويشحنه.')}
        </li>
      </ol>

      {statusToken && (
        <div className="mt-6">
          <p className="text-foreground">
            {t(
              'Save your order link to follow it at any time.',
              'احفظ لينك الطلب عشان تتابعه في أي وقت.'
            )}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2">
            <Button type="button" variant="outline" className="min-h-11" onClick={copy}>
              {copied === 'yes'
                ? t('Link copied', 'اللينك اتنسخ')
                : t('Copy order link', 'انسخ لينك الطلب')}
            </Button>
            <Link
              href={storeUrl(`/o/${encodeURIComponent(statusToken)}`)}
              className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
            >
              {t('Open the order page', 'افتح صفحة الطلب')}
            </Link>
          </div>
          <p role="status" className="text-sm text-muted-foreground">
            {copied === 'failed' &&
              t(
                'The link was not copied. Open the order page and save it from there.',
                'اللينك متنسخش. افتح صفحة الطلب واحفظها من هناك.'
              )}
          </p>
        </div>
      )}

      <div className="mt-4">
        <OpenOrdersNextSteps signedIn={false} />
      </div>
    </section>
  );
}
