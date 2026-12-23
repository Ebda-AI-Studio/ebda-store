'use client';

import type { DrawnUtilityLink } from '@ebda/shared';
import Link from '../../components/StoreLink';

/**
 * The merchant's top utility bar (store.settings.utilityBar), one for every template: a quiet row of links above the header.
 * No links, no element. A phone keeps one row that scrolls sideways inside the bar (the page never does); from md it wraps.
 * It scrolls away with the page: only the header below it can stick.
 */
export function UtilityBar({
  links,
  isRtl,
  className,
  containerClassName = 'container mx-auto px-3',
}: {
  links: DrawnUtilityLink[];
  isRtl: boolean;
  className?: string;
  /** The skin's header width, less the links' own 12 px, so the row's edge lines up with the header's. */
  containerClassName?: string;
}) {
  if (links.length === 0) return null;
  return (
    <nav
      data-utility-bar
      aria-label={isRtl ? 'روابط سريعة' : 'Quick links'}
      dir={isRtl ? 'rtl' : 'ltr'}
      className={['border-b border-border/60 bg-background', className].filter(Boolean).join(' ')}
    >
      <div className={`overflow-x-auto [scrollbar-width:none] ${containerClassName}`}>
        <ul className="mx-auto flex w-max items-center md:w-auto md:flex-wrap md:justify-end">
          {links.map((link, i) => {
            // a link named in one language only is shown by that name on both pages
            const ar = link.labelAr?.trim();
            const text = (isRtl && ar) || link.label.trim() || ar;
            return (
              <li key={i}>
                <Link
                  href={link.href}
                  title={text}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-sm px-3 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:text-sm"
                >
                  {/* dir=auto: an English label on the Arabic page is cut at its own end, not at its start */}
                  <span dir="auto" className="max-w-64 truncate">
                    {text}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}
