'use client';

import { useEffect, useRef } from 'react';

/**
 * A row / select-all tick box with a 44 x 44 px tap area (register 3352: the bare 20 px box was too small to hit on a
 * phone). The visible box stays 20 px; the label around it carries the target, so a tap anywhere in the square toggles it.
 */
export function RowCheckbox({
  checked,
  onChange,
  ariaLabel,
  indeterminate = false,
  stopPropagation = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  indeterminate?: boolean;
  /** Inside a clickable row: a tap on the box must not also open the row. */
  stopPropagation?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <label
      data-row-stop
      className="-m-2 inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center"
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
