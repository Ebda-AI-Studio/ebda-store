'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, Circle } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/Button';
import {
  buildStoreShareMessage,
  getLook,
  TEMPLATE_FAMILIES,
  resolveDefaultLanguage,
  waMeShareLink,
} from '@ebda/shared';
import { apiPost } from '../../../lib/api';
import { useT } from '@/i18n/useT';
import { StepFrame } from './StepFrame';
import type { OnboardingStore, StepKey } from './types';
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
  step: Extract<StepKey, 'store' | 'template' | 'product' | 'payment'>;
  title: string;
  value: string;
  done: boolean;
}

export function LiveStep({
  store,
  productCount,
  paymentDone,
  onBack,
  onEdit,
  onGoToBilling,
}: {
  store: OnboardingStore;
  productCount: number;
  /** At least one customer payment method is on (the payment step saved, or the store's seeded cash on delivery). */
  paymentDone: boolean;
  onBack: () => void;
  /** Jump to the step a checklist row belongs to. */
  onEdit: (step: ChecklistRow['step']) => void;
  onGoToBilling: () => void;
}) {
  const t = useT('onboarding.flow.live');
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [live, setLive] = useState<LiveResult | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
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
      // 402s carry a localized message (payment method required, trial over, ...).
      setError(
        apiError?.status === 402 && apiError.message ? apiError.message : t('publishFailed')
      );
      setErrorCode(apiError?.code ?? '');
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
        <div className="flex flex-col gap-3 rounded-lg border border-border p-4 sm:flex-row sm:items-center sm:justify-between">
          <bdi dir="ltr" className="min-w-0 break-all text-xl font-medium text-foreground">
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
                locale: resolveDefaultLanguage(undefined),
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
        </div>
      )}
      <ul className="divide-y divide-border rounded-lg border border-border">
        {rows.map(row => {
          const Icon = row.done ? Check : Circle;
          return (
            <li
              key={row.key}
              data-done={row.done}
              className="flex min-h-12 items-center gap-3 px-4 py-1"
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
                aria-label={`${t('edit')} ${row.title || row.value}`}
                onClick={() => onEdit(row.step)}
              >
                {t('edit')}
              </Button>
            </li>
          );
        })}
      </ul>
    </StepFrame>
  );
}
