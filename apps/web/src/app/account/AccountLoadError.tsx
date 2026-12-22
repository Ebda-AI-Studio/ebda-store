'use client';

import { usePathname } from 'next/navigation';
import { useLanguage } from '../../contexts/LanguageContext';
import { useStoreUrl } from '../../contexts/StoreContext';

/** Why an account page did not load. The server's own message is English and written for developers: it is never shown. */
export type LoadFailure = 'signed-out' | 'not-yours' | 'offline' | 'failed';

/** The API's 401 codes (apps/api/src/middleware/auth.ts). */
const SIGNED_OUT = new Set(['UNAUTHORIZED', 'TOKEN_INVALID', 'TOKEN_REVOKED', 'TOKEN_EXPIRED']);

export function loadFailure(code: string | undefined): LoadFailure {
  if (SIGNED_OUT.has(code ?? '')) return 'signed-out';
  const offline = ['NETWORK_ERROR', 'TIMEOUT', 'RENEWAL_UNANSWERED'];
  return offline.includes(code ?? '') ? 'offline' : 'failed';
}

const ACTION =
  'inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius)] bg-destructive/20 px-4 text-sm font-medium text-destructive-ink transition-colors hover:bg-destructive/30';

/** One load error for the account pages: sign in again and come back here, or try again. */
export function AccountLoadError({
  failure,
  onRetry,
  part = false,
}: {
  failure: LoadFailure;
  onRetry: () => void;
  /** The rest of the page did load: say that a part of it did not. */
  part?: boolean;
}) {
  const { t } = useLanguage();
  const storeUrl = useStoreUrl();
  const pathname = usePathname();
  const text =
    failure === 'signed-out'
      ? t(
          'You have been signed out. Sign in again to continue.',
          'خرجت من حسابك. ادخل تاني عشان تكمّل.'
        )
      : failure === 'not-yours'
        ? t(
            'This order is not in your account. Sign in with the account you ordered with.',
            'الطلب ده مش في حسابك. ادخل بالحساب اللي طلبت بيه.'
          )
        : part
          ? t('This part did not load. Try again.', 'الجزء ده متحمّلش. جرّب تاني.')
          : failure === 'offline'
            ? t(
                'This did not load. Check your connection and try again.',
                'الصفحة متحمّلتش. اتأكد من اتصالك بالإنترنت وجرّب تاني.'
              )
            : t('This did not load. Try again.', 'الصفحة متحمّلتش. جرّب تاني.');

  return (
    <div
      role="alert"
      data-testid="account-load-error"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4"
    >
      <p className="min-w-0 flex-1 basis-52 text-destructive-ink">{text}</p>
      {failure === 'signed-out' || failure === 'not-yours' ? (
        // A full page load on purpose: this tab still believes it is signed in, and the sign-in page would send it straight back.
        <a
          href={`${storeUrl('/auth/login')}?redirect=${encodeURIComponent(pathname || '/account')}`}
          className={ACTION}
        >
          {t('Sign in', 'تسجيل الدخول')}
        </a>
      ) : (
        <button type="button" onClick={onRetry} className={ACTION}>
          {t('Try again', 'جرّب تاني')}
        </button>
      )}
    </div>
  );
}
