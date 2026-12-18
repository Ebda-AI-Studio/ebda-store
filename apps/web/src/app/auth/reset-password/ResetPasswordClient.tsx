'use client';

import { useEffect, useRef, useState } from 'react';
import { useAuthFormSubmit } from '../../../hooks/useAuthFormSubmit';
import { forgetEmailedToken, takeEmailedToken } from '../../../lib/emailed-token';
import Link from '../../../components/StoreLink';
import { Button, Input } from '@ebda/ui';
import { ReadyForm } from '@ebda/ui/ready-form';
import { api } from '@/lib/api';
import { MinimalChrome } from '../../../components';
import { passwordPolicyError } from '../register/validate-registration';
import { useStoreUrl } from '../../../contexts/StoreContext';
import { useLanguage } from '../../../contexts/LanguageContext';
import { authRefusalText } from '../../../lib/auth-refusal';
import { PasswordChecklist } from '../../../components/PasswordChecklist';
import { isPasswordPolicyMet } from '@ebda/shared';

/** Separates the English and Arabic sentence of an error kept as a pair. */
const PAIR_SEP = '\u0001';

function ResetPasswordForm() {
  const { isLoading, error, setError, submit } = useAuthFormSubmit();
  // The mailed link carries the token in the #fragment (a link mailed before that change has `?token=`). It is read ONCE
  // after mount, taken out of the address bar at once and kept in memory (lib/emailed-token), so the page, a remount and a
  // language switch all still hold it. `undefined` = not read yet, so the "no token" notice does not flash before the read.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    setToken(takeEmailedToken());
  }, []);
  const storeUrl = useStoreUrl();
  const { t } = useLanguage();
  // An error is kept as BOTH sentences and picked when it is rendered, so a language switch changes it in place (the hook keeps
  // a plain string, so the pair rides in it behind a separator no sentence contains; a server message has no separator).
  const pair = (en: string, ar: string) => `${en}${PAIR_SEP}${ar}`;
  const shown = (e: string) =>
    e.includes(PAIR_SEP) ? t(...(e.split(PAIR_SEP) as [string, string])) : e;

  // Counts the links taken: an answer for a link that is no longer the newest is dropped (it must not show on the new link,
  // turn the page to "reset successfully", or clear the new link's token).
  const link = useRef(0);
  const [success, setSuccess] = useState(false);
  const [formData, setFormData] = useState({
    newPassword: '',
    confirmPassword: '',
  });

  // A new link opened in THIS tab (same page, only the fragment differs: no page load, so the mount effect does not run again):
  // take its token, drop any error about the old one, and clean the bar.
  useEffect(() => {
    const onHashChange = () => {
      if (!new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token')) return;
      link.current += 1;
      setToken(takeEmailedToken());
      setSuccess(false);
      setFormData({ newPassword: '', confirmPassword: '' });
      setError('');
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [setError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    // The page may be submitted before its first effect ran (the server HTML is usable): read the address bar now.
    const activeToken = token ?? takeEmailedToken();
    if (!activeToken) {
      setError(
        pair(
          'Invalid or missing reset token. Please request a new password reset link.',
          'رمز تغيير كلمة المرور مش صالح أو مش موجود. اطلب رابط جديد.'
        )
      );
      return;
    }

    if (formData.newPassword !== formData.confirmPassword) {
      setError(pair('Passwords do not match.', 'كلمة المرور وتأكيدها مش زي بعض.'));
      return;
    }

    // The shared policy, not just the length (a weak password got the server's English 400).
    const weak = passwordPolicyError(formData.newPassword, pair);
    if (weak) {
      setError(weak);
      return;
    }

    const mine = link.current;
    let stale = false; // an older link's REFUSAL arrived after a newer link was taken: dropped
    let late = false; // an older link's SUCCESS arrived after a newer link was taken: shown, the password has changed
    const ok = await submit(
      async () => {
        // The API's reset-password endpoint accepts { token, password }
        let result;
        try {
          result = await api.resetPassword(activeToken, formData.newPassword);
        } catch (err) {
          if (mine !== link.current) {
            stale = true; // the answer is for a link that is no longer the newest: not shown
            return;
          }
          throw err;
        }
        if (mine !== link.current && result.success) {
          late = true; // the password changed, so the newer link is dead by now: the shopper must hear it
        } else if (mine !== link.current) {
          stale = true;
          return;
        }

        if (!result.success) {
          // A throttle is "wait and try again", not a failure of the link —
          // and the server's rate-limit message is English-only (#2162's
          // sibling surface).
          if (result.error?.code === 'TOKEN_INVALID') {
            throw new Error(
              pair(
                'This reset link has expired or was already used. Request a new one.',
                'رابط تغيير كلمة المرور ده انتهى أو اتستخدم. اطلب رابط جديد.'
              )
            );
          }
          const refusal = authRefusalText(result.error, pair);
          if (refusal) throw new Error(refusal);
          throw new Error(
            result.error?.message || pair('Failed to reset password', 'تغيير كلمة المرور منفعش')
          );
        }
      },
      pair('Failed to reset password. Please try again.', 'تغيير كلمة المرور منفعش. جرّب تاني.')
    );
    if (ok && !stale && (late || mine === link.current)) {
      forgetEmailedToken();
      setSuccess(true);
    }
  };

  return (
    <MinimalChrome languageSwitch>
      <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center bg-background px-4 py-12 sm:px-6 lg:px-8">
        <div className="w-full max-w-md space-y-8">
          {/* Header — logo lives in MinimalChrome; keep only the page heading. */}
          <div className="text-center">
            <h2 className="text-3xl font-bold tracking-tight text-foreground">
              {t('Reset your password', 'إعادة تعيين كلمة المرور')}
            </h2>
            {/* The no-token view has no form, so it does not say "below". */}
            {token !== null && (
              <p className="mt-2 text-sm text-muted-foreground">
                {t('Enter your new password below.', 'اكتب كلمة المرور الجديدة تحت.')}
              </p>
            )}
          </div>

          {/* Form */}
          <div className="rounded-xl border bg-card p-8 shadow-sm">
            {success ? (
              <div className="space-y-4 text-center">
                <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-success/20">
                  <svg
                    className="h-8 w-8 text-success-ink"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M5 13l4 4L19 7"
                    />
                  </svg>
                </div>
                <h3 className="text-lg font-semibold text-foreground">
                  {t('Password reset successfully', 'كلمة المرور اتغيّرت')}
                </h3>
                <p className="text-sm text-muted-foreground">
                  {t(
                    'Your password has been updated. You can now sign in with your new password.',
                    'كلمة المرور اتحدّثت. تقدر تسجّل دخول دلوقتي بالكلمة الجديدة.'
                  )}
                </p>
                <Link
                  href={storeUrl('/auth/login')}
                  className="mt-4 inline-flex min-h-[44px] items-center font-medium text-primary hover:underline"
                >
                  {t('Back to sign in', 'العودة لتسجيل الدخول')}
                </Link>
              </div>
            ) : (
              <>
                {error && (
                  <div className="mb-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink">
                    {shown(error)}
                  </div>
                )}

                {token === null && (
                  <div className="space-y-4 text-center">
                    <div
                      role="alert"
                      className="rounded-lg bg-warning/10 p-3 text-sm text-warning-ink"
                    >
                      {t(
                        'No reset token found. Open the link from your password reset email again.',
                        'ملقيناش رمز تغيير كلمة المرور. افتح الرابط من إيميل تغيير كلمة المرور تاني.'
                      )}
                    </div>
                    {/* No link, nothing to type a new password for: only the way to ask for a new one. */}
                    <Link
                      href={storeUrl('/auth/forgot-password')}
                      className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-primary px-6 py-3 font-medium text-primary-foreground hover:bg-primary/90 transition"
                    >
                      {t('Ask for a new link', 'اطلب رابط جديد')}
                    </Link>
                  </div>
                )}

                {token !== null && (
                  <ReadyForm onSubmit={handleSubmit} className="space-y-6">
                    <Input
                      label={t('New Password', 'كلمة المرور الجديدة')}
                      type="password"
                      autoComplete="new-password"
                      value={formData.newPassword}
                      onChange={e => setFormData({ ...formData, newPassword: e.target.value })}
                      required
                      aria-describedby="reset-password-rules"
                    />
                    <PasswordChecklist id="reset-password-rules" value={formData.newPassword} />

                    <Input
                      label={t('Confirm New Password', 'تأكيد كلمة المرور الجديدة')}
                      type="password"
                      autoComplete="new-password"
                      value={formData.confirmPassword}
                      onChange={e => setFormData({ ...formData, confirmPassword: e.target.value })}
                      required
                    />

                    <Button
                      type="submit"
                      className="w-full"
                      size="lg"
                      isLoading={isLoading}
                      disabled={!isPasswordPolicyMet(formData.newPassword)}
                    >
                      {t('Reset Password', 'إعادة تعيين كلمة المرور')}
                    </Button>
                  </ReadyForm>
                )}

                {token !== null && (
                  <div className="mt-4 text-center">
                    <Link
                      href={storeUrl('/auth/login')}
                      className="inline-flex min-h-[44px] items-center text-sm text-primary hover:underline"
                    >
                      {t('Back to sign in', 'العودة لتسجيل الدخول')}
                    </Link>
                  </div>
                )}
              </>
            )}
          </div>

          {token !== null && (
            <p className="text-center text-xs text-muted-foreground">
              {t('Need a new reset link?', 'محتاج رابط جديد؟')}{' '}
              <Link
                href={storeUrl('/auth/forgot-password')}
                className="inline-flex min-h-[44px] items-center text-primary underline underline-offset-2"
              >
                {t('Request password reset', 'طلب إعادة تعيين كلمة المرور')}
              </Link>
            </p>
          )}
        </div>
      </div>
    </MinimalChrome>
  );
}

export default function ResetPasswordClient() {
  return <ResetPasswordForm />;
}
