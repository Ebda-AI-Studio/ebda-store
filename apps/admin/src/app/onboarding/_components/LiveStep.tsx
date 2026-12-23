'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, Circle } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/Button';
import {
  BRAND,
  buildStoreShareMessage,
  formatMoney,
  getLook,
  TEMPLATE_FAMILIES,
  waMeShareLink,
} from '@ebda/shared';
import { apiPost } from '../../../lib/api';
import { useT } from '@/i18n/useT';
import { EnableOrderAlertsButton } from '@/components/EnableOrderAlertsButton';
import { StepFrame } from './StepFrame';
import type { DeliveryChoice, OnboardingStore, StepKey } from './types';
import { useLocale } from 'next-intl';

/**
 * F6: the summary names what the merchant picked, never a translation key. `store.look` is the registry look id
 * (`qamar.atelier`); `store.template` is the skin (`qamar`), which is NOT a look id, so reading the look from it showed
 * "—" for every store. A store with no look yet falls back to its template family's name.
 */
function chosenLookName(
  look: string | null | undefined,
  template: string | null | undefined,
  locale: 'ar' | 'en'
): string {
  const picked = getLook(look);
  if (picked) return picked.name[locale];
  const family = TEMPLATE_FAMILIES.find(f => f.id === template || f.skin === template);
  if (family) return locale === 'ar' ? family.labelAr : family.labelEn;
  return '—';
}

interface LiveResult {
  id: string;
  name: string;
  host: string;
  url: string;
}

interface ChecklistRow {
  key: string;
  /** `delivery` is the question inside the payment step. */
  step: Extract<StepKey, 'store' | 'template' | 'product' | 'payment'> | 'delivery';
  title: string;
  value: string;
  done: boolean;
  /** The button's words when "Edit" does not fit (nothing is set yet). */
  action?: string;
}

