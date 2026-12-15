import Image from 'next/image';
import { getProviderLogo } from '@ebda/shared';

/**
 * Provider mark for settings cards. Reuses the vendored asset from the shared logo registry;
 * a provider without one gets a neutral wordmark pill (never an imitation of a brand mark).
 * The asset sits on a light tile in BOTH themes: the marks are dark/coloured on transparent
 * and would vanish on the night surface. Local files only (CSP img-src 'self').
 */
export function ProviderLogo({
  code,
  name,
  size = 'md',
  className = '',
}: {
  code: string;
  /** Provider display name (already localised by the caller): the logo's alt text, and the wordmark text without an asset. */
  name: string;
  /** `sm` for inline use in tables and form rows. */
  size?: 'sm' | 'md';
  className?: string;
}) {
  const sm = size === 'sm';
  const entry = getProviderLogo(code);
  if (entry.asset) {
    return (
      <span
        className={`inline-flex ${sm ? 'h-7 w-14' : 'h-10 w-20'} flex-shrink-0 items-center justify-center overflow-hidden rounded-lg border ${entry.onDark ? 'border-border bg-black' : 'border-border bg-white'} p-1 ${className}`}
        data-testid={`provider-logo-${code}`}
      >
        {/* mylerz.webp (213x64) has a WHITE "my": on the white tile only "lerz" showed (first live Bosta order, 2026-12-14), so
            such a mark gets a dark tile (`onDark`). The image fills the padded, clipped box and object-contain fits a wide mark in it. */}
        <Image
          src={entry.asset}
          alt={name}
          width={sm ? 48 : 72}
          height={sm ? 20 : 32}
          unoptimized
          className="h-full w-full object-contain"
        />
      </span>
    );
  }
  return (
    <span
      className={`inline-flex ${sm ? 'h-7 min-w-12 max-w-24' : 'h-10 min-w-16 max-w-28'} flex-shrink-0 items-center justify-center rounded-lg border border-border bg-muted px-2 text-xs font-semibold text-foreground ${className}`}
      data-testid={`provider-logo-${code}`}
      role="img"
      aria-label={name}
    >
      <span aria-hidden="true" className="truncate">
        {name}
      </span>
    </span>
  );
}
