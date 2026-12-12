'use client';

import { PlanLockedCard } from '@/components/PlanLockedCard';

/** What the list routes say about the check behind a stock page (the rule the check itself asks). */
export interface ScanState {
  scanAvailable?: boolean;
  /** The sold plan that has the check; null when it was switched off for this store, so no plan would bring it back. */
  scanUpgradeTo?: { code: string; nameEn: string; nameAr: string } | null;
}

/** Shown instead of the list: without the check its old suggestions are out of date. */
export function ScanNotAvailable({
  scan,
  unlocks,
  off,
}: {
  scan: ScanState;
  unlocks: string;
  off: string;
}) {
  if (scan.scanUpgradeTo)
    return (
      <PlanLockedCard
        info={{
          status: 403,
          code: 'FEATURE_DISABLED',
          details: { upgradeTo: scan.scanUpgradeTo },
        }}
        message={unlocks}
      />
    );
  return (
    <div className="rounded-md border border-border bg-muted/10 p-6 text-center">
      <p className="text-sm text-muted-foreground">{off}</p>
    </div>
  );
}
