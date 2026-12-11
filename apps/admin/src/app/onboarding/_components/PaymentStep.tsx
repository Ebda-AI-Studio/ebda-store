'use client';

import { useId, useState } from 'react';
import { apiPut } from '../../../lib/api';
import { useT } from '@/i18n/useT';
import { useInlineFormGuard } from '@/hooks/useInlineFormGuard';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import { StepFrame } from './StepFrame';
import { DeliveryQuestion } from './DeliveryQuestion';
import {
  forgetDeliveryDraft,
  keepDeliveryDraft,
  loadDeliveryDraft,
  readDeliveryDraft,
  savedAs,
  type DeliveryBody,
  type DeliveryDraft,
} from './delivery-answer';
import type { DeliveryChoice } from './types';

/**
 * A 56 px row with a switch at the end (B2.4). The switch is labelled by the row title and described by its line, so a
 * screen reader hears "Cash on delivery, switch, on". The 44 px hit area is the button; the track is 24 x 44.
 */
function SwitchRow({
  title,
  description,
  checked,
  onChange,
  children,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  children?: React.ReactNode;
}) {
  const id = useId();
  return (
    <li className="rounded-lg border border-border bg-card">
      <div className="flex min-h-14 items-center justify-between gap-3 px-4 py-2">
        <div className="min-w-0">
          <p id={`${id}-title`} className="text-base font-medium text-foreground">
            {title}
          </p>
          <p id={`${id}-desc`} className="text-sm text-muted-foreground">
            {description}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-desc`}
          onClick={() => onChange(!checked)}
          className="group flex h-11 w-12 shrink-0 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <span
            aria-hidden="true"
            className={`relative block h-6 w-11 rounded-full transition-colors duration-150 motion-reduce:transition-none ${
              checked ? 'bg-primary' : 'bg-muted-foreground/40'
            }`}
          >
            <span
              className={`absolute start-0.5 top-0.5 block h-5 w-5 rounded-full bg-background transition-transform duration-150 motion-reduce:transition-none ${
                checked ? 'translate-x-5 rtl:-translate-x-5' : ''
              }`}
            />
          </span>
        </button>
      </div>
      {children}
    </li>
  );
}

export function PaymentStep({
  storeId,
  initialCod,
  delivery,
  focusDelivery = false,
  onDeliverySaved,
  onBack,
  onDone,
}: {
  storeId: string;
  initialCod: boolean;
  /** What the server holds about delivery; `none` = not answered yet. */
  delivery: DeliveryChoice;
  focusDelivery?: boolean;
  onDeliverySaved: (saved: DeliveryChoice) => void;
  onBack: () => void;
  onDone: () => void;
}) {
  const t = useT('onboarding.flow.payment');
  const [draft, setDraft] = useState(() => loadDeliveryDraft(storeId, delivery));
  const [deliveryError, setDeliveryError] = useState('');
  // COD is on by default; the store is seeded with it enabled.
  const [cod, setCod] = useState(initialCod);
  // InstaPay is a manual method: the customer transfers to this handle/phone and the
  // merchant confirms receipt. Off by default; a handle or phone is required when on.
  const [instapay, setInstapay] = useState(false);
  const [handle, setHandle] = useState('');
  const [phone, setPhone] = useState('');
  const [accountName, setAccountName] = useState('');
  // What the merchant typed is protected on Back, a link click and closing the tab; it is gone once Continue saves.
  useInlineFormGuard(true, { cod, instapay, handle, phone, accountName });
  const instapayIncomplete = instapay && !handle.trim() && !phone.trim();
  const noMethod = !cod && !instapay;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function changeDraft(next: DeliveryDraft) {
    setDraft(next);
    setDeliveryError('');
    keepDeliveryDraft(storeId, next, delivery);
  }

  /** Returns false when the answer was not saved; what was typed stays, unless the store holds a newer price. */
  async function saveDelivery(body: DeliveryBody): Promise<boolean> {
    const { data, error: apiError } = await apiPut<DeliveryChoice>(
      `/api/v1/onboarding/stores/${storeId}/delivery`,
      { ...body, loaded: delivery }
    );
    if (apiError?.code === 'DELIVERY_SET_IN_SETTINGS') {
      // prices were set in settings meanwhile (another tab): they stand, and the question shows that
      forgetDeliveryDraft(storeId);
      onDeliverySaved({ mode: 'custom' });
      return false;
    }
    const current = apiError?.details?.current as DeliveryChoice | undefined;
    if (apiError?.code === 'DELIVERY_PRICE_CHANGED' && current) {
      // another price was saved meanwhile: show that one; only a new Continue changes it
      forgetDeliveryDraft(storeId);
      onDeliverySaved(current);
      setDraft(savedAs(current));
      setDeliveryError(t('delivery.changed'));
      return false;
    }
    if (apiError || !data) {
      setDeliveryError(t('delivery.saveFailed'));
      return false;
    }
    forgetDeliveryDraft(storeId);
    onDeliverySaved(data);
    return true;
  }

  async function handleNext() {
    setError('');
    setDeliveryError('');
    const answer = delivery.mode === 'custom' ? null : readDeliveryDraft(draft);
    if (answer && 'problem' in answer) {
      setDeliveryError(t(`delivery.${answer.problem}`));
      return;
    }
    setSaving(true);
    const { error: apiError } = await apiPut(
      `/api/v1/onboarding/stores/${storeId}/payment-methods`,
      instapay
        ? {
            cod,
            instapay: {
              enabled: true,
              ...(handle.trim() ? { handle: handle.trim() } : {}),
              ...(phone.trim() ? { phone: phone.trim() } : {}),
              ...(accountName.trim() ? { accountName: accountName.trim() } : {}),
            },
          }
        : { cod }
    );
    if (apiError) {
      setSaving(false);
      setError(
        apiError.code === 'NO_PAYMENT_METHOD'
          ? t('needOne')
          : apiError.code === 'INVALID_PAYMENT_SETTINGS'
            ? t('instapayInvalid')
            : t('saveFailed')
      );
      return;
    }
    const saved = answer ? await saveDelivery(answer.body) : true;
    setSaving(false);
    if (saved) onDone();
  }

  return (
    <StepFrame
      step="payment"
      onBack={onBack}
      primary={{
        onClick: handleNext,
        disabled: saving || noMethod || instapayIncomplete,
        loading: saving,
      }}
    >
      {error && (
        <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink">
          {error}
        </div>
      )}
      <ul className="space-y-3">
        <SwitchRow title={t('cod')} description={t('codDesc')} checked={cod} onChange={setCod} />
        <SwitchRow
          title={t('instapay')}
          description={t('instapayDesc')}
          checked={instapay}
          onChange={setInstapay}
        >
          {/* React 18 only passes `inert` through as a string attribute (hence the cast); React 19 takes a boolean. */}
          {/* Disclosure: 200 ms height + opacity, instant under reduced motion; inert while closed so Tab skips it. */}
          <div
            data-state={instapay ? 'open' : 'closed'}
            aria-hidden={!instapay}
            {...(instapay ? {} : ({ inert: '' } as Record<string, string>))}
            className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
              instapay ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
            }`}
          >
            <div className="overflow-hidden">
              <div className="space-y-3 border-t border-border px-4 py-4">
                <label className="block text-sm text-foreground">
                  {t('handleLabel')}
                  <input
                    type="text"
                    dir="ltr"
                    value={handle}
                    onChange={e => setHandle(e.target.value)}
                    placeholder={t('handlePlaceholder')}
                    autoComplete="off"
                    className={`${FIELD_CLASSES} mt-1`}
                  />
                </label>
                <label className="block text-sm text-foreground">
                  {t('phoneLabel')}
                  <input
                    type="tel"
                    dir="ltr"
                    inputMode="tel"
                    value={phone}
                    onChange={e => setPhone(e.target.value)}
                    placeholder={t('phonePlaceholder')}
                    autoComplete="tel"
                    className={`${FIELD_CLASSES} mt-1`}
                  />
                </label>
                <label className="block text-sm text-foreground">
                  {t('accountNameLabel')}
                  <input
                    type="text"
                    value={accountName}
                    maxLength={80}
                    onChange={e => setAccountName(e.target.value)}
                    className={`${FIELD_CLASSES} mt-1`}
                  />
                </label>
                {instapayIncomplete && (
                  <p className="text-sm text-destructive-ink">{t('needHandleOrPhone')}</p>
                )}
                <p className="text-sm text-muted-foreground">{t('manualNote')}</p>
              </div>
            </div>
          </div>
        </SwitchRow>
      </ul>
      {noMethod && (
        <p role="alert" className="text-sm text-destructive-ink">
          {t('needOne')}
        </p>
      )}
      <p className="text-sm text-muted-foreground">{t('moreLater')}</p>
      <DeliveryQuestion
        storeId={storeId}
        setInSettings={delivery.mode === 'custom'}
        draft={draft}
        onChange={changeDraft}
        error={deliveryError}
        disabled={saving}
        focusOnOpen={focusDelivery}
      />
    </StepFrame>
  );
}
