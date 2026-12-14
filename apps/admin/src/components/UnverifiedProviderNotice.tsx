'use client';

import { useT } from '@/i18n/useT';

/**
 * Ruling PROVIDERS-3: a provider that has not been run against a real account yet connects like any
 * other. This line says so honestly: the check on save tells the merchant whether their credentials
 * work, and the first real order is what confirms the whole flow (Ebda is told about it at once).
 *
 * `proven`: THIS store already settled a real live operation on the provider (a shipment booked, a payment confirmed paid; the
 * evidence `recordProviderOperation` keeps), so the note turns into a confirmation by itself. It is per store: the provider is
 * still unverified for the platform until a super admin confirms it.
 *
 * `pending`: Ebda cannot confirm this provider's payments yet (GEIDEA-2), so buyers are not offered it.
 */
export function UnverifiedProviderNotice({
  pending = false,
  proven = false,
}: {
  pending?: boolean;
  proven?: boolean;
}) {
  const t = useT('providerUnverified');
  if (proven) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="proven-provider-notice">
        <span className="me-2 rounded-full bg-success/10 px-2 py-0.5 text-xs font-medium text-success-ink">
          {t('provenChip')}
        </span>
        {t('provenNote')}
      </p>
    );
  }
  return (
    <p className="text-sm text-muted-foreground" data-testid="unverified-provider-notice">
      <span className="me-2 rounded-full bg-warning/10 px-2 py-0.5 text-xs font-medium text-warning-ink">
        {pending ? t('pendingChip') : t('chip')}
      </span>
      {pending ? t('pendingNote') : t('note')}
    </p>
  );
}
