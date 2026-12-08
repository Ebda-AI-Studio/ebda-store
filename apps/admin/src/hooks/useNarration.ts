'use client';

import { useEffect, useState } from 'react';
import { apiGetQuiet } from '../lib/api';
import type { AiNarration } from '../i18n/narration';

/** The AI sentence of an insights page. Asked for beside the numbers, so it can arrive late or never without holding them back. */
export function useNarration(
  storeId: string | undefined,
  scope: 'segment' | 'funnel' | 'cohort'
): AiNarration | null {
  const [narration, setNarration] = useState<AiNarration | null>(null);
  useEffect(() => {
    if (!storeId) return;
    let live = true;
    setNarration(null);
    apiGetQuiet<{ narration: AiNarration | null }>(
      `/api/v1/stores/${storeId}/insights/narration/${scope}`
    )
      .then(({ data }) => live && setNarration(data?.narration ?? null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [storeId, scope]);
  return narration;
}
