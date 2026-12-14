'use client';

import { lazy, Suspense, useEffect, useState } from 'react';
import { useT } from '@/i18n/useT';

// Loaded only when the button is actually shown: the push opt-in code stays out of the publish step otherwise.
const EnableOrderAlertsButton = lazy(() =>
  import('@/components/EnableOrderAlertsButton').then(m => ({ default: m.EnableOrderAlertsButton }))
);

type Mode = 'hidden' | 'button' | 'iphone';

/** What this browser can do for order alerts. iPhone Safari has no `Notification` until the app is on the home screen. */
export function alertsMode(): Mode {
  if (typeof window === 'undefined') return 'hidden';
  const ua = window.navigator.userAgent || '';
  const iOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (window.navigator as { standalone?: boolean }).standalone === true;
  if (iOS && !standalone) return 'iphone';
  if (typeof Notification === 'undefined') return 'hidden';
  return 'button';
}

/**
 * After «متجرك اتنشر»: offer the order-alert button, and on iPhone explain the home-screen step it needs first.
 * Never shown where the browser has no notifications at all.
 */
export function PublishedAlerts() {
  const t = useT('onboarding.flow.live');
  const [mode, setMode] = useState<Mode>('hidden');
  useEffect(() => setMode(alertsMode()), []);
  if (mode === 'hidden') return null;
  if (mode === 'button')
    return (
      <Suspense fallback={null}>
        <EnableOrderAlertsButton />
      </Suspense>
    );
  return (
    <section
      aria-labelledby="published-alerts-iphone"
      className="rounded-lg border border-border bg-card p-5"
    >
      <h3 id="published-alerts-iphone" className="text-base font-semibold text-foreground">
        {t('alertsIphoneTitle')}
      </h3>
      <ol className="mt-2 list-decimal space-y-1 ps-5 text-sm leading-relaxed text-muted-foreground">
        <li>{t('alertsIphoneStep1')}</li>
        <li>{t('alertsIphoneStep2')}</li>
        <li>{t('alertsIphoneStep3')}</li>
      </ol>
    </section>
  );
}
