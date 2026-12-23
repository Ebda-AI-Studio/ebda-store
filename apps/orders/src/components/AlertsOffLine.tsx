'use client';

import { useSyncExternalStore } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { alertsLine, subscribeAlertsLine } from '@/lib/push-status';

/** In the page flow under the header, so it pushes the content down and covers nothing. */
export function AlertsOffLine() {
  const { t } = useLanguage();
  const line = useSyncExternalStore(subscribeAlertsLine, alertsLine, () => null);
  if (!line) return null;
  return (
    <p
      role="status"
      className="mx-auto max-w-2xl px-4 py-2 text-center text-sm font-medium text-destructive-ink"
    >
      {line === 'reopen' ? t.notifications.offReopen : t.notifications.off}
    </p>
  );
}
