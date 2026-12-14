'use client';

import { usePathname } from 'next/navigation';
import { useLanguage } from '../contexts/LanguageContext';
import { useStoreUrl } from '../contexts/StoreContext';
import { useCartPaymentBadges } from '../hooks/useCartPaymentBadges';
import { useStorePaymentConfig } from '../hooks/useStorePaymentConfig';
import { deriveAcceptedPaymentBadges, type PaymentBadge } from '../lib/accepted-payment-badges';
import { PaymentMark } from './PaymentIcons';

/** Informational marks: fresh per mount/store; checkout revalidates availability.
 * No cross-page cache or merchant display override may claim a payment capability.
 * STOREFRONT-PAYMENT-LOGOS-1: each method is its real mark (or a lettered tile) on a neutral plate.
 */
/**
 * PAYMENT-LOGOS-ONCE-1: the ways to pay show once on a page. The cart and checkout draw their own,
 * so the `footer` placement draws nothing there. Strips the store prefix and an optional `/ar` or
 * `/en`, then looks at the FIRST segment only (a shop called "cart" or a `/blog/checkout` post is not
 * the cart).
 */
function pageShowsOwnPaymentRow(pathname: string | null | undefined, prefix = ''): boolean {
  let path = (pathname ?? '').toLowerCase();
  const p = prefix.toLowerCase().replace(/\/$/, '');
  if (p && (path === p || path.startsWith(`${p}/`))) path = path.slice(p.length);
  path = path.replace(/^\/(ar|en)(?=\/|$)/, '');
  const first = path.split('/').filter(Boolean)[0];
  return first === 'cart' || first === 'checkout';
}

export function AcceptedPaymentBadges({
  variant = 'cart',
  className,
}: {
  /** `cart`: the labelled row on the cart. `footer`: the bare row in a theme footer, skipped where the page has its own. */
  variant?: 'cart' | 'footer';
  className?: string;
}) {
  // The cart row names only what THIS cart can use (a gold piece hides cash on delivery), by the rule checkout uses.
  // The footer is store-wide, not about a cart: it never reads one (and may mount outside a cart provider).
  return variant === 'footer' ? (
    <FooterBadges className={className} />
  ) : (
    <CartBadges className={className} />
  );
}

function CartBadges({ className }: { className?: string }) {
  return <BadgeRow variant="cart" className={className} badges={useCartPaymentBadges() ?? []} />;
}

function FooterBadges({ className }: { className?: string }) {
  const config = useStorePaymentConfig();
  const badges = config ? deriveAcceptedPaymentBadges(config) : [];
  return <BadgeRow variant="footer" className={className} badges={badges} />;
}

function BadgeRow({
  variant,
  className,
  badges,
}: {
  variant: 'cart' | 'footer';
  className?: string;
  badges: PaymentBadge[];
}) {
  const { t } = useLanguage();
  const pathname = usePathname();
  const prefix = useStoreUrl()('');
  if (badges.length === 0) return null;
  if (variant === 'footer' && pageShowsOwnPaymentRow(pathname, prefix)) return null;
  const marks = (
    <ul
      aria-label={t('Ways to pay', 'طرق الدفع')}
      className={['flex flex-wrap items-center gap-2', variant === 'footer' ? className : undefined]
        .filter(Boolean)
        .join(' ')}
    >
      {badges.map((badge, i) => (
        <li key={`${badge.code}:${i}`} className="flex items-center">
          {/* One name per method: the mark carries the store's own name for assistive tech. A second hidden copy beside it
              read as "Cash on delivery" + "Cash on Delivery" twice in the page text (QA 2026-12-14). */}
          <PaymentMark id={badge.code} labelled accessibleName={t(badge.label, badge.labelAr)} />
        </li>
      ))}
    </ul>
  );
  if (variant === 'footer') return marks;
  // IA-04 (W4): one inline row under the summary, not a second card; it names the methods once.
  return (
    <div className={['flex flex-wrap items-center gap-2', className].filter(Boolean).join(' ')}>
      <span className="text-xs text-muted-foreground">{t('We accept', 'طرق الدفع المتاحة')}</span>
      {marks}
    </div>
  );
}
