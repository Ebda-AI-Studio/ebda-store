'use client';

import { useState, useEffect, useRef } from 'react';
import Link from '../../../components/StoreLink';
import { MinimalChrome } from '../../../components';
import ResendVerification from '../../../components/ResendVerification';
import { useStoreUrl } from '../../../contexts/StoreContext';
import { useLanguage } from '../../../contexts/LanguageContext';
import { API_URL } from '../../../lib/api';
import {
  forgetEmailedToken,
  markVerifiedOnThisPage,
  takeEmailedToken,
  verifiedOnThisPage,
} from '../../../lib/emailed-token';

/**
 * `retry` is a TRANSIENT failure — the verification endpoint throttled us
 * (#1863: a shared Egypt carrier/office IP) or the network dropped. The
 * link itself may be perfectly valid, so this state must never read
 * "Invalid Link" and must offer a way to try the SAME token again (#2162):
 * Login is a dead end for an address that is still unverified.
 */
type VerifyState = 'loading' | 'success' | 'error' | 'retry';

type RetryReason = 'throttled' | 'network';

/** Why the page shows an error: a CODE, translated when it is rendered, so a language switch changes the sentence in place. */
type ErrorReason = 'no-token' | 'expired' | 'invalid';

export default function VerifyEmailClient() {
  const storeUrl = useStoreUrl();
  const { t } = useLanguage();
  const [state, setState] = useState<VerifyState>('loading');
  const [retryReason, setRetryReason] = useState<RetryReason>('throttled');
  const [errorReason, setErrorReason] = useState<ErrorReason>('invalid');
  // Guard against StrictMode double-invoke in development
  const called = useRef(false);
  // Each verify() is numbered: a link pasted while an earlier one is still being answered starts a newer attempt, and an
  // answer that is not the newest one's is dropped (it must not replace the newer result, nor clear the newer token).
  const attempt = useRef(0);
  // Set once ANY attempt on this page succeeded. A success is final: the address is verified, so a later answer from a newer
  // link (a throttle, a 5xx, a refusal of a second link) must never replace "Email Verified!" with a retry or an error.
  const verified = useRef(false);

  const errorMessage =
    errorReason === 'no-token'
      ? t(
          'No verification token was found. Open the link from your email again.',
          'مفيش رمز تأكيد. افتح الرابط من الإيميل تاني.'
        )
      : errorReason === 'expired'
        ? t(
            'This verification link has expired. Please request a new one.',
            'رابط التأكيد ده انتهى. اطلب رابط جديد.'
          )
        : t('The verification link is invalid or has expired.', 'رابط التأكيد مش صالح أو انتهى.');

  async function verify() {
    const mine = ++attempt.current;
    const latest = () => mine === attempt.current;
    // A reload keeps the tab's "verified" flag but not this ref, so the success stays final after a reload too.
    if (verifiedOnThisPage()) verified.current = true;
    setState('loading');
    // The token rides in the #fragment (a link mailed before that change has `?token=`). Read once, taken out of the
    // address bar at once and kept in memory, so "Try again" below posts the SAME token.
    const token = takeEmailedToken();

    if (!token) {
      // A refresh (or a language switch that loads the page again) after a SUCCESSFUL verification has no token left: the
      // shopper is verified, so say so instead of "Invalid Link". The flag is not a credential, and it lives for this tab only.
      if (verifiedOnThisPage()) {
        setState('success');
        return;
      }
      setErrorReason('no-token');
      setState('error');
      return;
    }

    try {
      const res = await fetch(`${API_URL}/auth/verify-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });

      const json = await res.json().catch(() => null);
      if (!latest()) {
        // An older link's SUCCESS that arrives after a newer link was taken is still shown: the address IS verified now. (This
        // takes the two links to belong to the same account, which is what a resend produces; a link of another account that
        // succeeds says "verified" for that address, which is true.) An older link's refusal or throttle stays dropped.
        if (res.ok && json?.success) {
          verified.current = true;
          forgetEmailedToken();
          markVerifiedOnThisPage();
          setState('success');
        }
        return;
      }

      if (res.ok && json?.success) {
        verified.current = true;
        forgetEmailedToken();
        markVerifiedOnThisPage();
        setState('success');
      } else if (verified.current) {
        // An earlier link already verified this page: the newest link's refusal or throttle changes nothing the shopper needs.
        // The success view offers no "Try again", so the newest token is dropped whatever the answer was.
        forgetEmailedToken();
        setState('success');
      } else if (res.status === 429 || json?.error?.code === 'RATE_LIMITED') {
        setRetryReason('throttled');
        setState('retry');
      } else if (res.status >= 500 || !json) {
        // The server could not answer (5xx, or a non-JSON edge error page):
        // nothing is known about the link, so it is not called invalid.
        setRetryReason('network');
        setState('retry');
      } else {
        // A refused link (expired, used, invalid) is never retried with the same token.
        forgetEmailedToken();
        // The server's message is English-only; the shopper sees localized
        // copy keyed on the error code instead.
        setErrorReason(json.error?.code === 'TOKEN_EXPIRED' ? 'expired' : 'invalid');
        setState('error');
      }
    } catch {
      if (!latest()) return;
      if (verified.current) {
        forgetEmailedToken();
        setState('success');
        return;
      }
      setRetryReason('network');
      setState('retry');
    }
  }

  useEffect(() => {
    if (called.current) return;
    called.current = true;
    verify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A new link opened in THIS tab (pasted into the bar, or a second click on the mail): same page, only the fragment differs, so
  // there is no page load and the effect above does not run again. Take the new token the same way. A separate effect, so a
  // strict-mode remount (which skips the guarded one above) still has its listener.
  useEffect(() => {
    const onHashChange = () => {
      if (new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token')) verify();
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <MinimalChrome languageSwitch>
      <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center bg-background px-4 py-12 sm:px-6 lg:px-8">
        <div className="w-full max-w-md text-center">
          <div className="rounded-xl border bg-card p-8 shadow-sm">
            {state === 'loading' && (
              <>
                <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-info/10">
                  <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
                </div>
                <h1 className="mt-6 text-2xl font-bold text-foreground">
                  {t('Verifying your email', 'بنأكد بريدك الإلكتروني')}
                </h1>
                <p className="mt-2 text-muted-foreground">
                  {t(
                    'Please wait while we verify your email address...',
                    'استنى شوية لحد ما نتأكد من بريدك...'
                  )}
                </p>
              </>
            )}

            {state === 'success' && (
              <>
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
                <h1 className="mt-6 text-2xl font-bold text-foreground">
                  {t('Email Verified!', 'بريدك اتأكد!')}
                </h1>
                <p className="mt-2 text-muted-foreground">
                  {t(
                    'Your email address has been verified successfully. You can now sign in to your account.',
                    'بريدك اتأكد. تقدر تسجّل دخول لحسابك دلوقتي.'
                  )}
                </p>
                <div className="mt-8">
                  <Link
                    href={storeUrl('/auth/login')}
                    className="inline-flex w-full items-center justify-center rounded-lg bg-primary px-6 py-3 font-medium text-primary-foreground hover:bg-primary/90 transition"
                  >
                    {t('Go to Login', 'الذهاب لتسجيل الدخول')}
                  </Link>
                </div>
              </>
            )}

            {state === 'retry' && (
              <>
                <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-info/10">
                  <svg
                    className="h-8 w-8 text-info-ink"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                    />
                  </svg>
                </div>
                <h1 className="mt-6 text-2xl font-bold text-foreground">
                  {retryReason === 'throttled'
                    ? t('Too many attempts', 'محاولات كتير')
                    : t("We couldn't verify right now", 'معرفناش نتأكد دلوقتي')}
                </h1>
                <p className="mt-2 text-muted-foreground" role="status">
                  {retryReason === 'throttled'
                    ? t(
                        'Your link is still valid. Please wait a few minutes, then try again. If you reload this page, open the link from your email again.',
                        'رابطك لسه شغال. استنى كام دقيقة وجرّب تاني. لو حدّثت الصفحة، افتح الرابط من الإيميل تاني.'
                      )
                    : t(
                        'Please check your connection and try again. Your link is still valid. If you reload this page, open the link from your email again.',
                        'اتأكد من اتصالك وجرّب تاني. رابطك لسه شغال. لو حدّثت الصفحة، افتح الرابط من الإيميل تاني.'
                      )}
                </p>
                <div className="mt-8 flex flex-col gap-3">
                  <button
                    type="button"
                    onClick={() => verify()}
                    className="inline-flex w-full items-center justify-center rounded-lg bg-primary px-6 py-3 font-medium text-primary-foreground hover:bg-primary/90 transition"
                  >
                    {t('Try again', 'جرّب تاني')}
                  </button>
                  <Link
                    href={storeUrl('/')}
                    className="inline-flex w-full items-center justify-center rounded-lg border border-input px-6 py-3 font-medium text-foreground hover:bg-muted transition"
                  >
                    {t('Back to Home', 'العودة للرئيسية')}
                  </Link>
                </div>
              </>
            )}

            {state === 'error' && (
              <>
                <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-destructive/20">
                  <svg
                    className="h-8 w-8 text-destructive-ink"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M6 18L18 6M6 6l12 12"
                    />
                  </svg>
                </div>
                <h1 className="mt-6 text-2xl font-bold text-foreground">
                  {t('Invalid Link', 'رابط غير صالح')}
                </h1>
                <p className="mt-2 text-muted-foreground">{errorMessage}</p>
                {/* A missing, invalid or expired link: ask for a new one. The route answers the same for every address. */}
                <div className="mt-6 text-start">
                  <ResendVerification
                    email=""
                    signInLink={false}
                    label={t('Send a new link', 'ابعتلي رابط جديد')}
                  />
                </div>
                <div className="mt-8 flex flex-col gap-3">
                  <Link
                    href={storeUrl('/auth/login')}
                    className="inline-flex w-full items-center justify-center rounded-lg bg-primary px-6 py-3 font-medium text-primary-foreground hover:bg-primary/90 transition"
                  >
                    {t('Go to Login', 'الذهاب لتسجيل الدخول')}
                  </Link>
                  <Link
                    href={storeUrl('/')}
                    className="inline-flex w-full items-center justify-center rounded-lg border border-input px-6 py-3 font-medium text-foreground hover:bg-muted transition"
                  >
                    {t('Back to Home', 'العودة للرئيسية')}
                  </Link>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </MinimalChrome>
  );
}
