'use client';

/**
 * «Your manual gold rate expires in X h»: shown BEFORE the block, from the 4 h window (the server computes it, `expiry` on GET
 * /gold-rates; the same window the warning e-mail uses). Two ways out, one tap each: turn the automatic rate on (POST /gold-rates/enable-automatic: the
 * setting plus one feed fetch for this store) or go enter today's rates. Staff cannot change settings (403): the line says so and the
 * rates link stays. Mounted on the dashboard (GoldRateBanner) and on the gold-rates page.
 */

import { useState } from 'react';
import { storeTimeZone } from '@/lib/store-time';
import Link from 'next/link';
import { useT } from '@/i18n/useT';
import { Button, buttonVariants } from '@/components/ui/Button';
import { apiPost } from '../../../../lib/api';

export interface ExpiryView {
  manual: boolean;
  automatic?: boolean;
  oldestAppliedAt?: string | null;
  expiresInMinutes: number | null;
  warn: boolean;
  warnBeforeMinutes: number;
}

/** HH:MM in the store's own clock, western digits (one rule for every language). */
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: storeTimeZone(),
  });

export function GoldExpiryWarning({
  storeId,
  expiry,
  onChanged,
}: {
  storeId: string;
  expiry: ExpiryView;
  onChanged?: () => void;
}) {
  const t = useT('goldRates.expiry');
  const [busy, setBusy] = useState(false);
  const [doneAt, setDoneAt] = useState<string | null>(null);
  const [error, setError] = useState<
    'failed' | 'noPermission' | 'fetchFailed' | 'fetchPending' | null
  >(null);
  if (!expiry.warn || expiry.expiresInMinutes === null) return null;

  if (doneAt !== null)
    return (
      <p role="status" className="mb-6 rounded-md border border-border bg-card p-4 text-sm">
        {t('doneAt', { time: doneAt })}
      </p>
    );

  const automatic = expiry.automatic === true;
  const since = expiry.oldestAppliedAt ? clock(expiry.oldestAppliedAt) : '';
  const minutes = expiry.expiresInMinutes;
  // under an hour the count is in minutes; otherwise whole hours, rounded UP so the line never promises more time than is left
  const title =
    minutes < 60
      ? t('titleMinutes', { minutes: Math.max(1, minutes) })
      : t('titleHours', { hours: Math.ceil(minutes / 60) });

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    // ONE server call: the automatic rate is switched on AND one feed fetch runs for this store, so the banner only says "active" once
    // a fresh rate is really there (never a promise about the next 6-hourly run).
    const { data, error: e } = await apiPost<{
      refresh: { outcome: 'applied' | 'pending' | 'failed'; appliedAt: string | null };
    }>(`/api/v1/stores/${storeId}/gold-rates/enable-automatic`);
    setBusy(false);
    if (e || !data) {
      setError(e?.status === 403 ? 'noPermission' : 'failed');
      return;
    }
    onChanged?.();
    if (data.refresh.outcome === 'applied' && data.refresh.appliedAt) {
      setDoneAt(clock(data.refresh.appliedAt));
      return;
    }
    setError(data.refresh.outcome === 'pending' ? 'fetchPending' : 'fetchFailed');
  };

  return (
    <div
      role="alert"
      data-testid="gold-expiry-warning"
      className="mb-6 rounded-md border border-warning/40 bg-warning/10 p-4 text-sm"
    >
      <p className="font-medium">{title}</p>
      <p className="mt-1 text-muted-foreground">
        {automatic ? t('autoHint', { time: since }) : t('hint')}
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Button
          type="button"
          size="lg"
          variant="default"
          disabled={busy}
          onClick={() => void turnOn()}
        >
          {automatic ? t('retry') : t('turnOn')}
        </Button>
        <Link
          href={`/stores/${storeId}/gold-rates#gold-rate-editor`}
          className={buttonVariants({ variant: 'outline', size: 'lg' })}
        >
          {t('enterRates')}
        </Link>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-destructive-ink">
          {t(error)}
        </p>
      )}
    </div>
  );
}
