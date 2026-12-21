'use client';

import { useEffect, useRef } from 'react';

/**
 * A row / select-all tick box with a 44 px (48 px one-handed) tap area (register 3352: the bare 20 px box was too small to hit on a
 * phone). The visible box stays 20 px; the label around it carries the target, so a tap anywhere in the square toggles it.
 */
export function RowCheckbox({
  checked,
  onChange,
  ariaLabel,
  indeterminate = false,
  stopPropagation = false,
  oneHanded = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  indeterminate?: boolean;
  /** Inside a clickable row: a tap on the box must not also open the row. */
  stopPropagation?: boolean;
  oneHanded?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  // The one-handed orders toolbar scrolls; negative margins clip the target at its edges.
  return (
    <label
      data-row-stop
      data-tap48={oneHanded ? '' : undefined}
      className={`inline-flex cursor-pointer items-center justify-center ${oneHanded ? 'min-h-12 min-w-12' : '-m-2 min-h-11 min-w-11'}`}
      onClick={stopPropagation ? e => e.stopPropagation() : undefined}
    >
      <input
        ref={ref}
        type="checkbox"
        checked={checked}
        onChange={e => onChange(e.target.checked)}
        className="h-5 w-5 cursor-pointer rounded-md border-border accent-primary"
        aria-label={ariaLabel}
      />
    </label>
  );
}
