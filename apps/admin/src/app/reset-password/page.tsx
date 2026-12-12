'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ReadyForm } from '@ebda/ui/ready-form';
import { Button } from '@/components/ui/Button';
import { PASSWORD_RESET_TTL_MINUTES, promisedTime } from '@ebda/shared';
import { AuthShell } from '@/components/auth/AuthShell';
import { PasswordField, PasswordRules } from '@/components/auth/PasswordRules';
import { Field, TextInput } from '@/components/ui/Field';
import { AccountsError, accountsFetch } from '../../lib/accounts';
import { isStrongPassword } from '../../lib/onboarding-validation';
import { useT } from '@/i18n/useT';
import { forgetEmailedLink, takeEmailedLink } from '../../lib/emailed-link';

type Phase = 'loading' | 'form' | 'invalid' | 'success';

/**
 * Ebda Store "choose a new password", opened from the reset email
 * (`/reset-password?email=…#code=…`).
 *
 * The code is a bearer credential for the account, so it is read once and
 * removed from the address bar before anything else can see it: analytics
 * pageviews, error reports, the browser history and a Referer would all
 * otherwise carry the full URL. React runs this page's effect before the
 * providers' effects, so the URL is clean before PostHog is even imported.
 */
export default function ResetPasswordPage() {
  const t = useT('auth.reset');
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>('loading');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<{ password?: boolean; confirm?: string }>({});
  // The password rows turn red only after a failed submit (UIUX B1.5), never while typing.
  const [triedSubmit, setTriedSubmit] = useState(false);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Strict mode runs effects twice in dev; the second run would read the
  // already-cleaned URL and wrongly report the link as invalid.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const link = takeEmailedLink();
    if (link) {
      setEmail(link.email);
      setCode(link.code);
      setPhase('form');
    } else {
      setPhase('invalid');
    }
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    setTriedSubmit(true);
    const found: typeof errors = {};
    if (!isStrongPassword(password)) found.password = true;
    if (confirm !== password) found.confirm = t('mismatch');
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    setSubmitting(true);
    try {
      await accountsFetch('/password/reset', { json: { email, code, newPassword: password } });
      setSubmitting(false);
      setCode('');
      forgetEmailedLink();
      setPhase('success');
    } catch (e) {
      setSubmitting(false);
      if (e instanceof AccountsError && e.code === 'INVALID_CODE') {
        forgetEmailedLink();
        setPhase('invalid');
      } else if (e instanceof AccountsError && e.code === 'VALIDATION_ERROR') {
        // The server refused a password the client rules passed: say so in words as well as on the rows.
        setErrors({ password: true });
        setFormError(t('passwordRejected'));
      } else
        setFormError(
          e instanceof AccountsError && e.status === 429 ? t('rateLimited') : t('generic')
        );
    }
  }

  const backLink = (
    <Link
      href="/login"
      className="inline-flex min-h-11 items-center text-primary-ink underline underline-offset-4"
    >
      {t('backToLogin')}
    </Link>
  );

  if (phase === 'loading') {
    return <AuthShell title={t('title')}>{null}</AuthShell>;
  }

  if (phase === 'invalid') {
    return (
      <AuthShell title={t('invalidTitle')} switchLine={backLink}>
        <p role="alert" className="text-sm leading-relaxed text-muted-foreground">
          {t('invalidBody', promisedTime(PASSWORD_RESET_TTL_MINUTES))}
        </p>
        <div className="mt-6">
          <Button
            type="button"
            size="lg"
            className="w-full"
            onClick={() => router.push('/forgot-password')}
          >
            {t('requestNew')}
          </Button>
        </div>
      </AuthShell>
    );
  }

  if (phase === 'success') {
    return (
      <AuthShell title={t('successTitle')}>
        <p role="status" className="text-sm leading-relaxed text-muted-foreground">
          {t('successBody')}
        </p>
        <Button
          type="button"
          size="lg"
          className="mt-6 w-full"
          onClick={() => router.replace('/login')}
        >
          {t('signIn')}
        </Button>
      </AuthShell>
    );
  }

  const passwordUnmet = triedSubmit && Boolean(errors.password);

  return (
    <AuthShell title={t('title')} subtitle={t('subtitle')} switchLine={backLink}>
      <ReadyForm className="space-y-4" onSubmit={handleSubmit} noValidate>
        {formError && (
          <div
            role="alert"
            className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink"
          >
            {formError}
          </div>
        )}
        <div>
          <PasswordField
            id="reset-password"
            name="password"
            label={t('password')}
            autoComplete="new-password"
            autoFocus
            value={password}
            onChange={e => {
              setPassword(e.target.value);
              setErrors(prev => ({ ...prev, password: undefined }));
            }}
            aria-invalid={passwordUnmet || undefined}
            aria-describedby="reset-password-rules"
          />
          <PasswordRules id="reset-password-rules" password={password} submitted={passwordUnmet} />
        </div>
        <Field label={t('confirm')} htmlFor="reset-password-confirm" error={errors.confirm}>
          <TextInput
            id="reset-password-confirm"
            name="confirmPassword"
            type="password"
            dir="ltr"
            autoComplete="new-password"
            value={confirm}
            onChange={e => {
              setConfirm(e.target.value);
              setErrors(prev => ({ ...prev, confirm: undefined }));
            }}
            aria-invalid={errors.confirm ? true : undefined}
          />
        </Field>
        <Button type="submit" size="lg" className="w-full" disabled={submitting}>
          {submitting ? t('submitting') : t('submit')}
        </Button>
      </ReadyForm>
    </AuthShell>
  );
}
