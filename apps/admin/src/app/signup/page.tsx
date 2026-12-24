'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { ReadyForm } from '@ebda/ui/ready-form';
import { Button } from '@/components/ui/Button';
import { AuthShell } from '@/components/auth/AuthShell';
import { PasswordField, PasswordRules } from '@/components/auth/PasswordRules';
import { Field, TextInput } from '@/components/ui/Field';
import { TurnstileWidget, turnstileSiteKey } from '@/components/auth/TurnstileWidget';
import { apiGet, apiPost, fieldErrorsFrom } from '../../lib/api';
import { getEbdaTracker } from '../../lib/ebda-tracker';
import { useAuth } from '../../lib/auth';
import { validateSignup, type SignupFields } from '../../lib/onboarding-validation';
import { useT } from '@/i18n/useT';
import { EMAIL_CONFIRM_LINK_TIME, legalPolicyUrl, type LegalDocKey } from '@ebda/shared';
import { useResendConfirmation } from '@/components/auth/useResendConfirmation';
import { STATIC_PLANS } from '../../components/billing/plans';
import { isTrialPlanCode, storePlan, type PlanSelection } from '../../components/billing/types';
import { storeSignupSlug } from '../../components/onboarding/signup-slug';
import { planLabel, TRIAL_PLAN_CODE } from '@/lib/plan-labels';
import { ErrorState } from '@/components/ErrorState';

/** Every document the API records at signup is shown and linked here (LEGAL_DOC_KEYS, reading order). */
const SIGNUP_LEGAL_DOCS: readonly LegalDocKey[] = [
  'terms',
  'privacy',
  'merchant',
  'acceptableUse',
  'legal',
];

/** Short link labels for the consent row (UIUX B1.6); the long document titles stay on the marketing pages. */
const LEGAL_DOC_LABEL = {
  terms: 'legal.docs.terms',
  privacy: 'legal.docs.privacy',
  merchant: 'legal.docs.merchant',
  acceptableUse: 'legal.docs.acceptableUse',
  legal: 'legal.docs.legal',
} as const satisfies Record<LegalDocKey, string>;

