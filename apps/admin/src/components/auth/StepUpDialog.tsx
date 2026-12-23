'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Input } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useAuth } from '../../lib/auth';
import { AccountsError } from '../../lib/accounts';
import { signInMessageKey } from '../../lib/sign-in-error';
import { registerStepUpHost, type StepUpOutcome } from '../../lib/step-up';
import {
  passkeyStepUpAvailable,
  reauthWithMfa,
  reauthWithPasskey,
  reauthWithPassword,
  StepUpAccountMismatch,
  type ReauthStep,
} from '../../lib/step-up-reauth';
import { isPasskeyCancel, passkeysSupported } from '../../lib/passkeys';
import { useT } from '../../i18n/useT';

/** How the person confirms: 'checking' = finding out whether a passkey is offered (nothing to type yet). */
type Mode = 'checking' | 'passkey' | 'password';

/**
 * Draws the prompt in the browser's top layer, above any window already open (a native dialog beats every z-index
 * and makes the rest of the page inert). Closing hands the focus back to where it was.
 * `onDismiss`: the person asked the browser to close it (a phone's back gesture). `onClosed`: the browser already
 * closed it; it can do that with no `cancel` event first, and an unseen prompt would leave the guarded save waiting.
 */
function TopLayer({
  children,
  onDismiss,
  onClosed,
}: {
  children: ReactNode;
  onDismiss: () => void;
  onClosed: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // layout effect: its cleanup runs while the dialog is still in the page, so close() can act
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const before = document.activeElement as HTMLElement | null;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => {
      dialog.close?.();
      before?.focus();
    };
  }, []);
  return (
    // presentation: the dialog a screen reader hears is the labelled one inside
    <dialog
      ref={ref}
      role="presentation"
      onCancel={e => {
        e.preventDefault();
        onDismiss();
      }}
      // our own cleanup also fires `close`, later: by then the dialog has left the page or is open again
      onClose={e => {
        if (e.currentTarget.isConnected && !e.currentTarget.open) onClosed();
      }}
      className="m-0 h-full max-h-none w-full max-w-none border-0 bg-transparent p-0 text-foreground backdrop:bg-transparent"
    >
      {children}
    </dialog>
  );
}

/**
 * "For your security, confirm it is you" (TEN-4, Ruling STEP-UP-KEEP-SESSION-1). Opens when a request answers 403
 * STEP_UP_REQUIRED (the SERVER decides; this dialog never asks on its own). It offers the account's passkey FIRST when the
 * account has one on this host (a fresh, user-verified assertion), and the password (plus the second-factor code when the account
 * has one) through the existing identity sign-in as the fallback, then lets the refused request run again. Closing it does nothing else: the session, the page and
 * the form behind it are untouched. Mounted once in the authenticated shell.
 */
