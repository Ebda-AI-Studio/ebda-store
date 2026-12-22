'use client';

import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Check, Circle, CircleDot } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import {
  BRAND,
  formatMoney,
  LOCKED_PUBLIC_PLANS,
  TRIAL_LENGTH_DAYS,
  trialEndText,
} from '@ebda/shared';
import { apiPut } from '../../../lib/api';
import { useT } from '@/i18n/useT';
import { trialEndMethod } from '../../../components/billing/format';
import { isTrialPlanCode, storePlan } from '../../../components/billing/types';
import { planLabel, TRIAL_PLAN_CODE } from '@/lib/plan-labels';
import type { BillingInfo, PlanOption, PlanSelection } from '../../../components/billing/types';
import { BillingStep } from './BillingStep';
import { StepFrame } from './StepFrame';

type Translate = (key: string, values?: Record<string, string>) => string;
type PlanLimits = (typeof LOCKED_PUBLIC_PLANS)[number]['limits'];

const WHO_FOR = new Set(['basic', 'growth', 'business']);

/**
 * The four lines on a plan card: the same four the marketing pricing card shows (apps/marketing/src/lib/plans.ts
 * `headline`), derived from the plan's real limits so a card never promises what the plan does not include.
 */
function planLines(t: Translate, locale: 'ar' | 'en', l: PlanLimits): string[] {
  const n = (v: number) => v.toLocaleString('en-US');
  const orders =
    l.maxOrdersPerMonth === null
      ? t('feat.ordersUnlimited')
      : t('feat.orders', { n: n(l.maxOrdersPerMonth) });
  const staff =
    l.maxStaff === null
      ? t('feat.staffUnlimited')
      : locale === 'ar' && l.maxStaff === 2
        ? t('feat.staffTwo')
        : t(locale === 'ar' && l.maxStaff > 10 ? 'feat.staffMany' : 'feat.staff', {
            n: n(l.maxStaff),
          });
  const third =
    l.maxStores !== 1
      ? t('feat.stores', { n: n(l.maxStores ?? 0) })
      : l.abandonedCartAutomation
        ? t('feat.cart')
        : l.maxProducts === null
          ? t('feat.productsUnlimited')
          : t('feat.products', { n: n(l.maxProducts) });
  // No card names a support level: every plan has the same support (GROWTH-SUPPORT-SAME-1222).
  const fourth = l.brandingRemoval
    ? t('feat.branding', {
        product: locale === 'ar' ? BRAND.product.nameAr : BRAND.product.nameEn,
      })
    : t('feat.domain');
  return [orders, staff, third, fourth];
}

/**
 * Plan step: the plan cards, then (under them) the billing half "Your Ebda Store subscription". Every plan starts with
 * the Growth trial; this only records which plan is billed on day 15. The store already exists at this step, so a
 * choice is saved at once with PUT /stores/:id/billing/trial-plan (the same call as before, now on selection instead
 * of on Continue) and the billing half below re-reads the next charge for it.
 */
