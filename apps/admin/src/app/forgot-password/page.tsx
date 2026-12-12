'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ReadyForm } from '@ebda/ui/ready-form';
import { Button } from '@/components/ui/Button';
import { PASSWORD_RESET_TTL_MINUTES, isValidEmail, promisedTime } from '@ebda/shared';
import { AuthShell } from '@/components/auth/AuthShell';
import { Field, TextInput } from '@/components/ui/Field';
import { AccountsError, accountsFetch } from '../../lib/accounts';
import { useT } from '@/i18n/useT';

/**
 * Ebda Store "forgot password": ask for the address, then ALWAYS show the same
 * "check your email" screen. The API answers identically whether or not an
 * account exists, and this page must not re-open that oracle by branching on
 * anything but a rate limit or a network failure.
 */
export default function ForgotPasswordPage() {
  const t = useT('auth.forgot');
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    const value = email.trim();
    if (!isValidEmail(value)) {
      setFieldError(t('emailInvalid'));
      return;
    }
    setSubmitting(true);
    // The shared identity service owns merchant sign-in and answers identically whether or not the address exists.
    try {
      await accountsFetch('/password/forgot', { json: { email: value } });
    } catch (e) {
      setSubmitting(false);
      setFormError(
        e instanceof AccountsError && e.status === 429 ? t('rateLimited') : t('generic')
      );
      return;
    }
    setSubmitting(false);
    setSentTo(value);
  }

  const backLink = (
    <Link
      href="/login"
      className="inline-flex min-h-11 items-center text-primary-ink underline underline-offset-4"
    >
      {t('backToLogin')}
    </Link>
  );

  if (sentTo) {
    return (
      <AuthShell title={t('sentTitle')} switchLine={backLink}>
        <p role="status" className="text-sm leading-relaxed text-muted-foreground">
          {t('sentBody', { email: sentTo, ...promisedTime(PASSWORD_RESET_TTL_MINUTES) })}
        </p>
        <p className="mt-3 text-sm text-muted-foreground">{t('sentHint')}</p>
        <div className="mt-6">
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="w-full"
            onClick={() => {
              setSentTo(null);
              setEmail('');
            }}
          >
            {t('tryAgain')}
          </Button>
        </div>
      </AuthShell>
    );
  }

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
        <Field label={t('email')} htmlFor="forgot-email" error={fieldError || undefined}>
          <TextInput
            id="forgot-email"
            name="email"
            type="email"
            dir="ltr"
            autoComplete="email"
            autoFocus
            value={email}
            onChange={e => {
              setEmail(e.target.value);
              setFieldError('');
            }}
            placeholder={t('emailPlaceholder')}
            aria-invalid={fieldError ? true : undefined}
          />
        </Field>
        <Button type="submit" size="lg" className="w-full" disabled={submitting}>
          {submitting ? t('submitting') : t('submit')}
        </Button>
      </ReadyForm>
    </AuthShell>
  );
}