export function StepUpDialog() {
  const t = useT('auth.stepUp');
  const tl = useT('auth.login');
  const { user } = useAuth();
  const settleRef = useRef<((o: StepUpOutcome) => boolean) | null>(null);
  // The prompt had already timed out when the person confirmed: the change they asked for was given up (see requestStepUp).
  const [expired, setExpired] = useState(false);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [passkeyOnly, setPasskeyOnly] = useState(false);
  const [mode, setMode] = useState<Mode>('password');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  // A synchronous guard: two submits in the same tick (double tap, Enter + click) must make ONE sign-in call.
  const submittingRef = useRef(false);

  const reset = useCallback(() => {
    setPassword('');
    setCode('');
    setChallenge(null);
    setPasskeyOnly(false);
    setError('');
    setBusy(false);
    setExpired(false);
    setMode('password');
  }, []);

  // Host only while someone is signed in: with nobody to confirm, a prompt would be invisible and never settle. When the host goes
  // away (sign-out, unmount) an open prompt settles as cancelled.
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    const unregister = registerStepUpHost(settle => {
      settleRef.current = settle;
      reset();
      setOpen(true);
      // A browser without passkeys goes straight to the password; otherwise ask the identity service whether this account has one.
      if (passkeysSupported()) {
        setMode('checking');
        void passkeyStepUpAvailable().then(ok => {
          if (settleRef.current === settle) setMode(ok ? 'passkey' : 'password');
        });
      }
    });
    return () => {
      unregister();
      const pending = settleRef.current;
      settleRef.current = null;
      pending?.('cancelled');
    };
  }, [reset, userId]);

  const close = useCallback(
    (outcome: StepUpOutcome) => {
      const settle = settleRef.current;
      const accepted = settle ? settle(outcome) : true;
      if (outcome === 'confirmed' && !accepted) {
        // Confirmed too late: the refused request was already given up. Keep the dialog open and say plainly to press the button again.
        setBusy(false);
        setExpired(true);
        return;
      }
      settleRef.current = null;
      setOpen(false);
      reset();
    },
    [reset]
  );

  useEffect(() => {
    if (!open) return;
    firstFieldRef.current?.focus();
    // on the window, before the page: Escape here must not also close the window underneath
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (!busy) close('cancelled');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, busy, close, challenge]);

  if (!open || !user) return null;

  // while a sign-in is running the back gesture does nothing, like Escape and "Not now"
  const topLayer = {
    onDismiss: () => {
      if (!busy) close('cancelled');
    },
    onClosed: () => close('cancelled'),
  };

  if (expired) {
    return (
      <TopLayer {...topLayer}>
        <div className="fixed inset-0 z-[var(--ebda-layer-modal-top,58)] flex items-end justify-center bg-black/40 p-4 sm:items-center">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="stepup-title"
            className="w-full max-w-md space-y-4 rounded-md border bg-card p-5 shadow-xl"
          >
            <h2 id="stepup-title" className="text-base font-semibold text-foreground">
              {t('title')}
            </h2>
            <p data-testid="stepup-expired" className="text-sm text-foreground">
              {t('expired')}
            </p>
            <Button
              type="button"
              size="lg"
              className="w-full sm:w-auto"
              onClick={() => close('cancelled')}
            >
              {t('close')}
            </Button>
          </div>
        </div>
      </TopLayer>
    );
  }

  async function confirmWithPasskey() {
    if (submittingRef.current || !user) return;
    submittingRef.current = true;
    setBusy(true);
    setError('');
    try {
      const step = await reauthWithPasskey(user.id);
      if (step.kind === 'done') close('confirmed');
    } catch (err) {
      // Dismissing the browser prompt is a choice, not a failure: no error, the person can try again or use the password.
      if (isPasskeyCancel(err)) setError('');
      else if (err instanceof StepUpAccountMismatch) setError(t('differentAccount'));
      else setError(t('passkeyFailed'));
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submittingRef.current || !user) return;
    submittingRef.current = true;
    setBusy(true);
    setError('');
    try {
      const step: ReauthStep = challenge
        ? await reauthWithMfa(challenge, code.trim(), user.id)
        : await reauthWithPassword(user.email, password, user.id);
      if (step.kind === 'done') {
        close('confirmed');
        return;
      }
      if (step.kind === 'mfa') {
        setChallenge(step.challenge);
        setPassword('');
      } else if (passkeysSupported()) {
        // This account's first factor is a passkey: the password alone makes no session. Confirm with the passkey instead.
        setPassword('');
        setMode('passkey');
      } else {
        setPasskeyOnly(true);
      }
    } catch (err) {
      if (err instanceof StepUpAccountMismatch) setError(t('differentAccount'));
      else if (err instanceof AccountsError) setError(tl(signInMessageKey(err.status, err.code)));
      else setError(t('failed'));
      setCode('');
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <TopLayer {...topLayer}>
      <div className="fixed inset-0 z-[var(--ebda-layer-modal-top,58)] flex items-end justify-center bg-black/40 p-4 sm:items-center">
        <form
          role="dialog"
          aria-modal="true"
          aria-labelledby="stepup-title"
          aria-describedby="stepup-body"
          onSubmit={submit}
          className="w-full max-w-md space-y-4 rounded-md border bg-card p-5 shadow-xl"
        >
          <h2 id="stepup-title" className="text-base font-semibold text-foreground">
            {t('title')}
          </h2>
          <p id="stepup-body" className="text-sm text-muted-foreground">
            {passkeyOnly
              ? t('passkeyOnly')
              : mode === 'passkey' || mode === 'checking'
                ? t('descriptionPasskey')
                : challenge
                  ? t('descriptionMfa')
                  : t('description')}
          </p>
          <p className="text-sm text-foreground" dir="auto">
            {t('signedInAs', { email: user.email })}
          </p>
          {error && (
            <div
              role="alert"
              className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink"
            >
              {error}
            </div>
          )}
          {!passkeyOnly && !challenge && mode === 'password' && (
            <div>
              <label
                htmlFor="stepup-password"
                className="block text-sm font-medium text-foreground"
              >
                {t('password')}
              </label>
              <Input
                id="stepup-password"
                ref={firstFieldRef}
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={e => setPassword(e.target.value)}
                className="mt-1 h-11"
              />
            </div>
          )}
          {!passkeyOnly && challenge && (
            <div>
              <label htmlFor="stepup-code" className="block text-sm font-medium text-foreground">
                {t('code')}
              </label>
              <Input
                id="stepup-code"
                ref={firstFieldRef}
                type="text"
                inputMode="text"
                dir="ltr"
                autoComplete="one-time-code"
                required
                value={code}
                onChange={e => setCode(e.target.value)}
                className="mt-1 h-11 text-center"
                maxLength={10}
              />
            </div>
          )}
          {/* Phone: the main action on top, full width (one-handed); from sm: a right-aligned row. Every control is h-11+ (Button lg = 48 px). */}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full sm:w-auto"
              disabled={busy}
              onClick={() => close('cancelled')}
            >
              {passkeyOnly ? t('close') : t('notNow')}
            </Button>
            {!passkeyOnly && mode === 'password' && passkeysSupported() && !challenge && (
              <Button
                type="button"
                variant="ghost"
                size="lg"
                className="w-full sm:w-auto"
                disabled={busy}
                onClick={() => setMode('passkey')}
              >
                {t('usePasskey')}
              </Button>
            )}
            {!passkeyOnly && mode === 'passkey' && (
              <Button
                type="button"
                variant="ghost"
                size="lg"
                className="w-full sm:w-auto"
                disabled={busy}
                onClick={() => setMode('password')}
              >
                {t('usePassword')}
              </Button>
            )}
            {!passkeyOnly && (mode === 'passkey' || mode === 'checking') && (
              <Button
                type="button"
                size="lg"
                className="w-full sm:w-auto"
                disabled={busy || mode === 'checking'}
                onClick={confirmWithPasskey}
              >
                {busy || mode === 'checking' ? t('confirming') : t('confirmPasskey')}
              </Button>
            )}
            {!passkeyOnly && mode === 'password' && (
              <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy}>
                {busy ? t('confirming') : t('confirm')}
              </Button>
            )}
          </div>
        </form>
      </div>
    </TopLayer>
  );
}