export function LiveStep({
  store,
  productCount,
  paymentDone,
  delivery,
  onBack,
  onEdit,
  onGoToBilling,
  onDeliveryMissing,
}: {
  store: OnboardingStore;
  productCount: number;
  /** At least one customer payment method is on (the payment step saved, or the store's seeded cash on delivery). */
  paymentDone: boolean;
  delivery: DeliveryChoice;
  onBack: () => void;
  /** Jump to the step a checklist row belongs to. */
  onEdit: (step: ChecklistRow['step']) => void;
  onGoToBilling: () => void;
  /** The server refused for a missing delivery price: what this page knew about delivery is out of date. */
  onDeliveryMissing: () => void;
}) {
  const t = useT('onboarding.flow.live');
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [live, setLive] = useState<LiveResult | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Read after mount (never during render) so the server and the first client paint agree.
  const [onIphone, setOnIphone] = useState(false);
  useEffect(() => {
    const nav = window.navigator;
    // iPadOS reports itself as a Mac with a touch screen; an app already opened from the Home Screen needs no step
    const apple =
      /iPhone|iPad/.test(nav.userAgent) ||
      (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
    const standalone =
      (nav as Navigator & { standalone?: boolean }).standalone === true ||
      (typeof window.matchMedia === 'function' &&
        window.matchMedia('(display-mode: standalone)').matches);
    setOnIphone(apple && !standalone);
  }, []);
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    []
  );

  async function handlePublish() {
    setError('');
    setErrorCode('');
    setPublishing(true);
    const { data, error: apiError } = await apiPost<{ store: LiveResult }>(
      `/api/v1/onboarding/stores/${store.id}/go-live`
    );
    setPublishing(false);
    if (apiError || !data) {
      // 402s (payment method required, trial over, ...) and the missing delivery price carry a localized message.
      const says = apiError?.status === 402 || apiError?.code === 'DELIVERY_PRICE_REQUIRED';
      setError(says && apiError.message ? apiError.message : t('publishFailed'));
      setErrorCode(apiError?.code ?? '');
      if (apiError?.code === 'DELIVERY_PRICE_REQUIRED') onDeliveryMissing();
      return;
    }
    setLive(data.store);
  }

  async function handleCopy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard can be unavailable (insecure context); the link is visible anyway.
    }
  }

  if (live) {
    return (
      <div className="space-y-6 pb-2">
        <h2 className="text-3xl font-semibold text-foreground">{t('doneTitle')}</h2>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <bdi
            dir="ltr"
            data-testid="live-link"
            className="min-w-0 break-all text-2xl font-semibold text-foreground sm:text-3xl"
          >
            {live.host}
          </bdi>
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="shrink-0"
            onClick={() => void handleCopy(live.url)}
          >
            {copied ? (
              <>
                <Check className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                {t('copied')}
              </>
            ) : (
              t('copy')
            )}
          </Button>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row">
          <Link
            href={`/stores/${live.id}`}
            className={buttonVariants({
              variant: 'default',
              size: 'lg',
              className: 'justify-center',
            })}
          >
            {t('dashboard')}
          </Link>
          <a
            href={live.url}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({
              variant: 'outline',
              size: 'lg',
              className: 'justify-center',
            })}
          >
            {t('visit')}
          </a>
          <a
            href={waMeShareLink(
              buildStoreShareMessage({
                locale,
                storeName: live.name,
                url: live.url,
              })
            )}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({
              variant: 'outline',
              size: 'lg',
              className: 'justify-center',
            })}
          >
            {t('whatsapp')}
          </a>
        </div>
        {/* Register row 3245: the first order should not be missed, so the alert is offered right here, once the shop is open */}
        <div className="space-y-3" data-testid="live-order-alerts">
          <EnableOrderAlertsButton />
          {onIphone && (
            <div
              data-testid="live-iphone-step"
              className="rounded-lg border border-border bg-card p-4 text-sm leading-relaxed text-muted-foreground"
            >
              <p className="font-semibold text-foreground">{t('iphoneStepTitle')}</p>
              <p className="mt-1">{t('iphoneStep', { host: BRAND.domains.orders })}</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  const rows: ChecklistRow[] = [
    {
      key: 'name',
      step: 'store',
      title: t('checklistName'),
      value: store.name,
      done: store.name.trim().length > 0,
    },
    {
      key: 'look',
      step: 'template',
      title: t('checklistTemplate'),
      value: chosenLookName(store.look, store.template, locale),
      done: Boolean(store.look ?? store.template),
    },
    {
      key: 'products',
      step: 'product',
      title: productCount > 0 ? t('checklistProduct') : '',
      value: productCount > 0 ? String(productCount) : t('noProducts'),
      done: productCount > 0,
    },
    {
      key: 'payment',
      step: 'payment',
      title: t('checklistPayment'),
      value: paymentDone ? t('paymentOn') : t('paymentOff'),
      done: paymentDone,
    },
    {
      key: 'delivery',
      step: 'delivery',
      title: t('checklistDelivery'),
      value:
        delivery.mode === 'one_price'
          ? t('deliveryOnePrice', { price: formatMoney(delivery.feeMinor, locale) })
          : t(
              delivery.mode === 'free'
                ? 'deliveryFree'
                : delivery.mode === 'custom'
                  ? 'deliveryCustom'
                  : 'deliveryMissing'
            ),
      done: delivery.mode !== 'none',
      action: delivery.mode === 'none' ? t('setDelivery') : undefined,
    },
  ];

  return (
    <StepFrame
      step="live"
      onBack={onBack}
      primary={{
        label: publishing ? t('publishing') : t('publish'),
        onClick: handlePublish,
        disabled: publishing,
        loading: publishing,
      }}
    >
      {error && (
        <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink">
          <p>{error}</p>
          {errorCode === 'PAYMENT_METHOD_REQUIRED' && (
            <Button type="button" variant="link" className="mt-2 underline" onClick={onGoToBilling}>
              {t('addPayment')}
            </Button>
          )}
          {errorCode === 'DELIVERY_PRICE_REQUIRED' && (
            <Button
              type="button"
              variant="link"
              className="mt-2 underline"
              onClick={() => onEdit('delivery')}
            >
              {t('setDelivery')}
            </Button>
          )}
        </div>
      )}
      <ul className="divide-y divide-border rounded-lg border border-border">
        {rows.map(row => {
          const Icon = row.done ? Check : Circle;
          return (
            <li
              key={row.key}
              data-done={row.done}
              className="flex min-h-12 items-center gap-3 px-4 py-1 data-[done=false]:py-3"
            >
              <Icon
                className={`h-5 w-5 shrink-0 ${row.done ? 'text-success-ink' : 'text-muted-foreground'}`}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <p className="min-w-0 flex-1 text-base">
                {row.title && <span className="font-medium text-foreground">{row.title} </span>}
                <span className="text-muted-foreground">{row.value}</span>
              </p>
              <Button
                type="button"
                variant="link"
                aria-label={row.action ?? `${t('edit')} ${row.title || row.value}`}
                onClick={() => onEdit(row.step)}
              >
                {row.action ?? t('edit')}
              </Button>
            </li>
          );
        })}
      </ul>
    </StepFrame>
  );
}
