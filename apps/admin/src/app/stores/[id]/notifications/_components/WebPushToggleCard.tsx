'use client';

import { useEffect, useState } from 'react';
import { useToast } from '@ebda/ui';
import { useT } from '@/i18n/useT';
import { apiGet, apiPut } from '../../../../../lib/api';
import { Toggle } from '../../../../../components/Toggle';

/**
 * "Browser notifications for customers" switch. It used to sit in the branding theme tab, far from everything else
 * about notifications (UX:B-1); it still lives in `theme.storefrontWebPushEnabled`, so only that one key is sent.
 * `bare` drops the frame: PushChannelCard shows it inside its own block, so the page has ONE push block, not two.
 */
export function WebPushToggleCard({ storeId, bare = false }: { storeId: string; bare?: boolean }) {
  const t = useT('notifications.webPush');
  const { success, error } = useToast();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await apiGet<{ store?: { theme?: { storefrontWebPushEnabled?: boolean } } }>(
        `/api/v1/stores/${storeId}`
      );
      if (!cancelled) setEnabled(data?.store?.theme?.storefrontWebPushEnabled === true);
    })();
    return () => {
      cancelled = true;
    };
  }, [storeId]);

  if (enabled === null) return null;

  async function onChange(next: boolean) {
    setBusy(true);
    const { error: err } = await apiPut(`/api/v1/stores/${storeId}/theme`, {
      storefrontWebPushEnabled: next,
    });
    setBusy(false);
    if (err) {
      error(t('failedTitle'), err.message || t('failedBody'));
      return;
    }
    setEnabled(next);
    success(next ? t('onToast') : t('offToast'), '');
  }

  return (
    <div
      className={`flex min-h-11 items-center justify-between gap-4 ${
        bare ? 'py-1' : 'rounded-md border border-border bg-card p-4'
      }`}
    >
      {/* The text is a bigger tap area for the same switch (the switch itself is the labelled control). */}
      <div
        className="min-w-0 flex-1 cursor-pointer"
        onClick={() => {
          if (!busy) void onChange(!enabled);
        }}
      >
        <span
          id="webpush-title"
          data-setting-id="branding.web-push"
          className="block text-sm font-semibold text-foreground"
        >
          {t('title')}
        </span>
        <span id="webpush-hint" className="mt-0.5 block text-xs text-muted-foreground">
          {t('hint')}
        </span>
      </div>
      <Toggle
        id="webpush-switch"
        checked={enabled}
        disabled={busy}
        onChange={val => void onChange(val)}
        aria-labelledby="webpush-title"
        aria-describedby="webpush-hint"
      />
    </div>
  );
}
