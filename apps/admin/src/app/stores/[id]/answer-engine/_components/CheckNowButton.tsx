'use client';

import { useState } from 'react';
import { useToast } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { apiPost } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AI_REFUSAL_COPY, isScanRefusal } from '@/hooks/useQueuedScan';

/**
 * "Check now": starts the citation scan (`scan`) or the Search Console sync, which also registers the
 * store's sitemap with Google (`gsc`), instead of waiting for the weekly/daily run. Owner and super
 * admin only (the API refuses everyone else); once an hour per store, which the API answers as a toast.
 */
export function CheckNowButton({ storeId, kind }: { storeId: string; kind: 'scan' | 'gsc' }) {
  const t = useT('answerEngine.page');
  const tc = useT('common');
  const { user } = useAuth();
  const { success, error, info } = useToast();
  const [queued, setQueued] = useState(false);
  const [busy, setBusy] = useState(false);

  if (user?.role !== 'store_admin' && user?.role !== 'super_admin') return null;

  async function run() {
    if (busy) return;
    setBusy(true);
    const { error: apiError } = await apiPost(
      `/api/v1/stores/${storeId}/answer-engine/${kind}/run-now`,
      {}
    );
    setBusy(false);
    if (apiError && AI_REFUSAL_COPY[apiError.code ?? ''])
      info(t(AI_REFUSAL_COPY[apiError.code ?? '']));
    else if (apiError && isScanRefusal(apiError)) info(apiError.message);
    else if (apiError) error(t('checkFailed'), apiError.message || '');
    else {
      setQueued(true);
      success(t('checkQueued'));
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={run}
        disabled={busy || queued}
        data-testid={`check-now-${kind}`}
      >
        {busy ? tc('loading') : t('checkNow')}
      </Button>
      {queued && (
        <span className="text-xs text-muted-foreground" role="status" dir="auto">
          {t('checkQueued')}
        </span>
      )}
    </div>
  );
}
