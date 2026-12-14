'use client';

import { useEffect, useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { formatMoney } from '@ebda/shared';
import { apiGet, apiPost } from '../../../lib/api';
import { useT } from '@/i18n/useT';
import { cardLabel, fmtDate, planLabel } from '../../../components/billing/format';
import { InstapayPanel } from '../../../components/billing/InstapayPanel';
import { startCardSetup, useCardReturn } from '../../../components/billing/useCardReturn';
import type { BillingInfo, PlanOption } from '../../../components/billing/types';
import type { OnboardingState } from './types';

/**
 * The billing half of the plan step: "Your Ebda Store subscription". Nothing is charged here: a saved card is charged
 * at the end of the trial, an InstaPay choice only reserves a unique reference to transfer with. It reports through
 * `onReadyChange` when the plan step's Continue may unlock (either is in place, or no option can be offered).
 */
export function BillingStep({
  storeId,
  billing,
  plans,
  onBillingChange,
  onReadyChange,
}: {
  storeId: string;
  billing: BillingInfo | null;
  plans: PlanOption[];
  onBillingChange: (billing: BillingInfo | null) => void;
  onReadyChange: (ready: boolean) => void;
}) {
  const t = useT('onboarding.flow.billing');
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const [busy, setBusy] = useState<'card' | 'instapay' | null>(null);
  const [error, setError] = useState('');
  const [cardUnavailable, setCardUnavailable] = useState(false);

  async function refresh(): Promise<BillingInfo | null> {
    const { data } = await apiGet<OnboardingState>('/api/v1/onboarding/state');
    if (data) onBillingChange(data.billing);
    return data?.billing ?? null;
  }

  const cardReturn = useCardReturn(storeId, async () => !!(await refresh())?.hasPaymentMethod);

  const showCard = billing?.trialCardMode === 'card_on_file' && !cardUnavailable;
  const showInstapay = !!billing?.instapay.available;
  const hasCard = !!billing?.hasPaymentMethod;
  const instapayChosen = billing?.billingMethod === 'instapay';
  const noOption = !showCard && !showInstapay && !hasCard && !instapayChosen;
  const canContinue = hasCard || instapayChosen;
  const ready = canContinue || noOption;
  useEffect(() => {
    onReadyChange(ready);
  }, [ready, onReadyChange]);

  const nextCharge = billing?.nextCharge ?? null;
  const chargePlan = nextCharge
    ? planLabel(
        plans.find(p => p.code === nextCharge.planCode),
        nextCharge.planCode,
        locale
      )
    : '';
  const chargeDate = fmtDate(nextCharge?.at ?? billing?.trialEndsAt, locale);

  async function handleCard() {
    setError('');
    setBusy('card');
    const failed = await startCardSetup(storeId, 'onboarding');
    if (failed) {
      setBusy(null);
      if (failed.code === 'CARD_SETUP_UNAVAILABLE') setCardUnavailable(true);
      else setError(t('cardFailed'));
    }
  }

  async function handleInstapay() {
    setError('');
    setBusy('instapay');
    const { error: apiError } = await apiPost(`/api/v1/stores/${storeId}/billing/payment-method`, {
      method: 'instapay',
    });
    if (apiError) {
      setBusy(null);
      setError(
        apiError.code === 'INSTAPAY_NOT_CONFIGURED' ? t('instapayUnavailable') : t('instapayFailed')
      );
      return;
    }
    await refresh();
    setBusy(null);
  }

  const ip = billing?.instapay;

  return (
    <section className="space-y-4 border-t border-border pt-6" aria-labelledby="billing-half-title">
      <div>
        <h3 id="billing-half-title" className="text-lg font-semibold text-foreground">
          {t('title')}
        </h3>
        <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>
      {error && (
        <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink">
          {error}
        </div>
      )}
      {cardReturn.state !== 'idle' && (
        <div role="status" className="rounded-lg border border-border p-3 text-sm">
          {cardReturn.state === 'pending' && t('returnPending')}
          {cardReturn.state === 'ok' && t('returnOk')}
          {cardReturn.state === 'failed' && t('returnFailed')}
          {cardReturn.state === 'later' && t('returnLater')}
          {cardReturn.stubOrderId && cardReturn.state === 'pending' && (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={cardReturn.busy}
                onClick={() => cardReturn.simulate('success')}
              >
                {t('stubSaved')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={cardReturn.busy}
                onClick={() => cardReturn.simulate('failure')}
              >
                {t('stubDecline')}
              </Button>
            </div>
          )}
        </div>
      )}

      {noOption && (
        <div role="status" className="rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground">
          {t('noOption')}
        </div>
      )}

      {(showCard || hasCard) && (
        <div className="space-y-3 rounded-lg border border-border p-4">
          <h4 className="font-medium text-foreground">{t('cardTitle')}</h4>
          {hasCard ? (
            <p className="text-sm text-foreground">
              {t('cardSaved')}{' '}
              <span dir="ltr" className="font-medium">
                {cardLabel(billing?.card)}
              </span>
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {nextCharge && nextCharge.amountMinor !== null
                  ? t('cardBody', {
                      amount: formatMoney(nextCharge.amountMinor, locale, { fixedDecimals: true }),
                      interval: t(
                        billing?.billingInterval === 'yearly' ? 'intervalYearly' : 'intervalMonthly'
                      ),
                      plan: chargePlan,
                      date: chargeDate,
                    })
                  : t('cardBodyNoAmount', { date: chargeDate })}
              </p>
              <Button type="button" disabled={busy !== null} onClick={handleCard}>
                {busy === 'card' ? t('redirecting') : t('cardCta')}
              </Button>
            </>
          )}
        </div>
      )}

      {(showInstapay || instapayChosen) && ip && (
        <div className="space-y-3 rounded-lg border border-border p-4">
          <h4 className="font-medium text-foreground">{t('instapayTitle')}</h4>
          {!instapayChosen ? (
            <>
              <p className="text-sm text-muted-foreground">{t('instapayBody')}</p>
              <Button
                type="button"
                variant="outline"
                disabled={busy !== null}
                onClick={handleInstapay}
              >
                {t('instapayCta')}
              </Button>
            </>
          ) : (
            <div className="space-y-3 text-sm">
              <InstapayPanel instapay={ip} locale={locale} />
              <p className="rounded-lg bg-muted/50 p-3 text-muted-foreground">
                {t('instapayHow', { date: chargeDate })}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
