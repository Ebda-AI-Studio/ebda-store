'use client';

import { useCallback, useState } from 'react';
import { useToast } from '@ebda/ui';
import { apiPost } from '@/lib/api';

const SCAN_POLL_MS = 3000;
const SCAN_MAX_POLLS = 10;

/**
 * QA-117: a "scan now" button POSTs a job that answers 202 and runs in the background. Polls `reload` (which returns the
 * newest scan stamp) until it differs from `before`, up to `maxPolls` tries. True = a new scan landed.
 */
// pq-allow(unused-export): test seam, imported by hooks/__tests__/useQueuedScan.test.ts
export async function pollForNewStamp(opts: {
  reload: () => Promise<string | null>;
  before: string | null;
  wait: (ms: number) => Promise<void>;
  maxPolls?: number;
  intervalMs?: number;
}): Promise<boolean> {
  const { reload, before, wait, maxPolls = SCAN_MAX_POLLS, intervalMs = SCAN_POLL_MS } = opts;
  for (let i = 0; i < maxPolls; i++) {
    await wait(intervalMs);
    const now = await reload();
    if (now && now !== before) return true;
  }
  return false;
}

/**
 * The hourly limit and a check that is not in the shop's plan are answers, not failures: "could not start, try again" over
 * "try again later" (or over the upgrade card) contradicts itself.
 */
export const isScanRefusal = (error: { code?: string }): boolean =>
  error.code === 'RATE_LIMITED' ||
  error.code === 'FEATURE_DISABLED' ||
  Boolean(error.code && AI_REFUSAL_COPY[error.code]);

/** An AI scan refused because the merchant switched AI off, billing paused it, or the store is suspended: also answers, not failures. */
export const AI_REFUSAL_COPY: Record<string, string> = {
  AI_DISABLED_BY_MERCHANT: 'aiOff',
  AI_STORE_BILLING_SUSPENDED: 'aiBillingPaused',
  STORE_AI_SUSPENDED: 'aiStoreSuspended',
};

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** Shared by the stock scan pages. `t` reads the page's namespace: scanQueued, scanDone, scanNoChange, scanFailed. */
export function useQueuedScan(opts: {
  path: string;
  /** Silent refresh of the list; resolves to the newest scan stamp (or null). */
  reload: () => Promise<string | null>;
  currentStamp: string | null;
  t: (k: string) => string;
}) {
  const { path, reload, currentStamp, t } = opts;
  const toast = useToast();
  const [running, setRunning] = useState(false);

  const start = useCallback(async () => {
    if (running) return;
    setRunning(true);
    try {
      const { error } = await apiPost(path, {});
      if (error) {
        if (isScanRefusal(error)) toast.info(error.message);
        else toast.error(t('scanFailed'), error.message || '');
        return;
      }
      toast.info(t('scanQueued'));
      const landed = await pollForNewStamp({ reload, before: currentStamp, wait: sleep });
      if (landed) toast.success(t('scanDone'));
      else toast.info(t('scanNoChange'));
    } finally {
      setRunning(false);
    }
  }, [running, path, reload, currentStamp, t, toast]);

  return { running, start };
}
