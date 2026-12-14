'use client';

import { useEffect, useId, useRef } from 'react';
import Link from 'next/link';
import { Circle, CircleDot } from 'lucide-react';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import { useT } from '@/i18n/useT';
import type { DeliveryDraft } from './delivery-answer';

/**
 * "How much is delivery?" in the payment step (DELIVERY-PRICE-BEFORE-OPEN-1). Nothing is chosen and no amount is filled in for
 * the merchant. Prices already set in settings are shown as set there, never asked again and never written over.
 */
export function DeliveryQuestion({
  storeId,
  setInSettings,
  draft,
  onChange,
  error,
  disabled,
  focusOnOpen,
}: {
  storeId: string;
  setInSettings: boolean;
  draft: DeliveryDraft;
  onChange: (next: DeliveryDraft) => void;
  error: string;
  disabled: boolean;
  /** The launch check sent the merchant here: bring the question into view. */
  focusOnOpen: boolean;
}) {
  const t = useT('onboarding.flow.payment.delivery');
  const id = useId();
  const root = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (!focusOnOpen) return;
    root.current?.scrollIntoView?.({ block: 'center' });
    root.current?.focus({ preventScroll: true });
  }, [focusOnOpen]);
  // A refused answer is read out and reachable at once: the amount when there is one, else the question itself.
  useEffect(() => {
    if (!error) return;
    const amount = root.current?.querySelector<HTMLInputElement>('input[type="text"]');
    (amount ?? root.current)?.focus();
  }, [error]);

  const choice = (mode: 'one_price' | 'free', title: string) => {
    const chosen = draft.mode === mode;
    const Icon = chosen ? CircleDot : Circle;
    return (
      <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg px-4 py-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
        <input
          type="radio"
          name={`${id}-mode`}
          value={mode}
          checked={chosen}
          disabled={disabled}
          onChange={() => onChange({ ...draft, mode })}
          className="sr-only"
        />
        <Icon
          className={`h-5 w-5 shrink-0 ${chosen ? 'text-primary-ink' : 'text-muted-foreground'}`}
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span className="text-base font-medium text-foreground">{title}</span>
      </label>
    );
  };
  const box = (chosen: boolean) =>
    `rounded-lg border bg-card ${chosen ? 'border-primary' : 'border-border'}`;

  return (
    <fieldset
      ref={root}
      tabIndex={-1}
      data-testid="delivery-question"
      aria-describedby={error ? `${id}-error` : undefined}
      className="scroll-mt-6 pt-4 focus:outline-none"
    >
      <legend className="float-start mb-3 w-full text-lg font-semibold text-foreground">
        {t('title')}
      </legend>
      <div className="clear-both space-y-3">
        {setInSettings ? (
          <p className="text-base text-foreground">
            {t('setInSettings')}{' '}
            <Link
              href={`/stores/${storeId}/shipping`}
              className="inline-flex min-h-11 items-center font-medium text-primary-ink underline"
            >
              {t('openSettings')}
            </Link>
          </p>
        ) : (
          <>
            <div className={box(draft.mode === 'one_price')}>
              {choice('one_price', t('onePrice'))}
              {draft.mode === 'one_price' && (
                <div className="border-t border-border px-4 py-4">
                  <label htmlFor={`${id}-amount`} className="block text-sm text-foreground">
                    {t('amountLabel')}
                  </label>
                  <input
                    id={`${id}-amount`}
                    type="text"
                    dir="ltr"
                    inputMode="decimal"
                    autoComplete="off"
                    maxLength={20}
                    value={draft.amount}
                    disabled={disabled}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `${id}-error` : undefined}
                    onChange={e => onChange({ ...draft, amount: e.target.value })}
                    className={`${FIELD_CLASSES} mt-1 max-w-48 tabular-nums rtl:text-right`}
                  />
                </div>
              )}
            </div>
            <div className={box(draft.mode === 'free')}>{choice('free', t('free'))}</div>
            {error && (
              <p id={`${id}-error`} role="alert" className="text-sm text-destructive-ink">
                {error}
              </p>
            )}
            <p className="text-sm text-muted-foreground">{t('help')}</p>
          </>
        )}
      </div>
    </fieldset>
  );
}
