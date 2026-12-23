'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale } from 'next-intl';
import { apiGet } from '../../lib/api';
import { readAgainIfItFails } from '../../lib/retry-read';
import { useT } from '../../i18n/useT';
import { billingNotice, noticeText } from './notice';
import { SupportLink } from './SupportLink';
import type { BillingInfo } from './types';

/**
 * An unseen ::before makes each banner link 44px tall to tap (row 3792). The banner's py-3 keeps that area inside the
 * banner: any part reaching below it is painted over by the top bar.
 */
const BANNER_LINK =
  "relative font-medium underline before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']";

/**
 * One-line, store-wide billing banner (suspension, overdue, due within 7
 * days) linking to the billing page. Fetches the billing state when the store
 * changes and again each time the merchant leaves the billing page (a payment
 * there changes the banner); makes no request ON the billing page, where it is
 * hidden because the page shows the full notice itself and asks for the same data.
 */
export function BillingStatusBanner({ storeId }: { storeId: string }) {
  const t = useT('billing.notice');
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const pathname = usePathname() ?? '';
  const [billing, setBilling] = useState<{
    storeId: string;
    info: BillingInfo;
    storeStatus: string | null;
  } | null>(null);

  // The billing page asks for the same data itself and the banner is hidden there: one request on a fresh load of it.
  const onBillingPage = pathname.endsWith('/billing');
  useEffect(() => {
    if (!storeId || onBillingPage) return;
    let cancelled = false;
    void readAgainIfItFails(
      () =>
        apiGet<{ billing?: BillingInfo; storeStatus?: string | null }>(
          `/api/v1/stores/${storeId}/billing`
        ),
      () => cancelled
    ).then(({ data }) => {
      if (!cancelled && data?.billing) {
        setBilling({ storeId, info: data.billing, storeStatus: data.storeStatus ?? null });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [storeId, onBillingPage]);

  if (onBillingPage) return null;
  const info = billing?.storeId === storeId ? billing.info : null;
  const kind = billingNotice(info, billing?.storeId === storeId ? billing.storeStatus : null);
  if (!info || !kind) return null;

  const { title } = noticeText(kind, info, t, locale);
  const urgent =
    kind === 'suspended' ||
    kind === 'unpaid' ||
    kind === 'receiptRejected' ||
    kind === 'overdue' ||
    kind === 'graceEnding' ||
    kind === 'overStoreLimit';
  return (
    <div
      role={urgent ? 'alert' : 'status'}
      className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm lg:ms-72 ${
        urgent ? 'bg-destructive/10 text-destructive-ink' : 'bg-warning/10 text-warning-ink'
      }`}
    >
      <span>{title}</span>
      <span className="flex flex-wrap gap-x-4">
        <Link href={`/stores/${storeId}/billing`} className={BANNER_LINK}>
          {t('view')}
        </Link>
        {urgent && (
          <SupportLink
            whatsappUrl={info.supportWhatsappUrl}
            email={info.supportEmail}
            className={BANNER_LINK}
          />
        )}
      </span>
    </div>
  );
}