export default function SignupPage() {
  const t = useT('onboarding.signup');
  const tSent = useT('onboarding.signup.sent');
  const tErr = useT('onboarding.signup.errors');
  const tPlan = useT('onboarding.signup.plan');
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const router = useRouter();
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();
  const [fields, setFields] = useState<SignupFields>({
    name: '',
    email: '',
    phone: '',
    password: '',
  });
  const [errors, setErrors] = useState<ReturnType<typeof validateSignup>>({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const resend = useResendConfirmation(sentTo ?? '');
  // Abuse controls: a server-signed "form loaded at" token (a submit that is
  // too fast is refused) and a honeypot input real people never see or fill.
  const [formToken, setFormToken] = useState('');
  const [honeypot, setHoneypot] = useState('');
  // Turnstile (fake-store hardening): empty while NEXT_PUBLIC_TURNSTILE_SITE_KEY is unset, and then nothing is sent.
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  // Click-wrap (Ruling LEGAL-4): required; the API refuses a signup without it too.
  const [agreed, setAgreed] = useState(false);
  const [legalError, setLegalError] = useState(false);
  // The password rows turn red only after a failed submit (UIUX B1.5), never while typing.
  const [triedSubmit, setTriedSubmit] = useState(false);
  const legalRef = useRef<HTMLInputElement>(null);

  // The plan picked on the marketing site arrives as ?plan=<id>&interval=month|year.
  // Validate it, keep it for the onboarding plan step, and show it back.
  const [selectedPlan, setSelectedPlan] = useState<PlanSelection | null>(null);
  useEffect(() => {
    const qs = new URLSearchParams(window.location.search);
    // A store-host 404 sends ?slug=<name>: keep it (if signup would accept it) for the store step.
    storeSignupSlug(qs.get('slug'));
    const planCode = qs.get('plan');
    if (!isTrialPlanCode(planCode)) return;
    const selection: PlanSelection = {
      planCode,
      interval: qs.get('interval') === 'year' ? 'yearly' : 'monthly',
    };
    storePlan(selection);
    setSelectedPlan(selection);
  }, []);
  const selectedPlanOption = selectedPlan
    ? STATIC_PLANS.find(p => p.code === selectedPlan.planCode)
    : undefined;

  const [tokenError, setTokenError] = useState<string | null>(null);
  async function loadFormToken() {
    const { data, error } = await apiGet<{ token: string }>('/api/v1/auth/merchant/signup-token');
    setTokenError(data ? null : (error?.message ?? ''));
    setFormToken(data?.token ?? '');
  }

  useEffect(() => {
    void loadFormToken();
  }, []);

  // Someone already signed in has no use for this page.
  useEffect(() => {
    if (!authLoading && isAuthenticated) router.replace(user?.platformAdmin ? '/' : '/onboarding');
  }, [authLoading, isAuthenticated, user?.platformAdmin, router]);

  function set<K extends keyof SignupFields>(key: K, value: string) {
    setFields(prev => ({ ...prev, [key]: value }));
    setErrors(prev => ({ ...prev, [key]: undefined }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    setTriedSubmit(true);
    const found = validateSignup(fields);
    setErrors(found);
    setLegalError(!agreed);
    if (!agreed && Object.keys(found).length === 0) legalRef.current?.focus();
    if (Object.keys(found).length > 0 || !agreed) return;
    // With Turnstile configured the API refuses a signup without a token, so ask for the solve here rather than
    // spending a round trip on it.
    if (turnstileSiteKey() && !turnstileToken) {
      setFormError(tErr('turnstile'));
      return;
    }

    setSubmitting(true);
    const email = fields.email.trim();
    // Ebda's own ads tracking: attribution + click ids, only when the visitor consented.
    const tracker = getEbdaTracker();
    const tracking = tracker?.signupPayload();
    const { error } = await apiPost('/api/v1/auth/merchant/signup', {
      email,
      password: fields.password,
      name: fields.name.trim(),
      phone: fields.phone.trim(),
      language: document.documentElement.dir === 'rtl' ? 'ar' : 'en',
      formToken,
      company_site: honeypot,
      ...(turnstileToken ? { turnstileToken } : {}),
      acceptedLegal: true,
      ...(tracking ? { tracking } : {}),
    });
    setSubmitting(false);
    if (error) {
      // A token is single-use: whatever went wrong, the next attempt needs a fresh one.
      if (turnstileSiteKey()) {
        setTurnstileToken('');
        setTurnstileReset(n => n + 1);
      }
      if (error.code === 'TURNSTILE_FAILED') {
        setFormError(tErr('turnstile'));
      } else if (error.code === 'EMAIL_DOMAIN_NOT_ALLOWED') {
        setErrors(prev => ({ ...prev, email: 'emailDisposable' }));
      } else if (error.code === 'SIGNUP_TOO_FAST' || error.code === 'SIGNUP_FORM_INVALID') {
        // A used / expired / too-early token: get a fresh one and ask again.
        void loadFormToken();
        setFormError(tErr(error.code === 'SIGNUP_TOO_FAST' ? 'tooFast' : 'formExpired'));
      } else if (error.code === 'VALIDATION_ERROR' && error.details) {
        // The API's field-level refusals land under the field they name, with that field's own (ar/en) sentence.
        const fieldKeys = {
          name: 'nameRequired',
          email: 'emailInvalid',
          phone: 'phoneInvalid',
          password: 'passwordWeak',
        } as const;
        const flagged = Object.keys(fieldErrorsFrom(error.details)).filter(
          (k): k is keyof typeof fieldKeys => k in fieldKeys
        );
        if (flagged.length > 0) {
          setErrors(prev => ({
            ...prev,
            ...Object.fromEntries(flagged.map(k => [k, fieldKeys[k]])),
          }));
        } else {
          setFormError(tErr('generic'));
        }
      } else {
        setFormError(error.status === 429 ? tErr('rateLimited') : tErr('generic'));
      }
      return;
    }
    // Lead: the form was accepted (browser-only; the account is not real until verified).
    tracker?.track('signup_submitted', {
      eventId: `lead_${crypto.randomUUID()}`,
      props: { content_name: 'signup' },
    });
    setSentTo(email);
  }

  const signInSwitch = (
    <>
      {t('haveAccount')}{' '}
      <Link
        href="/login"
        className="inline-flex min-h-11 items-center text-primary-ink underline underline-offset-4"
      >
        {t('signIn')}
      </Link>
    </>
  );

  if (sentTo) {
    return (
      <AuthShell title={tSent('title')} panel="steps">
        <div className="space-y-3 text-sm text-foreground">
          <p role="status">{tSent('body', { email: sentTo, ...EMAIL_CONFIRM_LINK_TIME })}</p>
          <p>{tSent('password')}</p>
          <p>{tSent('spam')}</p>
        </div>
        <div className="mt-6 space-y-3">
          {(resend.outcome === 'rateLimited' || resend.outcome === 'failed') && (
            <p role="alert" className="text-sm text-destructive-ink">
              {tErr(resend.outcome === 'rateLimited' ? 'rateLimited' : 'generic')}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="w-full"
            disabled={resend.disabled}
            onClick={resend.send}
          >
            {resend.outcome === 'sending' ? tSent('resending') : tSent('resend')}
          </Button>
          {resend.outcome === 'sent' && (
            <p role="status" className="text-sm text-foreground">
              {tSent('resent', EMAIL_CONFIRM_LINK_TIME)}
            </p>
          )}
          <p className="flex min-h-11 items-center text-sm">
            <Link
              href="/login"
              className="inline-flex min-h-11 items-center text-primary-ink hover:underline"
            >
              {tSent('backToLogin')}
            </Link>
          </p>
        </div>
      </AuthShell>
    );
  }

  const passwordUnmet = triedSubmit && Boolean(errors.password);

  return (
    <AuthShell title={t('title')} subtitle={t('subtitle')} panel="steps" switchLine={signInSwitch}>
      {selectedPlan && selectedPlanOption && (
        <p
          data-testid="selected-plan"
          className="mb-4 rounded-lg bg-muted px-3 py-2 text-sm text-foreground"
        >
          {tPlan('chip', {
            plan: locale === 'ar' ? selectedPlanOption.nameAr : selectedPlanOption.nameEn,
            interval: tPlan(selectedPlan.interval),
            trialPlan: planLabel(TRIAL_PLAN_CODE, locale),
          })}
        </p>
      )}
      <ReadyForm className="space-y-4" onSubmit={handleSubmit} noValidate>
        {formError && (
          <div
            role="alert"
            className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink"
          >
            {formError}
          </div>
        )}
        <Field
          label={t('name')}
          htmlFor="signup-name"
          error={errors.name ? tErr(errors.name) : undefined}
        >
          <TextInput
            id="signup-name"
            name="name"
            autoComplete="name"
            value={fields.name}
            onChange={e => set('name', e.target.value)}
            placeholder={t('namePlaceholder')}
            aria-invalid={errors.name ? true : undefined}
          />
        </Field>
        <Field
          label={t('email')}
          htmlFor="signup-email"
          error={errors.email ? tErr(errors.email) : undefined}
        >
          <TextInput
            id="signup-email"
            name="email"
            type="email"
            dir="ltr"
            autoComplete="email"
            value={fields.email}
            onChange={e => set('email', e.target.value)}
            placeholder={t('emailPlaceholder')}
            aria-invalid={errors.email ? true : undefined}
          />
        </Field>
        <Field
          label={t('phone')}
          htmlFor="signup-phone"
          hint={t('phoneHelp')}
          error={errors.phone ? tErr(errors.phone) : undefined}
        >
          <TextInput
            id="signup-phone"
            name="phone"
            required
            type="tel"
            dir="ltr"
            inputMode="tel"
            autoComplete="tel-national"
            value={fields.phone}
            onChange={e => set('phone', e.target.value)}
            placeholder={t('phonePlaceholder')}
            aria-invalid={errors.phone ? true : undefined}
          />
        </Field>
        <div>
          <PasswordField
            id="signup-password"
            name="password"
            label={t('password')}
            autoComplete="new-password"
            value={fields.password}
            onChange={e => set('password', e.target.value)}
            aria-invalid={passwordUnmet || undefined}
            aria-describedby="signup-password-rules"
          />
          <PasswordRules
            id="signup-password-rules"
            password={fields.password}
            submitted={passwordUnmet}
          />
        </div>
        <div>
          <label
            htmlFor="signup-legal"
            className="flex min-h-11 items-start gap-1 text-sm leading-6 text-foreground"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center">
              <input
                id="signup-legal"
                ref={legalRef}
                name="acceptedLegal"
                type="checkbox"
                required
                checked={agreed}
                onChange={e => {
                  setAgreed(e.target.checked);
                  setLegalError(false);
                }}
                aria-invalid={legalError || undefined}
                aria-describedby={legalError ? 'signup-legal-error' : undefined}
                className="h-5 w-5 shrink-0"
              />
            </span>
            <span className="py-2.5">
              {t('legal.prefix')}
              {SIGNUP_LEGAL_DOCS.map((key, i) => (
                <Fragment key={key}>
                  {i > 0 && t('legal.sep')}
                  <a
                    data-inline-link
                    href={legalPolicyUrl(key, locale)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary-ink underline underline-offset-4"
                  >
                    {t(LEGAL_DOC_LABEL[key])}
                    <span className="sr-only"> {t('legal.newTab')}</span>
                  </a>
                </Fragment>
              ))}
            </span>
          </label>
          {legalError && (
            <p id="signup-legal-error" role="alert" className="text-sm text-destructive-ink">
              {tErr('legalRequired')}
            </p>
          )}
        </div>
        {/* Honeypot: clipped to 1px, not focusable, not announced (the wrapper AND the input are aria-hidden). A bot fills it; a person never does.
            Clipped, not `left:-10000px`: in this RTL page that offset made the document 10,390px wide. */}
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            width: 1,
            height: 1,
            overflow: 'hidden',
            clip: 'rect(0 0 0 0)',
            whiteSpace: 'nowrap',
          }}
        >
          <label htmlFor="signup-company-site">{t('companyWebsite')}</label>
          <input
            id="signup-company-site"
            name="company_site"
            type="text"
            tabIndex={-1}
            aria-hidden="true"
            autoComplete="off"
            value={honeypot}
            onChange={e => setHoneypot(e.target.value)}
          />
        </div>
        <TurnstileWidget onToken={setTurnstileToken} language={locale} resetKey={turnstileReset} />
        {tokenError !== null && (
          <ErrorState compact message={tokenError} onRetry={() => void loadFormToken()} />
        )}
        <Button type="submit" size="lg" className="w-full" disabled={submitting}>
          {submitting ? t('submitting') : t('submit')}
        </Button>
      </ReadyForm>
    </AuthShell>
  );
}
