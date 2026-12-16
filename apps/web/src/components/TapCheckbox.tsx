import type { InputHTMLAttributes } from 'react';

/**
 * A checkbox whose own hit area is 44 x 44 px (TAP-44-1, row 738: a plain 24 px checkbox measured 24x24 on the checkout).
 * The real `<input>` fills a 44 px square and is invisible; the 24 px box the shopper sees is drawn beside it and follows
 * its state (`peer-checked`, `peer-focus-visible`, `peer-disabled`). The caller passes negative margins (`-ms-2.5`, and
 * `-mt-2` beside a top-aligned label) to give the 10 px back, so the box sits where the old 24 px one did.
 */
export function TapCheckbox({
  className = '',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return (
    <span
      className={`relative inline-flex h-11 w-11 shrink-0 items-center justify-center ${className}`}
      data-tap-checkbox=""
    >
      <input
        {...props}
        type="checkbox"
        className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none flex h-6 w-6 items-center justify-center rounded border border-input bg-background text-primary-foreground transition-colors peer-checked:border-primary peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:opacity-50 [&>svg]:opacity-0 peer-checked:[&>svg]:opacity-100"
      >
        <svg
          viewBox="0 0 16 16"
          className="h-4 w-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
        >
          <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </span>
  );
}
