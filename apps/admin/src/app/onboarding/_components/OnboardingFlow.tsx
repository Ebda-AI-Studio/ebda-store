'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useRouter } from 'next/navigation';
import { apiGet } from '../../../lib/api';
import { useT } from '@/i18n/useT';
import { StepFrame } from './StepFrame';
import { PlanStep } from './PlanStep';
import { DEFAULT_SELECTION, STATIC_PLANS } from '../../../components/billing/plans';
import { StoreStep } from './StoreStep';
import { TemplateStep } from './TemplateStep';
import { ProductStep } from './ProductStep';
import { PaymentStep } from './PaymentStep';
import { LiveStep } from './LiveStep';
import { VerifyGate } from './VerifyGate';
import {
  isTrialPlanCode,
  readStoredPlan,
  type BillingInfo,
  type PlanOption,
  type PlanSelection,
} from '../../../components/billing/types';
import {
  STEP_ORDER,
  type DeliveryChoice,
  type OnboardingState,
  type OnboardingStore,
  type StepKey,
} from './types';

/** The first step a returning merchant has not finished, from the server state. */
function firstUnfinishedStep(data: OnboardingState, search: string): StepKey {
  if (new URLSearchParams(search).get('card') === 'return') return 'plan';
  const store = data.store;
  if (!store) return 'store';
  if (!store.look) return 'template';
  if (data.productCount === 0) return 'product';
  // the payment step also asks for the delivery price; a draft from before that question resumes there
  if (!data.codEnabled || data.delivery.mode === 'none') return 'payment';
  const paid =
    !data.billing || data.billing.hasPaymentMethod || data.billing.billingMethod === 'instapay';
  return paid ? 'live' : 'plan';
}

/**
 * Self-serve stepper, six steps: name + address -> look -> first product -> how customers pay -> plan (+ its billing
 * half) -> go live. State lives on the server (`GET /onboarding/state`), so a refresh or a return visit resumes at
 * the first unfinished point; an already live store goes straight to its dashboard.
 */
