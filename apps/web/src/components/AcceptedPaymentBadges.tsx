'use client';

import { useLanguage } from '../contexts/LanguageContext';
import { useStorePaymentConfig } from '../hooks/useStorePaymentConfig';
import { deriveAcceptedPaymentBadges } from '../lib/accepted-payment-badges';
import { PaymentMark } from './PaymentIcons';

/** Informational marks: fresh per mount/store; checkout revalidates availability.
 * No cross-page cache or merchant display override may claim a payment capability.
 * STOREFRONT-PAYMENT-LOGOS-1: each method is its real mark (or a lettered tile) on a neutral plate.
 */
export function AcceptedPaymentBadges({
  variant = 'cart',
  className,
}: {
  variant?: 'cart' | 'dahab';
  className?: string;
}) {
  const { t } = useLanguage();
  const config = useStorePaymentConfig();
  const badges = config ? deriveAcceptedPaymentBadges(config) : [];
  if (badges.length === 0) return null;
  const marks = (
    <ul
      aria-label={t('Ways to pay', 'طرق الدفع')}
      className={['flex flex-wrap items-center gap-2', variant === 'dahab' ? className : undefined]
        .filter(Boolean)
        .join(' ')}
    >
      {badges.map((badge, i) => (
        <li key={`${badge.code}:${i}`} className="flex items-center">
          <PaymentMark id={badge.code} labelled decorative />
          {/* The mark is decorative for assistive tech; the store's own name for the method is read out. */}
          <span className="sr-only">{t(badge.label, badge.labelAr)}</span>
        </li>
      ))}
    </ul>
  );
  if (variant === 'dahab') return marks;
  // IA-04 (W4): one inline row under the summary, not a second card; it names the methods once.
  return (
    <div className={['flex flex-wrap items-center gap-2', className].filter(Boolean).join(' ')}>
      <span className="text-xs text-muted-foreground">{t('We accept', 'طرق الدفع المتاحة')}</span>
      {marks}
    </div>
  );
}
