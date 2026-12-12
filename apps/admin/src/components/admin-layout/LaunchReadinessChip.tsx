'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { buttonVariants } from '@/components/ui/Button';
import type { SetupGuideState } from '@ebda/shared';
import { apiGet } from '../../lib/api';
import { useT } from '@/i18n/useT';
import { launchProgress } from './launch-progress';

/**
 * Setup chip for the top bar: "{done} من {total} خطوات", text in a 32px outline pill that links to the setup card
 * on the dashboard (#setup-guide). It reads the same /setup-guide state as the card, counts required steps only, and
 * disappears once they are done. No orders goal, no ring, no popover. Any failure (no store in the route, 403)
 * renders nothing.
 */
export function LaunchReadinessChip() {
  const params = useParams();
  const storeId = typeof params?.id === 'string' ? params.id : '';
  const t = useT('launchChip');
  const [guide, setGuide] = useState<SetupGuideState | null>(null);

  useEffect(() => {
    if (!storeId) return;
    let cancelled = false;
    void apiGet<SetupGuideState>(`/api/v1/stores/${storeId}/setup-guide`).then(({ data }) => {
      if (!cancelled && data?.items) setGuide(data);
    });
    return () => {
      cancelled = true;
    };
  }, [storeId]);

  if (!storeId || !guide) return null;
  const p = launchProgress(guide);
  if (p.phase === 'done') return null;

  const label = t('stepsLabel', { done: p.done, total: p.total });

  return (
    <Link
      href={`/stores/${storeId}#setup-guide`}
      data-testid="launch-chip"
      data-phase={p.phase}
      aria-label={t('openAria', { label })}
      className={buttonVariants({
        variant: 'outline',
        size: 'sm',
        // on a phone it left no room for the page title; the dashboard has the card
        className: 'text-muted-foreground max-sm:hidden',
      })}
    >
      <span className="whitespace-nowrap tabular-nums">{label}</span>
    </Link>
  );
}
