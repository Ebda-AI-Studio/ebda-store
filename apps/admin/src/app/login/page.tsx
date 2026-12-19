'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ReadyForm } from '@ebda/ui/ready-form';
import { Button } from '@/components/ui/Button';
import { useAuth, postLoginDestination, goAfterSignIn, type MfaChallenge } from '../../lib/auth';
import { isPasskeyCancel, passkeyAutofillSupported, passkeysSupported } from '../../lib/passkeys';
import { useT } from '@/i18n/useT';
import { Field, TextInput } from '@/components/ui/Field';
import { AuthShell } from '@/components/auth/AuthShell';
import { signInProduct, type SignInProduct } from '../../lib/sign-in-return';
import { consumeSessionEndReason, type SessionEndReason } from '../../lib/session-ended';
import { SignInError } from '../../lib/sign-in-error';
import { SIGN_IN_CODE_TTL_MINUTES, promisedTime } from '@ebda/shared';
import { ResendConfirmation } from '@/components/auth/ResendConfirmation';
import { useResendConfirmation } from '@/components/auth/useResendConfirmation';

const REMEMBER_EMAIL_KEY = 'force-admin-remember-email';

export default function LoginPage() {
  const t = useT('auth.login');
  // Which product sent the person here (?product=chat from Ebda Chat); anything else is the Store (Ruling SIGNIN-RETURN-1).
  // `null` until the query is read: the first render is neutral, so a Chat visitor never sees the Store's name first.
  const [product, setProduct] = useState<SignInProduct | null>(null);
  useEffect(() => {
    setProduct(signInProduct(new URLSearchParams(window.location.search).get('product')));
  }, []);
  const tp = (key: 'title' | 'subtitle') => {
    if (product === null) return key === 'title' ? t('title') : '';
    return t(product === 'chat' ? (`${key}Chat` as const) : key);
  };
  const tSignup = useT('onboarding.signup');
  const router = useRouter();
  const {
    login,
    completeMfaLogin,
    loginWithPasskey,
    requestLoginCode,
    loginWithCode,
    isLoading: authLoading,
    isAuthenticated,
  } = useAuth();
  const [email, setEmail] = useState('');
  const resend = useResendConfirmation(email);
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [error, setError] = useState('');
  // Offer a new confirmation link: the account is unconfirmed, or it may be (a fresh sign-up gets the wrong-password answer
  // until its email is confirmed). Shown for every address alike, so it says nothing about who has an account.
  const [confirmHelp, setConfirmHelp] = useState<'unconfirmed' | 'maybe' | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  // A revoked session sends people here with ?ended=1 (and the flag): say why, calmly, once.
  // A platform admin past the Ruling ID-15 limit comes with ?ended=reauth: the note says it is for their security.
  const [endReason, setEndReason] = useState<SessionEndReason | null>(null);
  const sessionEnded = endReason !== null;
  const [signInAgain, setSignInAgain] = useState(false);
  const [stepUp, setStepUp] = useState(false);
  useEffect(() => {
    setEndReason(consumeSessionEndReason(window.location.search));
    if (new URLSearchParams(window.location.search).get('ended') === 'again') setSignInAgain(true);
    if (new URLSearchParams(window.location.search).get('stepup') === '1') setStepUp(true);
  }, []);

  // On mount: prefill email + check box if a remembered email exists.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = localStorage.getItem(REMEMBER_EMAIL_KEY);
    if (saved) {
      setEmail(saved);
      setRememberMe(true);
    }
  }, []);

  // Already signed in → skip the form. This is also how a session that was
  // only *throttled* elsewhere recovers: AuthProvider's mount check now runs
  // on /login too (#1814), so a reload here can turn a surviving refresh
  // token back into `isAuthenticated` without a password, and this effect is
  // what actually carries the user onward instead of leaving them staring at
  // a login form they don't need.
  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      goAfterSignIn(router, postLoginDestination(), 'replace');
    }
  }, [authLoading, isAuthenticated, router]);

  // Passkeys (Ruling PASSKEY-4: a passkey satisfies MFA, so there is no code step after it).
  // Capability check only on load; the ceremony - and its /begin request - starts ON DEMAND (review M3),
  // so a page load costs the passkey limiter nothing.
  const [canUsePasskey, setCanUsePasskey] = useState(false);
  const conditionalStarted = useRef(false);
  useEffect(() => {
    setCanUsePasskey(passkeysSupported());
  }, []);

  // Conditional UI: on the first focus of the email field the browser offers the saved passkey in its
  // autofill list; the promise settles only if the person picks one. The button below replaces it.
  function startConditionalPasskey() {
    if (conditionalStarted.current || !canUsePasskey) return;
    conditionalStarted.current = true;
    void passkeyAutofillSupported().then(ok => {
      if (!ok) return;
      loginWithPasskey('conditional').catch(() => {
        /* cancelled, replaced, or not chosen: the password form is still right there */
      });
    });
  }

  async function handlePasskey() {
    setError('');
    setIsLoading(true);
    try {
      await loginWithPasskey('modal');
    } catch (err) {
      if (!isPasskeyCancel(err)) {
        setError(
          err instanceof SignInError || (err instanceof Error && err.message === t('accessDenied'))
            ? err.message
            : t('passkeyFailed')
        );
      }
    } finally {
      setIsLoading(false);
    }
  }

  // MFA step state
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallenge | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [useBackupCode, setUseBackupCode] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setConfirmHelp(null);
    setIsLoading(true);

    try {
      const result = await login(email, password);
      if (result && result.mfaRequired) {
        setMfaChallenge(result);
      } else {
        // Login succeeded — persist or clear the remembered email.
        if (typeof window !== 'undefined') {
          if (rememberMe) {
            localStorage.setItem(REMEMBER_EMAIL_KEY, email);
          } else {
            localStorage.removeItem(REMEMBER_EMAIL_KEY);
          }
        }
      }
      // If result is void the login succeeded and login() navigated to the
      // ?returnTo= destination (or '/') via postLoginDestination()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('loginFailed'));
      if (err instanceof SignInError) {
        if (err.key === 'emailNotVerified') setConfirmHelp('unconfirmed');
        else if (err.key === 'invalidCredentials') setConfirmHelp('maybe');
      }
    } finally {
      setIsLoading(false);
    }
  }

  // E-mailed sign-in code (merchant owners, canon decision 46). The request answers the same for every address, so the page
  // always moves to the code step; a code session is weak on purpose (a later money or credential change asks for the password).
  const [codeEmail, setCodeEmail] = useState<string | null>(null);
  const [signInCode, setSignInCode] = useState('');
  const [codeResent, setCodeResent] = useState(false);

  async function handleRequestCode(resend = false) {
    const address = (resend ? codeEmail : email)?.trim() ?? '';
    setError('');
    if (!address) {
      setError(t('codeNeedsEmail'));
      document.getElementById('email')?.focus();
      return;
    }
    setIsLoading(true);
    try {
      await requestLoginCode(address);
      setCodeEmail(address);
      setSignInCode('');
      setCodeResent(resend);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('loginFailed'));
    } finally {
      setIsLoading(false);
    }
  }

  async function handleCodeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!codeEmail) return;
    setError('');
    setIsLoading(true);
    try {
      const result = await loginWithCode(codeEmail, signInCode.trim());
      if (result && result.mfaRequired) {
        setCodeEmail(null);
        setMfaChallenge(result);
      }
      // void: signed in, loginWithCode navigated to the ?returnTo= destination (or '/')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('invalidCode'));
      setSignInCode('');
    } finally {
      setIsLoading(false);
    }
  }

  async function handleMfaSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!mfaChallenge) return;
    setError('');
    setIsLoading(true);

    try {
      await completeMfaLogin(mfaChallenge.challengeToken, mfaCode.trim());
      // completeMfaLogin navigates to the ?returnTo= destination (or '/') on success
    } catch (err) {
      setError(err instanceof Error ? err.message : t('mfaInvalid'));
      setMfaCode('');
    } finally {
      setIsLoading(false);
    }
  }

  // No full-screen spinner while the mount check runs (#2159): with a
  // throttled refresh bucket that check waits out MOUNT_RETRY_DELAYS_MS
  // (~21s), and the one page a locked-out admin needs was unreachable for all
  // of it. The form renders at once; the effect above still carries an
  // already-signed-in user onward when the check resolves, and a login that
  // lands first supersedes the check (#2161).
  // ── MFA step ───────────────────────────────────────────────────────────────
  if (mfaChallenge) {
    return (
      <AuthShell
        product={product}
        docTitle={tp('title')}
        title={t('mfaRequired')}
        subtitle={useBackupCode ? t('mfaBackupSubtitle') : t('mfaSubtitle')}
      >
        <ReadyForm className="space-y-4" onSubmit={handleMfaSubmit}>
          {error && (
            <div
              role="alert"
              className="rounded-lg bg-destructive/10 p-4 text-sm text-destructive-ink"
            >
              {error}
            </div>
          )}

          <Field label={t('mfaCode')} htmlFor="mfa-code">
            <TextInput
              id="mfa-code"
              name="code"
              type="text"
              inputMode={useBackupCode ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              autoFocus
              required
              value={mfaCode}
              onChange={e => setMfaCode(e.target.value)}
              className="text-center"
              placeholder={useBackupCode ? '••••••••••' : t('mfaCodePlaceholder')}
              maxLength={useBackupCode ? 10 : 6}
            />
          </Field>

          <Button
            type="submit"
            size="lg"
            className="w-full"
            disabled={isLoading || !mfaCode.trim()}
          >
            {isLoading ? (
              <>
                <svg className="me-2 h-4 w-4 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  />
                </svg>
                {t('mfaVerifying')}
              </>
            ) : (
              t('mfaVerify')
            )}
          </Button>

          <div className="text-center">
            <button
              type="button"
              onClick={() => {
                setUseBackupCode(b => !b);
                setMfaCode('');
                setError('');
              }}
              className="inline-flex min-h-11 items-center text-sm text-primary-ink hover:underline"
            >
              {useBackupCode ? t('mfaTotpLink') : t('mfaBackupLink')}
            </button>
          </div>
        </ReadyForm>
      </AuthShell>
    );
  }

  // ── E-mailed code step ─────────────────────────────────────────────────────
  if (codeEmail) {
    return (
      <AuthShell
        product={product}
        docTitle={tp('title')}
        title={t('codeTitle')}
        subtitle={t('codeSubtitle', {
          email: codeEmail,
          ...promisedTime(SIGN_IN_CODE_TTL_MINUTES),
        })}
      >
        <ReadyForm className="space-y-4" onSubmit={handleCodeSubmit}>
          {codeResent && !error && (
            <div
              role="status"
              className="rounded-lg border border-border bg-muted p-4 text-sm text-foreground"
            >
              {t('codeResent')}
            </div>
          )}
          {error && (
            <div
              role="alert"
              className="rounded-lg bg-destructive/10 p-4 text-sm text-destructive-ink"
            >
              {error}
            </div>
          )}

          <Field label={t('codeLabel')} htmlFor="sign-in-code">
            <TextInput
              id="sign-in-code"
              name="code"
              type="text"
              dir="ltr"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              required
              value={signInCode}
              onChange={e => setSignInCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              className="text-center"
              placeholder={t('mfaCodePlaceholder')}
              maxLength={6}
            />
          </Field>

          <Button
            type="submit"
            size="lg"
            className="w-full"
            disabled={isLoading || signInCode.trim().length !== 6}
          >
            {isLoading ? t('mfaVerifying') : t('signIn')}
          </Button>

          <div className="flex flex-wrap items-center justify-between gap-x-4">
            <button
              type="button"
              onClick={() => handleRequestCode(true)}
              disabled={isLoading}
              className="inline-flex min-h-11 items-center text-sm text-primary-ink hover:underline disabled:opacity-50"
            >
              {t('codeResend')}
            </button>
            <button
              type="button"
              onClick={() => {
                setCodeEmail(null);
                setSignInCode('');
                setCodeResent(false);
                setError('');
              }}
              className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:underline"
            >
              {t('codeBack')}
            </button>
          </div>
        </ReadyForm>
      </AuthShell>
    );
  }

  // ── Normal login step ──────────────────────────────────────────────────────
  return (
    <AuthShell
      product={product}
      title={tp('title')}
      subtitle={tp('subtitle')}
      switchLine={
        // Store sign-up copy names the Store: shown only once the product is known to be the Store.
        product === 'store' ? (
          <>
            {tSignup('noAccount')}{' '}
            <Link
              href="/signup"
              className="inline-flex min-h-11 items-center text-primary-ink underline underline-offset-4"
            >
              {tSignup('createStore')}
            </Link>
          </>
        ) : undefined
      }
    >
      <ReadyForm className="space-y-4" onSubmit={handleSubmit}>
        {(sessionEnded || signInAgain) && !error && (
          <div
            role="status"
            className="rounded-lg border border-border bg-muted p-4 text-sm text-foreground"
          >
            {t(
              endReason === 'reauth'
                ? 'reauthRequired'
                : sessionEnded
                  ? 'sessionEnded'
                  : 'signInAgain'
            )}
          </div>
        )}
        {stepUp && !sessionEnded && !error && (
          <div
            role="status"
            className="rounded-lg border border-border bg-muted p-4 text-sm text-foreground"
          >
            {t('stepUpRequired')}
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-lg bg-destructive/10 p-4 text-sm text-destructive-ink"
          >
            {error}
          </div>
        )}
        {error && confirmHelp && (
          <div className="space-y-2" data-testid="confirm-email-help">
            {confirmHelp === 'maybe' && (
              <p className="text-sm text-foreground">{t('justSignedUp')}</p>
            )}
            <ResendConfirmation resend={resend} />
          </div>
        )}

        <Field label={t('email')} htmlFor="email">
          <TextInput
            id="email"
            name="email"
            type="email"
            dir="ltr"
            autoComplete="username webauthn"
            onFocus={startConditionalPasskey}
            required
            value={email}
            onChange={e => setEmail(e.target.value)}
            placeholder={t('emailPlaceholder')}
          />
        </Field>

        <div>
          <Field label={t('password')} htmlFor="password">
            <TextInput
              id="password"
              name="password"
              type="password"
              dir="ltr"
              autoComplete="current-password"
              required
              value={password}
              onChange={e => setPassword(e.target.value)}
            />
          </Field>
          <div className="mt-1 text-end">
            <Link
              href="/forgot-password"
              className="inline-flex min-h-11 items-center text-sm text-primary-ink hover:underline"
            >
              {t('forgotPassword')}
            </Link>
          </div>
        </div>

        <label htmlFor="remember-me" className="flex min-h-11 items-center gap-3">
          <input
            id="remember-me"
            name="rememberMe"
            type="checkbox"
            className="h-5 w-5 rounded-md border-input accent-primary"
            checked={rememberMe}
            onChange={e => setRememberMe(e.target.checked)}
          />
          <span className="text-sm text-muted-foreground">{t('rememberMe')}</span>
        </label>

        <Button type="submit" size="lg" className="w-full" disabled={isLoading}>
          {isLoading ? (
            <>
              <svg className="me-2 h-4 w-4 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                />
              </svg>
              {t('signingIn')}
            </>
          ) : (
            t('signIn')
          )}
        </Button>

        {canUsePasskey && (
          <>
            <div className="relative py-2">
              <div className="absolute inset-0 flex items-center" aria-hidden="true">
                <div className="w-full border-t border-border" />
              </div>
              <div className="relative flex justify-center text-sm">
                <span className="bg-background px-3 text-muted-foreground">{t('passkeyOr')}</span>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={handlePasskey}
              disabled={isLoading}
            >
              {t('passkeySignIn')}
            </Button>
          </>
        )}

        <div className="text-center">
          <button
            type="button"
            onClick={() => handleRequestCode(false)}
            disabled={isLoading}
            className="inline-flex min-h-11 items-center text-sm text-primary-ink hover:underline disabled:opacity-50"
          >
            {t('codeLink')}
          </button>
        </div>
      </ReadyForm>
    </AuthShell>
  );
}
