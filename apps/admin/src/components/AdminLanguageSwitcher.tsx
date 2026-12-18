'use client';

import { Button } from '@/components/ui/Button';
import { useEffect, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { hasEmailedLink } from '@/lib/emailed-link';
import { isLocale, type Locale } from '@/i18n/config';
import { runIfLeaveConfirmed } from '@/hooks/unsaved-navigation';
import { persistLocale, restorableLocale } from '@/i18n/locale-storage';
import { useT } from '@/i18n/useT';

/**
 * One visible button naming the OTHER language in its own script
 * («English» on the Arabic UI, «العربية» on the English UI). Saves the choice
 * (cookie + localStorage) and reloads so the server re-renders `lang` + `dir`.
 */
export default function AdminLanguageSwitcher({ className = '' }: { className?: string }) {
  const active = useLocale();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const t = useT('components.languageSwitcher');

  /**
   * Re-render the page in the saved language. A full reload throws away the one-time code an emailed link (reset password,
   * verify email) holds in memory only, and it may not go back into the URL, storage or a cookie: so while such a link is
   * live the server re-renders the SAME page in place (`router.refresh` keeps client state) instead of reloading it.
   */
  const rerender = () => {
    if (hasEmailedLink()) router.refresh();
    else window.location.reload();
  };

  // Cookie purged (ITP) but the saved choice survives → restore it once.
  useEffect(() => {
    const saved = restorableLocale(active);
    if (saved) {
      persistLocale(saved);
      rerender();
    }
    // `rerender` only reads the router and the address bar; the restore runs once per active language
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const next: Locale = isLocale(active) && active === 'en' ? 'ar' : 'en';

  const change = () => {
    // The switch re-renders the page: a dirty form asks first, and the cookie is only written if the user leaves.
    runIfLeaveConfirmed(() => {
      persistLocale(next);
      startTransition(rerender);
    });
  };

  return (
    <Button
      variant="outline"
      type="button"
      onClick={change}
      disabled={isPending}
      lang={next}
      dir={next === 'ar' ? 'rtl' : 'ltr'}
      aria-label={`${t('ariaLabel')}: ${next === 'ar' ? t('nativeAr') : t('nativeEn')}`}
      data-testid="language-toggle"
      className={className}
    >
      <svg
        className="h-4 w-4"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" strokeWidth={2} />
        <path
          strokeWidth={2}
          d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9S14.5 18.3 12 21c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"
        />
      </svg>
      <span>{next === 'ar' ? t('nativeAr') : t('nativeEn')}</span>
    </Button>
  );
}