export function OnboardingFlow() {
  const t = useT('onboarding.flow');
  const router = useRouter();
  // `load` must not change identity when the router object does, or the
  // effect below would refetch (and reset the stepper) on every render.
  const routerRef = useRef(router);
  routerRef.current = router;
  const [state, setState] = useState<OnboardingState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [step, setStep] = useState<StepKey>('store');
  const [paymentSaved, setPaymentSaved] = useState(false);
  // Set when a launch-checklist row sent the merchant back to fix one step: Continue and Back return to the launch.
  const [editing, setEditing] = useState(false);
  // The launch check sent the merchant to the delivery question, which sits below the payment methods.
  const [focusDelivery, setFocusDelivery] = useState(false);
  const [store, setStore] = useState<OnboardingStore | null>(null);
  const [lookFailed, setLookFailed] = useState(false);
  const [productCount, setProductCount] = useState(0);
  const [plan, setPlan] = useState<PlanSelection>(DEFAULT_SELECTION);
  const [plans, setPlans] = useState<PlanOption[]>(STATIC_PLANS);

  const load = useCallback(async () => {
    setLoadFailed(false);
    const { data: answer, error } = await apiGet<
      Omit<OnboardingState, 'delivery'> & Partial<Pick<OnboardingState, 'delivery'>>
    >('/api/v1/onboarding/state');
    if (error || !answer) {
      setLoadFailed(true);
      return;
    }
    // This page can be live before the API that answers `delivery` (or after that API was rolled back).
    const data: OnboardingState = { ...answer, delivery: answer.delivery ?? { mode: 'none' } };
    setState(data);
    setStore(data.store);
    setProductCount(data.productCount);
    // Preselect: the plan already recorded on the trial, else the one picked
    // before signup (marketing site / signup page), else Growth monthly.
    const stored = readStoredPlan();
    const recorded = data.billing?.pendingPlanCode;
    if (data.store && recorded && ['basic', 'growth', 'business'].includes(recorded)) {
      setPlan({
        planCode: recorded as PlanSelection['planCode'],
        interval: data.billing?.billingInterval ?? 'monthly',
      });
    } else if (stored) {
      setPlan(stored);
    }
    if (data.store) {
      if (data.store.status === 'active') {
        routerRef.current.replace(`/stores/${data.store.id}`);
        return;
      }
      // Resume at the first unfinished step in the new order (store -> look -> product -> payment -> plan -> launch),
      // from the persisted state. The hosted card-save return lands on the plan step, where the billing half mounts
      // and confirms the card (useCardReturn); without that the card would never be confirmed.
      setStep(prev =>
        prev === 'store' ? firstUnfinishedStep(data, window.location.search) : prev
      );
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const updateBilling = useCallback((billing: BillingInfo | null) => {
    setState(prev => (prev ? { ...prev, billing } : prev));
  }, []);

  const setDelivery = useCallback((delivery: DeliveryChoice) => {
    setState(prev => (prev ? { ...prev, delivery } : prev));
  }, []);

  const fetchBilling = useCallback(async (): Promise<BillingInfo | null> => {
    const { data } = await apiGet<OnboardingState>('/api/v1/onboarding/state');
    return data?.billing ?? null;
  }, []);

  // With a store, the API's own plan list (live prices) replaces the static catalog.
  const storeId = store?.id;
  useEffect(() => {
    if (!storeId) return;
    let cancelled = false;
    void apiGet<{ availablePlans: PlanOption[] }>(`/api/v1/stores/${storeId}/billing`).then(
      ({ data }) => {
        const live = data?.availablePlans?.filter(p => isTrialPlanCode(p.code));
        if (!cancelled && live && live.length > 0) setPlans(live);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [storeId]);

  // Every step opens at the top with its heading in view and focus on it (steps 3 to 5 used to open scrolled down by
  // the long look list), also after Back. Instant, so reduced motion is respected. Runs after the step has rendered.
  const ready = !!state && state.user.emailVerified;
  useEffect(() => {
    if (!ready) return;
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    // the setup shell scrolls inside itself (PublicShell), above the cookie bar
    const shell = document.getElementById('admin-main-content');
    if (shell) shell.scrollTop = 0;
    document.querySelector<HTMLElement>('[data-step-heading]')?.focus({ preventScroll: true });
  }, [step, ready, store?.id]);

  const go = (delta: 1 | -1) =>
    setStep(
      prev =>
        STEP_ORDER[Math.min(STEP_ORDER.length - 1, Math.max(0, STEP_ORDER.indexOf(prev) + delta))]
    );

  const forward = () => {
    if (editing) {
      setEditing(false);
      setStep('live');
    } else go(1);
  };
  const backward = () => {
    if (editing) {
      setEditing(false);
      setStep('live');
    } else go(-1);
  };

  if (loadFailed) {
    return (
      <div className="space-y-3 text-center">
        <p role="alert" className="text-sm text-destructive-ink">
          {t('loadFailed')}
        </p>
        <Button type="button" variant="outline" onClick={load}>
          {t('retry')}
        </Button>
      </div>
    );
  }
  if (!state) {
    return (
      <p role="status" className="text-center text-sm text-muted-foreground">
        {t('loading')}
      </p>
    );
  }
  if (!state.user.emailVerified) {
    return <VerifyGate email={state.user.email} onRefresh={load} />;
  }

  if (!store) {
    return (
      <StoreStep
        plan={plan}
        signupPhone={state.user.phone ?? ''}
        onCreated={async (created, lookApplied) => {
          setLookFailed(!lookApplied);
          const createdBilling = await fetchBilling();
          setStore(created);
          setState(prev =>
            prev ? { ...prev, store: created, codEnabled: true, billing: createdBilling } : prev
          );
          setStep('template');
        }}
      />
    );
  }
  if (step === 'store') {
    return (
      <StepFrame step="store" primary={{ onClick: forward }}>
        <p className="text-base font-medium text-foreground">{store.name}</p>
        <p dir="ltr" className="text-sm text-muted-foreground">
          {store.host}
        </p>
      </StepFrame>
    );
  }
  if (step === 'template') {
    return (
      <TemplateStep
        storeId={store.id}
        initial={store.look}
        lookFailed={lookFailed}
        onBack={backward}
        onDone={look => {
          setStore({ ...store, look });
          forward();
        }}
      />
    );
  }
  if (step === 'product') {
    return (
      <ProductStep
        storeId={store.id}
        addedCount={productCount}
        onBack={backward}
        onAdded={setProductCount}
        onDone={forward}
      />
    );
  }
  if (step === 'payment') {
    return (
      <PaymentStep
        storeId={store.id}
        initialCod={state.codEnabled}
        delivery={state.delivery}
        focusDelivery={focusDelivery}
        onDeliverySaved={setDelivery}
        onBack={backward}
        onDone={() => {
          setPaymentSaved(true);
          forward();
        }}
      />
    );
  }
  if (step === 'plan') {
    return (
      <PlanStep
        plans={plans}
        initial={plan}
        storeId={store.id}
        billing={state.billing ?? null}
        onBillingChange={updateBilling}
        onPlanSaved={selection => {
          setPlan(selection);
          // The next charge (plan, amount, date) changed with the plan.
          void fetchBilling().then(b => updateBilling(b));
        }}
        onBack={backward}
        onDone={forward}
      />
    );
  }
  return (
    <LiveStep
      store={store}
      productCount={productCount}
      paymentDone={paymentSaved || state.codEnabled}
      delivery={state.delivery}
      onDeliveryMissing={() => setDelivery({ mode: 'none' })}
      onBack={backward}
      onEdit={target => {
        setEditing(true);
        setFocusDelivery(target === 'delivery');
        setStep(target === 'delivery' ? 'payment' : target);
      }}
      onGoToBilling={() => {
        setEditing(true);
        setStep('plan');
      }}
    />
  );
}
