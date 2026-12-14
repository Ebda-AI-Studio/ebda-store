'use client';

import Link from '../../components/StoreLink';
import type { EmptyStateProps } from '../types';
import { useRtlText } from '../shared/useRtlText';
import { DAHAB_BTN_PRIMARY } from './ui';

export default function DahabEmptyState({
  title,
  titleAr,
  description,
  descriptionAr,
  ctaLabel,
  ctaLabelAr,
  ctaHref,
  onCtaClick,
  isRtl: isRtlProp,
}: EmptyStateProps) {
  const { isRtl, displayTitle, displayDescription, displayCta } = useRtlText({
    title,
    titleAr,
    description,
    descriptionAr,
    ctaLabel,
    ctaLabelAr,
    isRtl: isRtlProp,
  });
  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="mx-auto flex max-w-[360px] flex-col items-center py-12 text-center sm:py-16"
      role="status"
      data-empty-state="pack"
    >
      {/* One empty state per pack (brief B4.2): centred, no icon, one line, at most one button. */}
      <h2 className="font-display text-2xl text-foreground rtl:leading-snug">{displayTitle}</h2>
      {displayDescription && (
        <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">
          {displayDescription}
        </p>
      )}
      {displayCta &&
        (ctaHref ? (
          <Link href={ctaHref} className={`${DAHAB_BTN_PRIMARY} mt-8`}>
            {displayCta}
          </Link>
        ) : (
          <button type="button" onClick={onCtaClick} className={`${DAHAB_BTN_PRIMARY} mt-8`}>
            {displayCta}
          </button>
        ))}
    </div>
  );
}
