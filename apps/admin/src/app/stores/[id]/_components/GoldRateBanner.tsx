'use client';

/**
 * A line on the store dashboard when gold pricing is on and needs the merchant: a rate past its limit
 * (gold products cannot be bought) or an automatic rate waiting for confirmation. Renders nothing for a
 * store that does not use gold pricing, and nothing if the read fails (the rates page shows the error).
 */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useT } from '@/i18n/useT';
import { apiGet } from '../../../../lib/api';
import { GoldExpiryWarning, type ExpiryView, type SettingsView } from './GoldExpiryWarning';

interface State {
  settings: SettingsView;
  goldProductCount: number;
  rates: { ratePerGram: number | null; stale: boolean }[];
  pending: unknown[];
  disagreement?: unknown;
  /** Server-computed «manual rate expires in X h» (absent on an older API). */
  expiry?: ExpiryView;
}

export function GoldRateBanner({ storeId }: { storeId: string }) {
  const t = useT('goldRates.banner');
  const [state, setState] = useState<State | null>(null);

  useEffect(() => {
    let live = true;
    void apiGet<State>(`/api/v1/stores/${storeId}/gold-rates`).then(({ data }) => {
      if (live && data) setState(data);
    });
    return () => {
      live = false;
    };
  }, [storeId]);

  if (!state) return null;
  const pending = (state.pending ?? []).length > 0;
  const stale = (state.rates ?? []).some(r => r.ratePerGram === null || r.stale);
  // The warning is for every store on a manual rate, with or without a gold piece yet: the 4 h e-mail goes to all of them (same rule).
  const warn = state.settings?.enabled === true && state.expiry?.warn === true && !stale;
  const warning = warn && state.expiry && (
    <GoldExpiryWarning storeId={storeId} expiry={state.expiry} settings={state.settings} />
  );
  // A waiting rate needs its owner whether or not gold products exist yet; the stale line only matters once they do.
  const line = pending || (state.settings?.enabled === true && state.goldProductCount > 0 && stale);
  if (!line) return warning || null;

  return (
    <>
      {warning}
      <div
        role="alert"
        className="mb-6 rounded-md border border-warning/40 bg-warning/10 p-4 text-sm"
      >
        <p className="font-medium">
          {state.disagreement ? t('disagree') : stale ? t('stale') : t('pending')}
        </p>
        <Link
          href={`/stores/${storeId}/gold-rates`}
          className="mt-1 inline-flex min-h-11 items-center text-primary underline underline-offset-4"
        >
          {t('open')}
        </Link>
      </div>
    </>
  );
}