export function PlanStep({
  plans,
  initial,
  storeId,
  billing,
  onBillingChange,
  onPlanSaved,
  onBack,
  onDone,
}: {
  plans: PlanOption[];
  initial: PlanSelection;
  storeId: string;
  billing: BillingInfo | null;
  onBillingChange: (billing: BillingInfo | null) => void;
  /** The choice was saved: the parent re-reads the next charge. */
  onPlanSaved: (selection: PlanSelection) => void;
  onBack: () => void;
  onDone: () => void;
}) {
  const t = useT('onboarding.flow.plan');
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const [selection, setSelection] = useState<PlanSelection>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [billingReady, setBillingReady] = useState(false);

  async function choose(next: PlanSelection) {
    if (saving) return;
    const previous = selection;
    setError('');
    setSelection(next);
    setSaving(true);
    const { error: apiError } = await apiPut(`/api/v1/stores/${storeId}/billing/trial-plan`, {
      planCode: next.planCode,
      interval: next.interval,
    });
    setSaving(false);
    // An extra store is included in the main store's plan: there is nothing to choose here.
    if (apiError && apiError.code !== 'PAY_ON_PARENT_STORE') {
      setSelection(previous);
      setError(apiError.code === 'NOT_TRIALING' ? t('notTrialing') : t('saveFailed'));
      return;
    }
    storePlan(next);
    onPlanSaved(next);
  }

  return (
    <StepFrame
      step="plan"
      onBack={onBack}
      primary={{ onClick: onDone, disabled: saving || !billingReady }}
    >
      {error && (
        <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink">
          {error}
        </div>
      )}
      <div
        role="group"
        aria-label={t('intervalLabel')}
        className="inline-flex gap-1 rounded-lg bg-muted p-1"
      >
        {(['monthly', 'yearly'] as const).map(k => (
          <Button
            variant={selection.interval === k ? 'soft' : 'ghost'}
            key={k}
            type="button"
            aria-pressed={selection.interval === k}
            disabled={saving}
            onClick={() => void choose({ ...selection, interval: k })}
          >
            {t(k)}
            {k === 'yearly' ? ` · ${t('saveBadge')}` : ''}
          </Button>
        ))}
      </div>
      {/* From lg the wizard sits beside the intro and is too narrow for three priced columns. */}
      <div
        role="radiogroup"
        aria-label={t('cardsLabel')}
        className="grid gap-4 md:grid-cols-3 lg:grid-cols-1"
      >
        {plans.map(p => {
          const price = selection.interval === 'yearly' ? p.priceYearlyMinor : p.priceMonthlyMinor;
          const chosen = selection.planCode === p.code;
          const limits = LOCKED_PUBLIC_PLANS.find(x => x.code === p.code)?.limits;
          const RadioIcon = chosen ? CircleDot : Circle;
          return (
            <label
              key={p.code}
              data-plan={p.code}
              className={`relative block cursor-pointer ${
                p.code === TRIAL_PLAN_CODE ? 'max-md:order-first' : ''
              }`}
            >
              <input
                type="radio"
                name="plan"
                value={p.code}
                checked={chosen}
                disabled={saving}
                onChange={() => {
                  const code = p.code;
                  if (isTrialPlanCode(code)) void choose({ ...selection, planCode: code });
                }}
                className="peer sr-only"
              />
              <span
                data-testid="plan-face"
                className={`flex h-full flex-col rounded-lg border p-5 text-start md:p-4 transition-colors duration-150 motion-reduce:transition-none peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background ${
                  chosen
                    ? 'border-primary bg-primary/5 ring-1 ring-primary'
                    : 'border-border bg-card hover:bg-accent/50'
                }`}
              >
                <span className="flex items-start justify-between gap-3">
                  <span className="text-lg font-semibold text-foreground">
                    {locale === 'ar' ? p.nameAr : p.nameEn}
                  </span>
                  <RadioIcon
                    className={`h-5 w-5 shrink-0 ${chosen ? 'text-primary-ink' : 'text-muted-foreground'}`}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </span>
                <span
                  data-testid="plan-price"
                  className="mt-2 text-2xl font-semibold tabular-nums text-foreground md:text-xl"
                >
                  {price === null ? (
                    <span className="text-base font-normal text-muted-foreground">
                      {t('priceTbd')}
                    </span>
                  ) : (
                    <>
                      <span data-testid="plan-amount" className="whitespace-nowrap">
                        {formatMoney(price, locale)}
                      </span>{' '}
                      <span className="text-sm font-normal text-muted-foreground">
                        {selection.interval === 'yearly' ? t('perYear') : t('perMonth')}
                      </span>
                    </>
                  )}
                </span>
                {WHO_FOR.has(p.code) && (
                  <span className="mt-2 text-sm text-muted-foreground">{t(`who.${p.code}`)}</span>
                )}
                {limits && (
                  <ul className="mt-4 space-y-2 text-sm text-foreground">
                    {planLines(t as Translate, locale, limits).map(line => (
                      <li key={line} className="flex items-start gap-2">
                        <Check
                          className="mt-0.5 h-4 w-4 shrink-0 text-primary-ink"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </span>
            </label>
          );
        })}
      </div>
      {/* An extra store, or an owner whose trial was used, has no trial: it gets no trial promise. */}
      {billing?.trialEndsAt && (
        <p className="text-sm text-muted-foreground">
          {t('trialNote', {
            days: String(TRIAL_LENGTH_DAYS),
            trialPlan: planLabel(TRIAL_PLAN_CODE, locale),
          })}{' '}
          <span data-testid="trial-end">
            {trialEndText(
              { method: trialEndMethod(billing), trialEndsAt: billing.trialEndsAt },
              locale
            )}
          </span>
        </p>
      )}
      <BillingStep
        storeId={storeId}
        billing={billing}
        plans={plans}
        onBillingChange={onBillingChange}
        onReadyChange={setBillingReady}
      />
    </StepFrame>
  );
}
